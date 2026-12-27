import crypto from "node:crypto";
import { Router } from "express";
import {
  RelayerErrorCodes,
  RelayerHttpError,
  getRelayerStatus,
  handleRelayerSubmission,
  isTransientRpcError,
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
 * Derives client IP safely:
 * - Uses Express `req.ip` ONLY when `trust proxy` has been explicitly enabled
 *   (via `MERIDIAN_TRUST_PROXY` in `server/index.mjs`).
 * - Otherwise uses `req.socket?.remoteAddress` directly and ignores spoofable
 *   `x-forwarded-for` headers.
 */
export function resolveClientIp(req) {
  const trustProxyEnabled = Boolean(req.app?.get?.("trust proxy"));
  if (trustProxyEnabled && req.ip) {
    return req.ip;
  }
  return req.socket?.remoteAddress || req.ip || "unknown";
}

function timingSafeTokenMatch(expected, provided) {
  const expectedDigest = crypto.createHash("sha256").update(expected, "utf8").digest();
  const providedDigest = crypto.createHash("sha256").update(provided, "utf8").digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}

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
    const ip = resolveClientIp(req);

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

/**
 * Optional token gate for Testnet faucet routes when `MERIDIAN_FAUCET_TOKEN` is set.
 * Accepts either `x-meridian-faucet-token: <token>` or `Authorization: Bearer <token>`.
 */
export function createFaucetTokenGate() {
  return function faucetTokenGateMiddleware(req, res, next) {
    const requiredToken = String(process.env.MERIDIAN_FAUCET_TOKEN ?? "").trim();
    if (!requiredToken) {
      return next();
    }

    const headerToken =
      typeof req.headers["x-meridian-faucet-token"] === "string"
        ? req.headers["x-meridian-faucet-token"].trim()
        : "";
    const authHeader =
      typeof req.headers.authorization === "string"
        ? req.headers.authorization.trim()
        : "";
    const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const provided = headerToken || bearerToken;

    if (!provided || !timingSafeTokenMatch(requiredToken, provided)) {
      return res.status(401).json({
        success: false,
        code: "FAUCET_UNAUTHORIZED",
        errorCode: "FAUCET_UNAUTHORIZED",
        error: "Valid Meridian faucet token is required",
        message: "Valid Meridian faucet token is required",
        data: { code: "FAUCET_UNAUTHORIZED" },
      });
    }

    return next();
  };
}

/**
 * Dedicated stricter faucet middleware: optional `MERIDIAN_FAUCET_TOKEN` gate +
 * tighter per-IP fixed-window rate limiter (default 12 req/min).
 */
export function createFaucetRateLimiter({ windowMs = 60_000, maxRequests = 12 } = {}) {
  const tokenGate = createFaucetTokenGate();
  const ipLimiter = createIpRateLimiter({ windowMs, maxRequests });

  return function faucetRateLimitMiddleware(req, res, next) {
    return tokenGate(req, res, () => ipLimiter(req, res, next));
  };
}

/**
 * Per-target-contract cooldown middleware for `/api/faucet/fund-account` (default 10s).
 * Prevents rapid repeated draining to the same Smart Account / address.
 */
export function createFundAccountCooldownMiddleware({ cooldownMs = 10_000 } = {}) {
  const cooldowns = new Map();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [target, expiresAt] of cooldowns.entries()) {
      if (now >= expiresAt) {
        cooldowns.delete(target);
      }
    }
  }, Math.max(cooldownMs, 30_000));
  if (typeof cleanupTimer.unref === "function") {
    cleanupTimer.unref();
  }

  return function fundAccountCooldownMiddleware(req, res, next) {
    const body = req.body ?? {};
    const rawTarget = body.smartAccountId ?? body.accountId ?? body.address;
    const target = typeof rawTarget === "string" ? rawTarget.trim() : "";
    if (!target) {
      return next();
    }

    const now = Date.now();
    const expiresAt = cooldowns.get(target);
    if (expiresAt && now < expiresAt) {
      const retryAfterSec = Math.max(1, Math.ceil((expiresAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        success: false,
        code: RelayerErrorCodes.RATE_LIMITED,
        errorCode: RelayerErrorCodes.RATE_LIMITED,
        error: `Target account funding cooldown active (${Math.round(cooldownMs / 1000)}s per account)`,
        message: `This account was just funded. Retry in ${retryAfterSec}s.`,
        data: { code: RelayerErrorCodes.RATE_LIMITED, retryAfterSec },
      });
    }

    const nextExpiresAt = now + cooldownMs;
    cooldowns.set(target, nextExpiresAt);

    // Release cooldown immediately if request failed client-side validation (HTTP 400)
    res.on("finish", () => {
      if (res.statusCode === 400 && cooldowns.get(target) === nextExpiresAt) {
        cooldowns.delete(target);
      }
    });

    return next();
  };
}

