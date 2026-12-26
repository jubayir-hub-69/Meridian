/**
 * Meridian Phase 3 — Unified Express Backend Server Entrypoint (Stellar Testnet)
 *
 * Mounts:
 * - `/api`          -> Live Stellar RPC / Horizon / XOXNO Indexer (`server/routes/account.mjs`)
 * - `/api/relayer`  -> Dual-mode Gasless Fee-Sponsoring Relayer (`server/routes/relayer.mjs`)
 * - `/api/faucet`   -> Zero-CAPTCHA Real Testnet Circle USDC Faucet (`server/routes/relayer.mjs`)
 * - `/api/x402`     -> Live x402 Paid API & Smart Account Agent Client (`server/routes/x402.mjs`)
 *
 * Exports `createApp()` and `startServer(port)` for programmatic use (e.g. `scripts/phase3-e2e.mjs`),
 * and boots directly when executed via `node server/index.mjs` (`npm run server:dev`).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { config } from "./config.mjs";
import { getProofManifest } from "./indexer.mjs";
import { createAccountRouter } from "./routes/account.mjs";
import { relayerRouter, faucetRouter } from "./routes/relayer.mjs";
import x402Router, { initX402Server } from "./routes/x402.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, "..", "web");
const WEB_DIST_DIR = path.join(WEB_DIR, "dist");
const WEB_INDEX_HTML = path.join(WEB_DIST_DIR, "index.html");
const WEB_DEV_INDEX_HTML = path.join(WEB_DIR, "index.html");

const DEFAULT_CONNECT_ORIGINS = Object.freeze([
  "https://soroban-testnet.stellar.org",
  "https://horizon-testnet.stellar.org",
]);

/**
 * Extracts exact CSP `'sha256-...'` hashes for all inline executable `<script>` blocks
 * in an HTML document (normalizing CRLF/CR to LF per WHATWG HTML parsing rules).
 */
export function extractInlineScriptHashes(html) {
  if (typeof html !== "string" || html.length === 0) {
    return [];
  }

  const hashes = new Set();
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    const attrs = match[1] ?? "";
    const content = match[2] ?? "";

    // Skip external scripts (`src=...`) and empty scripts
    if (/\bsrc\s*=/i.test(attrs) || content.length === 0) {
      continue;
    }

    // Skip non-executable script types (e.g., application/json, application/ld+json)
    const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (typeMatch) {
      const scriptType = (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? "")
        .trim()
        .toLowerCase();
      if (
        scriptType &&
        scriptType !== "module" &&
        scriptType !== "text/javascript" &&
        scriptType !== "application/javascript"
      ) {
        continue;
      }
    }

    const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const digest = crypto
      .createHash("sha256")
      .update(normalized, "utf8")
      .digest("base64");
    hashes.add(`'sha256-${digest}'`);
  }

  return [...hashes];
}

export function resolveIndexHtmlPath({
  distIndexPath = WEB_INDEX_HTML,
  devIndexPath = WEB_DEV_INDEX_HTML,
} = {}) {
  if (fs.existsSync(distIndexPath)) {
    return distIndexPath;
  }
  if (fs.existsSync(devIndexPath)) {
    return devIndexPath;
  }
  return null;
}

function getConfiguredConnectOrigins() {
  const origins = new Set(DEFAULT_CONNECT_ORIGINS);
  for (const candidate of [config.sorobanRpcUrl, config.horizonUrl]) {
    try {
      if (candidate) {
        const origin = new URL(candidate).origin;
        if (origin && origin !== "null") {
          origins.add(origin);
        }
      }
    } catch {
      // Ignore malformed custom URL
    }
  }
  return [...origins];
}

/**
 * Builds Meridian's strict Content-Security-Policy header value.
 * Never uses `'unsafe-inline'` or `'unsafe-eval'` in `script-src`.
 */
export function buildContentSecurityPolicy({
  scriptHashes = [],
  connectOrigins = getConfiguredConnectOrigins(),
} = {}) {
  const uniqueHashes = [...new Set(scriptHashes.filter(Boolean))];
  const uniqueConnect = [...new Set(connectOrigins.filter(Boolean))];

  const directives = [
    "default-src 'self'",
    ["script-src 'self'", ...uniqueHashes].join(" "),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    ["connect-src 'self'", ...uniqueConnect].join(" "),
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ];

  return directives.join("; ");
}

/**
 * Builds the complete set of HTTP security headers applied to all Meridian responses.
 * Explicitly keeps WebAuthn Passkey features (`publickey-credentials-get` and
 * `publickey-credentials-create`) unblocked in `Permissions-Policy`.
 */
