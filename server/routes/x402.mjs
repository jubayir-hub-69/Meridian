/**
 * Meridian Phase 3 — Express Router for Live x402 Endpoints (`/api/x402`)
 *
 * Mount point in `server/index.mjs`:
 *   app.use("/api/x402", x402Router);
 *
 * Exposed routes:
 * - GET  /api/x402/info             -> Live merchant `payTo`, facilitator URL & `/supported` status, priced endpoint catalog
 * - POST /api/x402/agent/pay        -> Real Smart Account x402 negotiation (`402` -> signed AuthPayload -> facilitator settle -> `200 OK` + real Tx Hash OR decoded `MeridianAgentPolicy` refusal)
 * - GET  /api/x402/paid/fx-brief    -> x402 paid ($0.01 = 100_000 Circle USDC) live 3-oracle OracleGuard FX brief
 * - GET  /api/x402/paid/yield-brief -> x402 paid ($0.02 = 200_000 Circle USDC) live XOXNO Testnet lending yield brief
 */

import express from "express";
import { StrKey } from "@stellar/stellar-sdk";
import config from "../config.mjs";
import {
  PAID_ENDPOINTS_CATALOG,
  createPaidRoutesRouter,
  ensureX402Merchant,
  getX402ServerInfo,
  initX402Server,
} from "../x402-server.mjs";
import { AGENT_POLICY_ERRORS, payX402FromSmartAccount } from "../x402-agent.mjs";

const ALLOWED_LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function resolveTargetEndpointUrl(endpointInput, req) {
  const localPort = req.socket?.localPort || config.port;
  const selfOrigin = `http://127.0.0.1:${localPort}`;

  if (!endpointInput || typeof endpointInput !== "string") {
    throw new Error(
      "Missing required `endpoint` (e.g. \"fx-brief\", \"yield-brief\", \"/api/x402/paid/fx-brief\", or \"/api/x402/paid/yield-brief\")"
    );
  }

  const trimmed = endpointInput.trim();

  // Short slug matching our catalog ("fx-brief" or "yield-brief")
  const bySlug = PAID_ENDPOINTS_CATALOG.find((item) => item.slug === trimmed);
  if (bySlug) {
    return `${selfOrigin}${bySlug.path}`;
  }

  // Relative path matching our paid routes
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("/api/x402/paid/")) {
      return `${selfOrigin}${trimmed}`;
    }
    if (trimmed.startsWith("/paid/")) {
      return `${selfOrigin}/api/x402${trimmed}`;
    }
    throw new Error(
      `Unsupported relative endpoint "${trimmed}". Expected "/api/x402/paid/fx-brief" or "/api/x402/paid/yield-brief".`
    );
  }

  // Absolute URL: allow ONLY loopback targeting this server (prevents SSRF)
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid endpoint URL "${trimmed}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol "${parsed.protocol}" in endpoint URL`);
  }

  const hostname = parsed.hostname.toLowerCase();
  const requestHostHeader = (req.get("host") || "").toLowerCase();
  const isLoopback = ALLOWED_LOCAL_HOSTS.has(hostname);
  const isSameHost = parsed.host.toLowerCase() === requestHostHeader;

  if (!isLoopback && !isSameHost) {
    throw new Error(
      `Refusing non-local x402 target host "${parsed.hostname}" for SSRF protection. Use "fx-brief", "yield-brief", or this server's /api/x402/paid/* URL.`
    );
  }

  if (isLoopback && parsed.port && Number(parsed.port) !== Number(localPort)) {
    throw new Error(
      `Loopback port ${parsed.port} does not match this Meridian server's port (${localPort}).`
    );
  }

  if (!parsed.pathname.startsWith("/api/x402/paid/")) {
    throw new Error(
      `Endpoint path "${parsed.pathname}" must target /api/x402/paid/*`
    );
  }

  return `${selfOrigin}${parsed.pathname}${parsed.search}`;
}

export function createX402Router() {
  const router = express.Router();

  // Mount fail-closed x402-protected paid endpoints at /api/x402/paid/*
  router.use("/paid", createPaidRoutesRouter());

  // GET /api/x402/info — Live merchant payTo, facilitator /supported status, priced catalog
  router.get("/info", async (req, res) => {
    try {
      const refreshSupported = req.query?.refresh === "true" || req.query?.refresh === "1";
      const info = await getX402ServerInfo({ refreshSupported });
      return res.status(info.ready ? 200 : 503).json({
        ok: info.ready,
        data: info,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      return res.status(503).json({
        ok: false,
        error: "x402_info_unavailable",
        message: err instanceof Error ? err.message : "Failed to inspect x402 server status",
      });
    }
  });

  // POST /api/x402/agent/pay — Execute real Smart Account x402 payment negotiation
  router.post("/agent/pay", async (req, res) => {
    const body = req.body ?? {};
    const endpointInput = body.endpoint ?? body.url;
    const smartAccountId =
      typeof body.smartAccountId === "string" ? body.smartAccountId.trim() : "";
    const rawRuleId = body.contextRuleId ?? body.ruleId;
    const contextRuleId =
      rawRuleId !== undefined && rawRuleId !== null && rawRuleId !== ""
        ? Number(rawRuleId)
        : NaN;
    const agentSecretKey =
      typeof body.agentSecretKey === "string"
        ? body.agentSecretKey.trim()
        : typeof body.agentSecret === "string"
          ? body.agentSecret.trim()
          : "";
    const maxAmountUsdc = body.maxAmountUsdc;
    const bypassClientSimCheck = Boolean(body.bypassClientSimCheck);

    let targetUrl;
    try {
      targetUrl = resolveTargetEndpointUrl(endpointInput, req);
    } catch (err) {
      return res.status(400).json({
        ok: false,
        stage: "invalid_request",
        error: "invalid_endpoint",
        message: err instanceof Error ? err.message : "Invalid endpoint",
      });
    }

    if (!StrKey.isValidContract(smartAccountId)) {
      return res.status(400).json({
        ok: false,
        stage: "invalid_request",
        error: "invalid_smart_account_id",
        message: "smartAccountId must be a valid Stellar contract address (C...)",
      });
    }

    if (!Number.isInteger(contextRuleId) || contextRuleId < 0) {
      return res.status(400).json({
        ok: false,
        stage: "invalid_request",
        error: "invalid_context_rule_id",
        message: "contextRuleId must be a non-negative integer",
      });
    }

    if (!StrKey.isValidEd25519SecretSeed(agentSecretKey)) {
      return res.status(400).json({
        ok: false,
        stage: "invalid_request",
        error: "invalid_agent_secret_key",
        message: "agentSecretKey must be a valid Stellar Ed25519 secret key (S...)",
      });
    }

    try {
      const result = await payX402FromSmartAccount({
        url: targetUrl,
        smartAccountId,
        contextRuleId,
        agentSecretKey,
        maxAmountUsdc,
        bypassClientSimCheck,
      });

      const httpStatus = result.ok ? 200 : result.status && result.status >= 400 ? result.status : 402;
      return res.status(httpStatus).json(result);
    } catch (err) {
      return res.status(500).json({
        ok: false,
        stage: "agent_pay_error",
        error: "agent_pay_failed",
        message: err instanceof Error ? err.message : "Unexpected x402 agent payment error",
      });
    }
  });

  return router;
}

export const x402Router = createX402Router();
export {
  AGENT_POLICY_ERRORS,
  ensureX402Merchant,
  getX402ServerInfo,
  initX402Server,
  payX402FromSmartAccount,
};
export default x402Router;
