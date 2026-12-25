/**
 * Meridian Phase 3 — Express Router for Live x402 Endpoints (`/api/x402`)
 *
 * Mount point in `server/index.mjs`:
 *   app.use("/api/x402", x402Router);
 *
 * Exposed routes:
 * - GET  /api/x402/info             -> Live merchant `payTo`, facilitator URL & `/supported` status, priced endpoint catalog
 * - POST /api/x402/agent/prepare    -> Zero-secret x402 prepare (`402` -> recording sim + on-chain policy pre-flight -> unsigned `authEntryXdr` for in-browser signing)
 * - POST /api/x402/agent/pay        -> Real Smart Account x402 settlement via browser-signed `signedTxXdr` OR `paymentSignatureHeader` (plus CLI-only `agentSecretKey` compat)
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
import {
  AGENT_POLICY_ERRORS,
  payX402FromSmartAccount,
  prepareX402ForSmartAccount,
  settleSignedX402FromSmartAccount,
  submitX402PaymentSignatureHeader,
} from "../x402-agent.mjs";

function sanitizeErrorMessage(err, fallback) {
  const msg = err instanceof Error ? err.message : fallback;
  return String(msg || fallback).replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_SECRET]");
}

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

  // POST /api/x402/agent/prepare — Zero-secret browser signing step 1:
  // Fetches live 402 PAYMENT-REQUIRED, builds + recording-simulates USDC_SAC.transfer,
  // evaluates on-chain MeridianAgentPolicy fail-closed BEFORE signing (when !bypassClientSimCheck),
  // and returns unsigned preparedTxXdr + authEntryXdr for local in-browser Ed25519 signing.
  router.post("/agent/prepare", async (req, res) => {
    const body = req.body ?? {};

    // Strictly reject any secret sent to the zero-secret prepare route
    if (body.agentSecretKey !== undefined || body.agentSecret !== undefined) {
      return res.status(400).json({
        ok: false,
        stage: "invalid_request",
        error: "secret_not_allowed",
        message:
          "Do not transmit agentSecretKey to /api/x402/agent/prepare. Sign authEntryXdr locally in-browser and submit signedTxXdr to /api/x402/agent/pay.",
      });
    }

    const endpointInput = body.endpoint ?? body.url;
    const smartAccountId =
      typeof body.smartAccountId === "string" ? body.smartAccountId.trim() : "";
    const rawRuleId = body.contextRuleId ?? body.ruleId;
    const contextRuleId =
      rawRuleId !== undefined && rawRuleId !== null && rawRuleId !== ""
        ? Number(rawRuleId)
        : NaN;
    const agentPublicKey =
      typeof body.agentPublicKey === "string" ? body.agentPublicKey.trim() : undefined;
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
        message: sanitizeErrorMessage(err, "Invalid endpoint"),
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

    if (agentPublicKey !== undefined && agentPublicKey !== "") {
      if (StrKey.isValidEd25519SecretSeed(agentPublicKey)) {
        return res.status(400).json({
          ok: false,
          stage: "invalid_request",
          error: "secret_not_allowed",
          message: "agentPublicKey must be a public G... key, never a secret S... seed",
        });
      }
      if (!StrKey.isValidEd25519PublicKey(agentPublicKey)) {
        return res.status(400).json({
          ok: false,
          stage: "invalid_request",
          error: "invalid_agent_public_key",
          message: "agentPublicKey must be a valid Stellar Ed25519 public key (G...)",
        });
      }
    }

    try {
      const result = await prepareX402ForSmartAccount({
        url: targetUrl,
        smartAccountId,
        contextRuleId,
        agentPublicKey: agentPublicKey || undefined,
        maxAmountUsdc,
        bypassClientSimCheck,
      });

      const httpStatus = result.ok
        ? 200
        : result.status && result.status >= 400
          ? result.status
          : 402;
      return res.status(httpStatus).json(result);
    } catch (err) {
      return res.status(500).json({
        ok: false,
        stage: "agent_prepare_error",
        error: "agent_prepare_failed",
        message: sanitizeErrorMessage(err, "Unexpected x402 agent prepare error"),
      });
    }
  });

  // POST /api/x402/agent/pay — Execute real Smart Account x402 settlement:
  //   Mode A (Zero-Secret Browser Flow): { endpoint, smartAccountId, contextRuleId, signedTxXdr, paymentRequiredHeader?, bypassClientSimCheck? }
  //   Mode B (Pre-Encoded Header Flow):  { endpoint, paymentSignatureHeader, smartAccountId?, contextRuleId? }
  //   Mode C (CLI-Only Backward Compat): { endpoint, smartAccountId, contextRuleId, agentSecretKey, maxAmountUsdc?, bypassClientSimCheck? }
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
    const signedTxXdr =
      typeof body.signedTxXdr === "string"
        ? body.signedTxXdr.trim()
        : typeof body.signedTransactionXdr === "string"
          ? body.signedTransactionXdr.trim()
          : "";
    const paymentSignatureHeader =
      typeof body.paymentSignatureHeader === "string"
        ? body.paymentSignatureHeader.trim()
        : typeof body.paymentSignature === "string"
          ? body.paymentSignature.trim()
          : "";
    const paymentRequiredHeader =
      typeof body.paymentRequiredHeader === "string"
        ? body.paymentRequiredHeader.trim()
        : undefined;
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
        message: sanitizeErrorMessage(err, "Invalid endpoint"),
      });
    }

    // Mode B: Pre-encoded x402 v2 PAYMENT-SIGNATURE header (zero-secret)
    if (paymentSignatureHeader) {
      try {
        const result = await submitX402PaymentSignatureHeader({
          url: targetUrl,
          paymentSignatureHeader,
          smartAccountId: StrKey.isValidContract(smartAccountId) ? smartAccountId : undefined,
          contextRuleId: Number.isInteger(contextRuleId) && contextRuleId >= 0 ? contextRuleId : undefined,
        });
        const httpStatus = result.ok
          ? 200
          : result.status && result.status >= 400
            ? result.status
            : 402;
        return res.status(httpStatus).json(result);
      } catch (err) {
        const isValidation = /Invalid paymentSignatureHeader|Missing required/i.test(
          err instanceof Error ? err.message : ""
        );
        return res.status(isValidation ? 400 : 500).json({
          ok: false,
          stage: isValidation ? "invalid_request" : "agent_pay_error",
          error: isValidation ? "invalid_payment_signature_header" : "agent_pay_failed",
          message: sanitizeErrorMessage(err, "Unexpected x402 payment signature error"),
        });
      }
    }

    // Mode A & Mode C require valid smartAccountId + contextRuleId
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

    // Mode A: Browser-signed Transaction XDR (zero-secret primary path!)
    if (signedTxXdr) {
      try {
        const result = await settleSignedX402FromSmartAccount({
          url: targetUrl,
          smartAccountId,
          contextRuleId,
          signedTxXdr,
          paymentRequiredHeader,
          maxAmountUsdc,
          bypassClientSimCheck,
        });

        const httpStatus = result.ok
          ? 200
          : result.status && result.status >= 400
            ? result.status
            : 402;
        return res.status(httpStatus).json(result);
      } catch (err) {
        return res.status(500).json({
          ok: false,
          stage: "agent_pay_error",
          error: "agent_pay_failed",
          message: sanitizeErrorMessage(err, "Unexpected x402 signed payment error"),
        });
      }
    }

    // Mode C: Legacy CLI-only backward compatibility (scripts/phase3-e2e.mjs)
    if (!agentSecretKey) {
      return res.status(400).json({
        ok: false,
        stage: "invalid_request",
        error: "missing_signed_payment",
        message:
          "Provide signedTxXdr (from browser-signed /api/x402/agent/prepare flow) or paymentSignatureHeader.",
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
        message: sanitizeErrorMessage(err, "Unexpected x402 agent payment error"),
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
  prepareX402ForSmartAccount,
  settleSignedX402FromSmartAccount,
  submitX402PaymentSignatureHeader,
};
export default x402Router;