export function buildSecurityHeaders({
  indexHtmlPath = resolveIndexHtmlPath(),
  scriptHashes,
  connectOrigins,
} = {}) {
  let resolvedHashes = scriptHashes;
  if (!Array.isArray(resolvedHashes)) {
    resolvedHashes = [];
    if (indexHtmlPath && fs.existsSync(indexHtmlPath)) {
      try {
        const html = fs.readFileSync(indexHtmlPath, "utf8");
        resolvedHashes = extractInlineScriptHashes(html);
      } catch {
        resolvedHashes = [];
      }
    }
  }

  return Object.freeze({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Content-Security-Policy": buildContentSecurityPolicy({
      scriptHashes: resolvedHashes,
      ...(connectOrigins ? { connectOrigins } : {}),
    }),
  });
}

export function createSecurityHeadersMiddleware(options = {}) {
  const headers = buildSecurityHeaders(options);
  return function securityHeadersMiddleware(_req, res, next) {
    for (const [name, value] of Object.entries(headers)) {
      res.setHeader(name, value);
    }
    next();
  };
}

export function parseTrustProxySetting(raw = process.env.MERIDIAN_TRUST_PROXY) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || trimmed === "0" || trimmed.toLowerCase() === "false") {
    return false;
  }
  if (trimmed.toLowerCase() === "true") {
    return true;
  }
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  return trimmed;
}

export function isFreshQueryParam(query) {
  const raw = query?.fresh;
  if (raw === true) return true;
  const val = String(raw ?? "").trim().toLowerCase();
  return val === "1" || val === "true";
}

const ENDPOINT_DIRECTORY = Object.freeze([
  "GET  /api/health",
  "GET  /api/account/:contractId/summary",
  "GET  /api/invoices/:owner",
  "GET  /api/oracles",
  "GET  /api/agents/:smartAccountId/:ruleId",
  "GET  /api/proof",
  "GET  /api/relayer/status",
  "POST /api/relayer",
  "POST /api/relayer/sponsor-xdr",
  "POST /api/faucet/fund-account",
  "POST /api/faucet/pay-invoice",
  "POST /api/faucet/create-supplier",
  "GET  /api/x402/info",
  "GET  /api/x402/paid/fx-brief",
  "GET  /api/x402/paid/yield-brief",
  "POST /api/x402/agent/prepare",
  "POST /api/x402/agent/pay",
]);

const EXPOSED_CORS_HEADERS = [
  "PAYMENT-REQUIRED",
  "PAYMENT-RESPONSE",
  "X-PAYMENT-RESPONSE",
];

function buildCorsOptionsDelegate(corsOriginConfig = config.corsOrigin) {
  const raw = String(corsOriginConfig ?? "").trim();
  if (raw === "*") {
    return (_req, callback) =>
      callback(null, {
        origin: true,
        credentials: false,
        exposedHeaders: EXPOSED_CORS_HEADERS,
      });
  }

  const allowedOrigins = new Set(
    raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );

  return (req, callback) => {
    const origin = req.header("Origin");
    const host = req.get("host");
    const sameOrigin = host ? `${req.protocol}://${host}` : "";

    // Allow requests without Origin (curl/server-to-server), true same-origin
    // browser requests (e.g. Vite modulepreload/script crossorigin + same-origin
    // /api fetches on npm start), and explicitly configured frontend origins.
    if (!origin || (sameOrigin && origin === sameOrigin) || allowedOrigins.has(origin)) {
      return callback(null, {
        origin: true,
        credentials: true,
        exposedHeaders: EXPOSED_CORS_HEADERS,
      });
    }

    const err = new Error(`CORS origin "${origin}" is not allowed`);
    err.statusCode = 403;
    err.code = "CORS_ORIGIN_DENIED";
    return callback(err, { origin: false });
  };
}

function requestLogger(req, res, next) {
  const start = Date.now();
  const safePath = String(req.originalUrl ?? req.path ?? "/").split("?")[0];
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    // Log method, mounted path (query stripped), status, duration only
    console.log(
      `[Meridian] ${req.method} ${safePath} -> ${res.statusCode} (${durationMs}ms)`
    );
  });
  next();
}

/**
 * Builds and configures the Express application without binding a network port.
 */
