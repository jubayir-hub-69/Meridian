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

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { config } from "./config.mjs";
import { createAccountRouter } from "./routes/account.mjs";
import { relayerRouter, faucetRouter } from "./routes/relayer.mjs";
import x402Router, { initX402Server } from "./routes/x402.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIST_DIR = path.resolve(__dirname, "..", "web", "dist");
const WEB_INDEX_HTML = path.join(WEB_DIST_DIR, "index.html");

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
export function createApp({ enableLogging = true } = {}) {
  const app = express();
  app.disable("x-powered-by");

  const rawTrustProxy = String(process.env.MERIDIAN_TRUST_PROXY ?? "").trim();
  if (
    rawTrustProxy &&
    rawTrustProxy !== "0" &&
    rawTrustProxy.toLowerCase() !== "false"
  ) {
    if (rawTrustProxy.toLowerCase() === "true") {
      app.set("trust proxy", true);
    } else if (/^\d+$/.test(rawTrustProxy)) {
      app.set("trust proxy", Number.parseInt(rawTrustProxy, 10));
    } else {
      app.set("trust proxy", rawTrustProxy);
    }
  }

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