const STROOPS_PER_USDC = 10_000_000n;
const DEFAULT_FAUCET_ACCOUNT_CAP_USDC = (() => {
  const parsed = Number(process.env.MERIDIAN_FAUCET_ACCOUNT_CAP_USDC ?? 30);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
})();
const DEFAULT_FAUCET_ACCOUNT_WINDOW_MS = (() => {
  const parsed = Number(
    process.env.MERIDIAN_FAUCET_ACCOUNT_WINDOW_MS ?? 60 * 60 * 1000
  );
  return Number.isFinite(parsed) && parsed >= 1000 ? parsed : 60 * 60 * 1000;
})();

function parseFaucetUsdcStroops(raw) {
  const str = String(raw ?? "15").trim();
  if (!/^\d+(\.\d{1,7})?$/.test(str)) return null;
  const [whole, frac = ""] = str.split(".");
  const stroops = BigInt(whole) * STROOPS_PER_USDC + BigInt(frac.padEnd(7, "0"));
  return stroops > 0n ? stroops : null;
}

function formatUsdcTwoDp(stroops) {
  const safe = stroops > 0n ? stroops : 0n;
  return (Number(safe) / 1e7).toFixed(2);
}

/**
 * Per-target-account rolling-window cumulative USDC cap for `/api/faucet/fund-account`
 * (and its `/api/relayer/faucet/fund-account` alias).
 * Default: 30 USDC per account per 60 minutes — enough for initial 15 USDC + 1 top-up
 * (50+ full Golden Path tours), while blocking repeated rapid draining (e.g., 3x +15 USDC).
 * Failed / non-2xx requests automatically roll back their reservation.
 */
export function createFundAccountBudgetMiddleware({
  maxUsdcPerWindow = DEFAULT_FAUCET_ACCOUNT_CAP_USDC,
  windowMs = DEFAULT_FAUCET_ACCOUNT_WINDOW_MS,
  nowFn = () => Date.now(),
} = {}) {
  const capStroops = BigInt(Math.round(maxUsdcPerWindow * 1e7));
  const grantsByTarget = new Map();

  const cleanupTimer = setInterval(() => {
    const now = nowFn();
    for (const [target, list] of grantsByTarget.entries()) {
      const fresh = list.filter((entry) => now - entry.ts < windowMs);
      if (fresh.length > 0) {
        grantsByTarget.set(target, fresh);
      } else {
        grantsByTarget.delete(target);
      }
    }
  }, Math.max(Math.min(windowMs, 300_000), 30_000));
  if (typeof cleanupTimer.unref === "function") {
    cleanupTimer.unref();
  }

  return function fundAccountBudgetMiddleware(req, res, next) {
    const body = req.body ?? {};
    const rawTarget = body.smartAccountId ?? body.accountId ?? body.address;
    const target = typeof rawTarget === "string" ? rawTarget.trim() : "";
    if (!target) {
      return next();
    }

    const rawAmount = body.usdcAmount ?? body.amountUsdc ?? body.amount ?? "15";
    const reqStroops = parseFaucetUsdcStroops(rawAmount);
    if (reqStroops === null) {
      // Let handleFundAccount return HTTP 400 for malformed/non-positive amounts
      return next();
    }

    const now = nowFn();
    const activeEntries = (grantsByTarget.get(target) ?? []).filter(
      (entry) => now - entry.ts < windowMs
    );
    const usedStroops = activeEntries.reduce((sum, entry) => sum + entry.stroops, 0n);

    if (usedStroops + reqStroops > capStroops) {
      if (activeEntries.length > 0) {
        grantsByTarget.set(target, activeEntries);
      } else {
        grantsByTarget.delete(target);
      }

      const oldestTs = activeEntries[0]?.ts ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      const remainingStroops = capStroops > usedStroops ? capStroops - usedStroops : 0n;
      const usedLabel = formatUsdcTwoDp(usedStroops);
      const remainingLabel = formatUsdcTwoDp(remainingStroops);
      const retryLabel =
        retryAfterSec >= 60
          ? `${Math.ceil(retryAfterSec / 60)}m`
          : `${retryAfterSec}s`;

      res.setHeader("Retry-After", String(retryAfterSec));
      res.setHeader("X-Faucet-Account-Cap-Usdc", String(maxUsdcPerWindow));
      res.setHeader("X-Faucet-Account-Remaining-Usdc", remainingLabel);
      return res.status(429).json({
        success: false,
        code: "FAUCET_ACCOUNT_CAP_EXCEEDED",
        errorCode: "FAUCET_ACCOUNT_CAP_EXCEEDED",
        error: `Per-account Testnet faucet cap reached (${maxUsdcPerWindow} USDC per ${Math.round(windowMs / 60_000)}m)`,
        message:
          usedStroops === 0n
            ? `Requested ${formatUsdcTwoDp(reqStroops)} USDC exceeds the ${maxUsdcPerWindow} USDC per-account faucet cap.`
            : `This Testnet account reached the ${maxUsdcPerWindow} USDC per-hour faucet cap (${usedLabel}/${maxUsdcPerWindow} USDC used; ${remainingLabel} USDC remaining). Retry in ${retryLabel} or create a new Testnet account.`,
        data: {
          code: "FAUCET_ACCOUNT_CAP_EXCEEDED",
          capUsdc: maxUsdcPerWindow,
          usedUsdc: usedLabel,
          remainingUsdc: remainingLabel,
          retryAfterSec,
        },
      });
    }

    const reservation = { ts: now, stroops: reqStroops };
    activeEntries.push(reservation);
    grantsByTarget.set(target, activeEntries);

    const remainingAfter = capStroops - (usedStroops + reqStroops);
    res.setHeader("X-Faucet-Account-Cap-Usdc", String(maxUsdcPerWindow));
    res.setHeader("X-Faucet-Account-Remaining-Usdc", formatUsdcTwoDp(remainingAfter));

    let released = false;
    const rollbackIfFailed = () => {
      if (released) return;
      if (res.statusCode >= 400 || !res.writableEnded) {
        released = true;
        const curr = grantsByTarget.get(target);
        if (!curr) return;
        const nextList = curr.filter((entry) => entry !== reservation);
        if (nextList.length > 0) {
          grantsByTarget.set(target, nextList);
        } else {
          grantsByTarget.delete(target);
        }
      }
    };

    res.on("finish", rollbackIfFailed);
    res.on("close", rollbackIfFailed);

    return next();
  };
}

