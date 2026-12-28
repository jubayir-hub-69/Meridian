/**
 * Meridian Phase 3 — Live Read-Only Account, Invoice, Oracle, Agent & Proof Routes
 *
 * Mounted at `/api` in `server/index.mjs`:
 * - GET /api/health
 * - GET /api/account/:contractId/summary
 * - GET /api/account/:contractId/rules/:ruleId
 * - GET /api/invoices/:owner
 * - GET /api/oracles
 * - GET /api/agents/:smartAccountId/:ruleId
 * - GET /api/proof
 *
 * All responses follow a strict uniform JSON envelope:
 * - Success: `{ ok: true, data, fetchedAt, ledger }`
 * - Failure: `{ ok: false, error, code }`
 */

import { Router } from "express";
import {
  getAccountSummary,
  getAgentPolicyState,
  getHealthState,
  getInvoicesWithLiveMuxedEvents,
  getOracleAndPoolState,
  getProofManifest,
  getSmartAccountRulePresence,
} from "../indexer.mjs";

function sendSuccess(res, result) {
  return res.json({
    ok: true,
    data: result.data,
    fetchedAt: new Date().toISOString(),
    ledger: result.ledger ?? null,
  });
}

function sendError(res, err, fallbackCode = "INDEXER_ERROR") {
  const statusCode =
    Number.isInteger(err?.statusCode) && err.statusCode >= 400
      ? err.statusCode
      : 500;
  const code = err?.code ?? fallbackCode;
  const message = err instanceof Error ? err.message : String(err);
  return res.status(statusCode).json({
    ok: false,
    error: message,
    code,
  });
}

export function createAccountRouter(deps = {}) {
  const handlers = {
    getHealthState,
    getAccountSummary,
    getSmartAccountRulePresence,
    getInvoicesWithLiveMuxedEvents,
    getOracleAndPoolState,
    getAgentPolicyState,
    getProofManifest,
    ...deps,
  };
  const router = Router();

  router.get("/health", async (_req, res) => {
    try {
      const result = await handlers.getHealthState();
      return sendSuccess(res, result);
    } catch (err) {
      return sendError(res, err, "HEALTH_CHECK_FAILED");
    }
  });

  router.get("/account/:contractId/summary", async (req, res) => {
    try {
      const result = await handlers.getAccountSummary(req.params.contractId);
      return sendSuccess(res, result);
    } catch (err) {
      return sendError(res, err, "ACCOUNT_SUMMARY_FAILED");
    }
  });

  router.get("/account/:contractId/rules/:ruleId", async (req, res) => {
    try {
      const result = await handlers.getSmartAccountRulePresence(
        req.params.contractId,
        req.params.ruleId
      );
      return sendSuccess(res, result);
    } catch (err) {
      return sendError(res, err, "RULE_PRESENCE_FAILED");
    }
  });

  router.get("/invoices/:owner", async (req, res) => {
    try {
      const result = await handlers.getInvoicesWithLiveMuxedEvents(req.params.owner);
      return sendSuccess(res, result);
    } catch (err) {
      return sendError(res, err, "INVOICES_SCAN_FAILED");
    }
  });

  router.get("/oracles", async (req, res) => {
    try {
      const amountUsdc =
        typeof req.query?.amountUsdc === "string"
          ? req.query.amountUsdc.trim()
          : undefined;
      const slippageBps =
        typeof req.query?.slippageBps === "string"
          ? req.query.slippageBps.trim()
          : undefined;
      const result = await handlers.getOracleAndPoolState({
        ...(amountUsdc !== undefined && amountUsdc !== "" ? { amountUsdc } : {}),
        ...(slippageBps !== undefined && slippageBps !== ""
          ? { slippageBps }
          : {}),
      });
      return sendSuccess(res, result);
    } catch (err) {
      return sendError(res, err, "ORACLES_INSPECT_FAILED");
    }
  });

  router.get("/agents/:smartAccountId/:ruleId", async (req, res) => {
    try {
      const result = await handlers.getAgentPolicyState(
        req.params.smartAccountId,
        req.params.ruleId
      );
      return sendSuccess(res, result);
    } catch (err) {
      return sendError(res, err, "AGENT_POLICY_READ_FAILED");
    }
  });

  router.get("/proof", async (_req, res) => {
    try {
      const result = await handlers.getProofManifest();
      return sendSuccess(res, result);
    } catch (err) {
      return sendError(res, err, "PROOF_MANIFEST_FAILED");
    }
  });

  return router;
}

export default createAccountRouter;
