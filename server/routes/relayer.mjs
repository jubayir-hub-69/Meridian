import { Router } from "express";
import {
  RelayerErrorCodes,
  RelayerHttpError,
  getRelayerStatus,
  handleRelayerSubmission,
  redactSecrets,
  sponsorTransactionXdr,
} from "../relayer.mjs";
import {
  FaucetError,
  fundSmartAccountWithUsdc,
  getOrProvisionEurcSupplier,
  simulateRemoteClientInvoicePayment,
} from "../faucet.mjs";

/**
 * Simple in-memory fixed-window IP rate limiter (default 60 req/min).
 */
export function createIpRateLimiter({ windowMs = 60_000, maxRequests = 60 } = {}) {
  const hits = new Map();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits.entries()) {
      if (now >= entry.resetAt) {
        hits.delete(ip);
      }
    }
  }, windowMs);
  if (typeof cleanupTimer.unref === "function") {
    cleanupTimer.unref();
  }

  return function rateLimitMiddleware(req, res, next) {
    const forwarded = req.headers["x-forwarded-for"];
    const ip =
      (typeof forwarded === "string" && forwarded.split(",")[0].trim()) ||
      req.ip ||
      req.socket?.remoteAddress ||
      "unknown";

    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, maxRequests - entry.count);
    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        success: false,
        code: RelayerErrorCodes.RATE_LIMITED,
        errorCode: RelayerErrorCodes.RATE_LIMITED,
        error: `Rate limit exceeded (${maxRequests} requests per ${Math.round(windowMs / 1000)}s)`,
        message: `Rate limit exceeded. Retry in ${retryAfterSec}s.`,
        data: { code: RelayerErrorCodes.RATE_LIMITED, retryAfterSec },
      });
    }

    return next();
  };
}

function sendErrorResponse(res, err) {
  if (err instanceof RelayerHttpError) {
    return res.status(err.status).json({
      success: false,
      code: err.code,
      errorCode: err.code,
      error: err.message,
      message: err.message,
      data: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
      ...(err.details ? { details: err.details } : {}),
    });
  }

  if (err instanceof FaucetError) {
    return res.status(err.status).json({
      success: false,
      error: err.message,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
  }

  const safeMessage = redactSecrets(err?.message || "Internal relayer error");
  return res.status(500).json({
    success: false,
    code: "INTERNAL_ERROR",
    errorCode: "INTERNAL_ERROR",
    error: safeMessage,
    message: safeMessage,
    data: { code: "INTERNAL_ERROR", message: safeMessage },
  });
}

async function handleFundAccount(req, res) {
  try {
    const body = req.body ?? {};
    const smartAccountId = body.smartAccountId ?? body.accountId ?? body.address;
    const usdcAmount = body.usdcAmount ?? body.amountUsdc ?? body.amount ?? "15";
    const result = await fundSmartAccountWithUsdc(smartAccountId, usdcAmount);
    return res.status(200).json(result);
  } catch (err) {
    return sendErrorResponse(res, err);
  }
}

async function handlePayInvoice(req, res) {
  try {
    const body = req.body ?? {};
    const targetAddress = body.targetAddress ?? body.muxedAddress ?? body.destination;
    const amountUsdc = body.amountUsdc ?? body.usdcAmount ?? body.amount ?? "1";
    const headerKey = req.headers["idempotency-key"];
    const idempotencyKey =
      body.idempotencyKey ??
      (typeof headerKey === "string" && headerKey.trim() ? headerKey.trim() : undefined);
    const result = await simulateRemoteClientInvoicePayment({
      targetAddress,
      amountUsdc,
      idempotencyKey,
    });
    return res.status(200).json(result);
  } catch (err) {
    return sendErrorResponse(res, err);
  }
}

async function handleCreateSupplier(req, res) {
  try {
    const body = req.body ?? {};
    const includeEurc = body.includeEurc !== false;
    const fresh = body.fresh === true;
    // Never expose secrets in HTTP! Returns funded EURC Supplier/Keeper (or fresh Friendbot account if fresh=true).
    const result = await getOrProvisionEurcSupplier({ includeEurc, fresh });
    return res.status(200).json(result);
  } catch (err) {
    return sendErrorResponse(res, err);
  }
}

/**
 * Standalone Faucet router — mount at `/api/faucet`.
 * Routes:
 * - POST /api/faucet/fund-account
 * - POST /api/faucet/pay-invoice
 * - POST /api/faucet/create-supplier
 */
export function createFaucetRouter({ rateLimitMax = 60, windowMs = 60_000 } = {}) {
  const router = Router();
  router.use(createIpRateLimiter({ windowMs, maxRequests: rateLimitMax }));

  router.post("/fund-account", handleFundAccount);
  router.post("/pay-invoice", handlePayInvoice);
  router.post("/create-supplier", handleCreateSupplier);

  return router;
}

/**
 * Relayer router — mount at `/api/relayer` (directly compatible with SmartAccountKit `relayerUrl`).
 * Routes:
 * - POST /api/relayer                 ({ func, auth } or { xdr })
 * - POST /api/relayer/sponsor-xdr     ({ xdr } — fee-bumps signed tx or sponsors 0-XLM Smart Account XDR)
 * - GET  /api/relayer/status          (readiness, OZ Channels boolean, sponsor pubkey & XLM balance, allowlist)
 * - POST /api/relayer/faucet/*        (aliases for faucet routes so both /api/faucet/* and /api/relayer/faucet/* work)
 */
export function createRelayerRouter({ rateLimitMax = 120, windowMs = 60_000 } = {}) {
  const router = Router();
  const rateLimit = createIpRateLimiter({ windowMs, maxRequests: rateLimitMax });

  router.get("/status", async (_req, res) => {
    try {
      const status = await getRelayerStatus();
      return res.status(200).json({ success: true, ...status });
    } catch (err) {
      return sendErrorResponse(res, err);
    }
  });

  router.post("/", rateLimit, async (req, res) => {
    try {
      const result = await handleRelayerSubmission(req.body);
      return res.status(200).json(result);
    } catch (err) {
      return sendErrorResponse(res, err);
    }
  });

  router.post("/sponsor-xdr", rateLimit, async (req, res) => {
    try {
      const result = await sponsorTransactionXdr({ xdr: req.body?.xdr });
      return res.status(200).json(result);
    } catch (err) {
      return sendErrorResponse(res, err);
    }
  });

  // Faucet aliases under /api/relayer/faucet/* as well as dedicated /api/faucet/*
  router.post("/faucet/fund-account", rateLimit, handleFundAccount);
  router.post("/faucet/pay-invoice", rateLimit, handlePayInvoice);
  router.post("/faucet/create-supplier", rateLimit, handleCreateSupplier);

  return router;
}

export const relayerRouter = createRelayerRouter();
export const faucetRouter = createFaucetRouter();

export default relayerRouter;