export const faucetRateLimiter = createFaucetRateLimiter({
  windowMs: 60_000,
  maxRequests: 12,
});
export const fundAccountCooldown = createFundAccountCooldownMiddleware({
  cooldownMs: 10_000,
});
export const fundAccountBudget = createFundAccountBudgetMiddleware();

function sendErrorResponse(res, err) {
  if (res.headersSent) {
    return undefined;
  }

  if (err instanceof RelayerHttpError) {
    const safeStatus =
      err.status === 502 ? 503 : Number.isInteger(err.status) ? err.status : 500;
    return res.status(safeStatus).json({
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
    const safeStatus =
      err.status === 502 ? 503 : Number.isInteger(err.status) ? err.status : 500;
    return res.status(safeStatus).json({
      success: false,
      error: err.message,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
  }

  const safeMessage = redactSecrets(err?.message || "Internal relayer error");
  if (isTransientRpcError(err)) {
    return res.status(503).json({
      success: false,
      code: RelayerErrorCodes.SPONSOR_UNAVAILABLE,
      errorCode: RelayerErrorCodes.SPONSOR_UNAVAILABLE,
      error: safeMessage,
      message: safeMessage,
      data: {
        code: RelayerErrorCodes.SPONSOR_UNAVAILABLE,
        message: safeMessage,
        retryable: true,
      },
    });
  }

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
export function createFaucetRouter({
  rateLimitMax,
  windowMs,
  cooldownMs,
  accountCapUsdc,
  accountWindowMs,
} = {}) {
  const router = Router();
  const hasCustomLimit = rateLimitMax !== undefined || windowMs !== undefined;
  const limiter = hasCustomLimit
    ? createFaucetRateLimiter({
        windowMs: windowMs ?? 60_000,
        maxRequests: rateLimitMax ?? 12,
      })
    : faucetRateLimiter;
  const targetCooldown =
    cooldownMs !== undefined
      ? createFundAccountCooldownMiddleware({ cooldownMs })
      : fundAccountCooldown;
  const targetBudget =
    accountCapUsdc !== undefined || accountWindowMs !== undefined
      ? createFundAccountBudgetMiddleware({
          maxUsdcPerWindow: accountCapUsdc ?? DEFAULT_FAUCET_ACCOUNT_CAP_USDC,
          windowMs: accountWindowMs ?? DEFAULT_FAUCET_ACCOUNT_WINDOW_MS,
        })
      : fundAccountBudget;

  router.use(limiter);

  router.post("/fund-account", targetCooldown, targetBudget, handleFundAccount);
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
export function createRelayerRouter({
  rateLimitMax = 120,
  windowMs = 60_000,
  faucetLimiter = faucetRateLimiter,
  faucetFundCooldown = fundAccountCooldown,
  faucetFundBudget = fundAccountBudget,
} = {}) {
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

  // Faucet aliases under /api/relayer/faucet/* share the stricter faucetRateLimiter,
  // per-target cooldown, and per-account cumulative USDC cap
  router.post(
    "/faucet/fund-account",
    faucetLimiter,
    faucetFundCooldown,
    faucetFundBudget,
    handleFundAccount
  );
  router.post("/faucet/pay-invoice", faucetLimiter, handlePayInvoice);
  router.post("/faucet/create-supplier", faucetLimiter, handleCreateSupplier);

  return router;
}

export const relayerRouter = createRelayerRouter();
export const faucetRouter = createFaucetRouter();

export default relayerRouter;