export function createApp({
  enableLogging = true,
  trustProxy = parseTrustProxySetting(),
  securityHeadersOptions = {},
} = {}) {
  const app = express();
  app.disable("x-powered-by");

  if (trustProxy !== false) {
    app.set("trust proxy", trustProxy);
  }

  // Apply strict HTTP security headers & CSP to EVERY response (SPA, /api/*, 4xx/5xx)
  app.use(createSecurityHeadersMiddleware(securityHeadersOptions));

  app.use(cors(buildCorsOptionsDelegate(config.corsOrigin)));
  app.use(express.json({ limit: "1mb" }));

  if (enableLogging) {
    app.use(requestLogger);
  }

  const hasBuiltFrontend = fs.existsSync(WEB_INDEX_HTML);

  // Root discovery endpoint when built frontend is not present (API-only mode)
  if (!hasBuiltFrontend) {
    app.get("/", (_req, res) => {
      res.json({
        ok: true,
        service: "Meridian Backend",
        network: config.network,
        endpoints: ENDPOINT_DIRECTORY,
      });
    });
  }

  // Wire `/api/proof` with 15-second TTL cache and `?fresh=1` live bypass
  app.get("/api/proof", async (req, res) => {
    try {
      const fresh = isFreshQueryParam(req.query);
      const result = await getProofManifest({ fresh });
      if (result.cacheStatus) {
        res.setHeader("X-Meridian-Cache", result.cacheStatus);
      }
      return res.json({
        ok: true,
        data: result.data,
        fetchedAt: new Date().toISOString(),
        ledger: result.ledger ?? null,
      });
    } catch (err) {
      const statusCode =
        Number.isInteger(err?.statusCode) && err.statusCode >= 400
          ? err.statusCode
          : 500;
      const code = err?.code ?? "PROOF_MANIFEST_FAILED";
      const message = err instanceof Error ? err.message : String(err);
      return res.status(statusCode).json({
        ok: false,
        error: message,
        code,
      });
    }
  });

  // Mount feature routers
  app.use("/api/relayer", relayerRouter);
  app.use("/api/faucet", faucetRouter);
  app.use("/api/x402", x402Router);
  app.use("/api", createAccountRouter());

  // Unknown /api/* routes always return JSON 404
  app.use("/api", (req, res) => {
    res.status(404).json({
      ok: false,
      error: `Route not found: ${req.method} ${req.originalUrl.split("?")[0]}`,
      code: "NOT_FOUND",
    });
  });

  // Serve built frontend static bundle + SPA fallback when web/dist/index.html exists
  if (hasBuiltFrontend) {
    app.use(express.static(WEB_DIST_DIR, { index: "index.html" }));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api")) {
        return next();
      }
      return res.sendFile(WEB_INDEX_HTML);
    });
  }

  // 404 JSON fallback
  app.use((req, res) => {
    res.status(404).json({
      ok: false,
      error: `Route not found: ${req.method} ${req.path}`,
      code: "NOT_FOUND",
    });
  });

  // Global error handler (sanitized; never leaks secrets or internal stack traces)
  app.use((err, _req, res, _next) => {
    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
      return res.status(400).json({
        ok: false,
        error: "Invalid JSON request body",
        code: "INVALID_JSON",
      });
    }
    if (err?.type === "entity.too.large") {
      return res.status(413).json({
        ok: false,
        error: "Request body exceeds 1MB limit",
        code: "PAYLOAD_TOO_LARGE",
      });
    }

    const statusCode =
      Number.isInteger(err?.statusCode) && err.statusCode >= 400
        ? err.statusCode
        : 500;
    const code = err?.code ?? "INTERNAL_SERVER_ERROR";
    const safeMessage =
      statusCode < 500
        ? err?.message ?? "Request failed"
        : "Internal server error";

    return res.status(statusCode).json({
      ok: false,
      error: safeMessage,
      code,
    });
  });

  return app;
}

const DEFAULT_LISTEN_HOST =
  process.env.HOST?.trim() || (process.env.PORT ? "0.0.0.0" : "127.0.0.1");

/**
 * Starts the Meridian Express server on `port` (supports `0` for ephemeral port).
 * Eagerly initializes the live x402 server (non-fatal; paid routes fail closed 503 if unavailable).
 */
export async function startServer(
  port = config.port,
  { host = DEFAULT_LISTEN_HOST, enableLogging = true, eagerX402Init = true } = {}
) {
  const app = createApp({ enableLogging });

  let x402Ready = false;
  if (eagerX402Init) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await initX402Server();
        x402Ready = true;
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt === 1 && /fetch failed|ECONNRESET|ETIMEDOUT|timeout/i.test(msg)) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        console.error(
          `[Meridian] x402 startup init failed (paid routes remain fail-closed 503): ${msg}`
        );
      }
    }
  }

  const server = await new Promise((resolve, reject) => {
    const srv = app.listen(port, host, () => resolve(srv));
    srv.once("error", reject);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  const close = () =>
    new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return { app, server, port: actualPort, host, url, x402Ready, close };
}

// Direct CLI execution guard (`node server/index.mjs` / `npm run server:dev`)
const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  startServer(config.port)
    .then(({ url, x402Ready, close }) => {
      console.log("===============================================================");
      console.log(`  Meridian Phase 3 Backend listening at ${url}`);
      console.log(`  Network: Stellar ${config.network} (${config.sorobanRpcUrl})`);
      console.log(`  x402 Paid API Ready: ${x402Ready}`);
      console.log("  Routes:");
      for (const ep of ENDPOINT_DIRECTORY) {
        console.log(`    ${ep}`);
      }
      console.log("===============================================================");

      const shutdown = async (signal) => {
        console.log(`[Meridian] Received ${signal}, shutting down cleanly...`);
        try {
          await close();
        } finally {
          process.exit(0);
        }
      };

      process.once("SIGINT", () => shutdown("SIGINT"));
      process.once("SIGTERM", () => shutdown("SIGTERM"));
    })
    .catch((err) => {
      console.error("[Meridian] Fatal server startup error:", err);
      process.exit(1);
    });
}

export default createApp;
