import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";

import { config } from "../server/config.mjs";
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  createApp,
  extractInlineScriptHashes,
  isFreshQueryParam,
  parseTrustProxySetting,
  resolveIndexHtmlPath,
  startServer,
} from "../server/index.mjs";
import {
  PROOF_CACHE_TTL_MS,
  SEP58_ARCHIVE_INFO,
  computeInvoiceScanStartLedger,
  createProofCache,
  evaluateWasmVerification,
} from "../server/indexer.mjs";
import {
  DEFAULT_OZ_CHANNELS_TIMEOUT_MS,
  OZ_CHANNELS_TIMEOUT_MS,
  RelayerErrorCodes,
  RelayerHttpError,
  executeWithOzChannelsFallback,
  getOzChannelsTimeoutMs,
  submitViaOzChannels,
  validateHostFunctionAndAuth,
} from "../server/relayer.mjs";
import {
  createFundAccountBudgetMiddleware,
  resolveClientIp,
} from "../server/routes/relayer.mjs";
import * as x402RoutesModule from "../server/routes/x402.mjs";
import { buildMeridianPaywallHtml } from "../server/x402-server.mjs";
import { classifyWasmComparison } from "../scripts/verify-wasm.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

let testServer;

before(async () => {
  testServer = await startServer(0, {
    host: "127.0.0.1",
    enableLogging: false,
    eagerX402Init: false,
  });
});

after(async () => {
  if (testServer) {
    await testServer.close();
  }
});

// ============================================================================
// 1. Security Headers & Strict CSP
// ============================================================================

describe("Security headers & strict CSP (Audit #4)", () => {
  it("extracts exact SHA-256 hashes for inline scripts, normalizes CRLF, and skips external/non-JS scripts", () => {
    const inlineBody = "\n  window.__test = 1;\n";
    const expectedDigest = crypto
      .createHash("sha256")
      .update(inlineBody, "utf8")
      .digest("base64");

    const htmlLf = [
      "<!doctype html><html><head>",
      `<script>${inlineBody}</script>`,
      `<script src="/assets/app.js"></script>`,
      `<script type="application/json">{"ignored":true}</script>`,
      `<script>${inlineBody}</script>`,
      "</head><body></body></html>",
    ].join("\n");

    const htmlCrlf = htmlLf.replace(/\n/g, "\r\n");

    const hashesLf = extractInlineScriptHashes(htmlLf);
    const hashesCrlf = extractInlineScriptHashes(htmlCrlf);

    assert.deepEqual(hashesLf, [`'sha256-${expectedDigest}'`]);
    assert.deepEqual(hashesCrlf, hashesLf);
  });

  it("extracts inline script hash from Meridian's web index.html and forbids unsafe-inline in script-src", () => {
    const indexPath = resolveIndexHtmlPath();
    assert.ok(indexPath && fs.existsSync(indexPath), "Expected web/dist/index.html or web/index.html to exist");

    const html = fs.readFileSync(indexPath, "utf8");
    const hashes = extractInlineScriptHashes(html);
    assert.ok(hashes.length >= 1, "Expected at least one inline theme bootstrap <script> hash");
    for (const h of hashes) {
      assert.match(h, /^'sha256-[A-Za-z0-9+/=]+'$/);
    }

    const csp = buildContentSecurityPolicy({ scriptHashes: hashes });
    const directives = Object.fromEntries(
      csp.split(";").map((entry) => {
        const parts = entry.trim().split(/\s+/);
        return [parts[0], parts.slice(1).join(" ")];
      })
    );

    assert.equal(directives["default-src"], "'self'");
    assert.ok(directives["script-src"].includes("'self'"));
    assert.ok(directives["script-src"].includes(hashes[0]));
    assert.ok(!directives["script-src"].includes("'unsafe-inline'"));
    assert.ok(!directives["script-src"].includes("'unsafe-eval'"));
    assert.equal(
      directives["style-src"],
      "'self' 'unsafe-inline' https://fonts.googleapis.com"
    );
    assert.equal(directives["font-src"], "'self' https://fonts.gstatic.com data:");
    assert.equal(directives["img-src"], "'self' data: blob:");
    assert.ok(directives["connect-src"].includes("'self'"));
    assert.ok(directives["connect-src"].includes("https://soroban-testnet.stellar.org"));
    assert.ok(directives["connect-src"].includes("https://horizon-testnet.stellar.org"));
    assert.equal(directives["frame-ancestors"], "'none'");
    assert.equal(directives["base-uri"], "'self'");
    assert.equal(directives["form-action"], "'self'");
    assert.equal(directives["object-src"], "'none'");
  });

  it("sets required security headers without blocking WebAuthn Passkeys in Permissions-Policy", () => {
    const headers = buildSecurityHeaders({
      indexHtmlPath: path.join(REPO_ROOT, "web", "index.html"),
    });

    assert.equal(headers["X-Content-Type-Options"], "nosniff");
    assert.equal(headers["X-Frame-Options"], "DENY");
    assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
    assert.equal(
      headers["Permissions-Policy"],
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
    );
    assert.ok(!headers["Permissions-Policy"].includes("publickey-credentials-get"));
    assert.ok(!headers["Permissions-Policy"].includes("publickey-credentials-create"));
    assert.ok(headers["Content-Security-Policy"].includes("script-src 'self' 'sha256-"));
  });

  it("attaches security headers on live HTTP responses for both root and /api routes", async () => {
    for (const pathname of ["/", "/api/nonexistent-route"]) {
      const res = await fetch(`${testServer.url}${pathname}`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(
        res.headers.get("referrer-policy"),
        "strict-origin-when-cross-origin"
      );
      const permissions = res.headers.get("permissions-policy") ?? "";
      assert.ok(permissions.includes("camera=()"));
      assert.ok(!permissions.includes("publickey-credentials-get"));
      assert.ok(!permissions.includes("publickey-credentials-create"));

      const csp = res.headers.get("content-security-policy") ?? "";
      const scriptSrc = csp
        .split(";")
        .map((d) => d.trim())
        .find((d) => d.startsWith("script-src "));
      assert.ok(scriptSrc, `Missing script-src directive on ${pathname}`);
      assert.ok(!scriptSrc.includes("'unsafe-inline'"));
      assert.ok(scriptSrc.includes("'sha256-"));
    }
  });
});

// ============================================================================
// 2. WASM Verification Logic (`evaluateWasmVerification`)
// ============================================================================

describe("evaluateWasmVerification in server/indexer.mjs", () => {
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);

  it("reports wasmVerifiedOnChain: false and matched_manifest when local .wasm is missing", () => {
    const result = evaluateWasmVerification({
      onChainWasmSha256: hashA,
      localWasmSha256: null,
      publishedWasmSha256: hashA,
    });

    assert.equal(result.localBuildPresent, false);
    assert.equal(result.manifestMatched, true);
    assert.equal(result.wasmVerifiedOnChain, false);
    assert.equal(result.verificationStatus, "matched_manifest");
  });

  it("reports wasmVerifiedOnChain: true and matched_local when local .wasm matches on-chain", () => {
    const result = evaluateWasmVerification({
      onChainWasmSha256: hashA,
      localWasmSha256: hashA,
      publishedWasmSha256: hashA,
    });

    assert.equal(result.localBuildPresent, true);
    assert.equal(result.manifestMatched, true);
    assert.equal(result.wasmVerifiedOnChain, true);
    assert.equal(result.verificationStatus, "matched_local");
  });

  it("reports wasmVerifiedOnChain: false and mismatch when local or manifest hash differs", () => {
    const localMismatch = evaluateWasmVerification({
      onChainWasmSha256: hashA,
      localWasmSha256: hashB,
      publishedWasmSha256: hashA,
    });
    assert.equal(localMismatch.localBuildPresent, true);
    assert.equal(localMismatch.wasmVerifiedOnChain, false);
    assert.equal(localMismatch.verificationStatus, "mismatch");

    const manifestMismatch = evaluateWasmVerification({
      onChainWasmSha256: hashA,
      localWasmSha256: null,
      publishedWasmSha256: hashB,
    });
    assert.equal(manifestMismatch.localBuildPresent, false);
    assert.equal(manifestMismatch.manifestMatched, false);
    assert.equal(manifestMismatch.wasmVerifiedOnChain, false);
    assert.equal(manifestMismatch.verificationStatus, "mismatch");
  });

  it("reports missing_on_chain when no on-chain WASM hash is available", () => {
    const result = evaluateWasmVerification({
      onChainWasmSha256: null,
      localWasmSha256: hashA,
      publishedWasmSha256: hashA,
    });
    assert.equal(result.wasmVerifiedOnChain, false);
    assert.equal(result.verificationStatus, "missing_on_chain");
  });
});

// ============================================================================
// 3. Proof Cache TTL & `?fresh=1` Bypass + SEP-58 Metadata
// ============================================================================

describe("Proof cache TTL & SEP-58 metadata (Audit #6 & #19)", () => {
  it("uses a 15-second TTL, serves warm hits, bypasses on fresh=1, and expires after TTL", async () => {
    assert.equal(PROOF_CACHE_TTL_MS, 15_000);
    assert.equal(isFreshQueryParam({ fresh: "1" }), true);
    assert.equal(isFreshQueryParam({ fresh: "true" }), true);
    assert.equal(isFreshQueryParam({ fresh: "0" }), false);
    assert.equal(isFreshQueryParam({}), false);

    let clockMs = 1_000_000;
    let loadCount = 0;

    const cache = createProofCache({
      ttlMs: PROOF_CACHE_TTL_MS,
      now: () => clockMs,
      loader: async () => {
        loadCount += 1;
        return { ledger: 1000 + loadCount, data: { seq: loadCount } };
      },
    });

    // Cold miss
    const first = await cache.get({ fresh: false });
    assert.equal(first.cacheStatus, "MISS");
    assert.equal(first.value.ledger, 1001);
    assert.equal(loadCount, 1);

    // Warm hit within 15s TTL
    clockMs += 5_000;
    const second = await cache.get({ fresh: false });
    assert.equal(second.cacheStatus, "HIT");
    assert.equal(second.value.ledger, 1001);
    assert.equal(loadCount, 1);

    // Explicit ?fresh=1 bypass within TTL refreshes cache
    clockMs += 1_000;
    const bypassed = await cache.get({ fresh: true });
    assert.equal(bypassed.cacheStatus, "BYPASS");
    assert.equal(bypassed.value.ledger, 1002);
    assert.equal(loadCount, 2);

    // Subsequent normal read hits newly refreshed cache
    clockMs += 1_000;
    const third = await cache.get({ fresh: false });
    assert.equal(third.cacheStatus, "HIT");
    assert.equal(third.value.ledger, 1002);
    assert.equal(loadCount, 2);

    // Expired after 15s triggers live reload
    clockMs += 15_000;
    const fourth = await cache.get({ fresh: false });
    assert.equal(fourth.cacheStatus, "MISS");
    assert.equal(fourth.value.ledger, 1003);
    assert.equal(loadCount, 3);
  });

  it("publishes accurate release SEP-58 metadata without stale Pre-Phase 4 label", () => {
    assert.equal(typeof SEP58_ARCHIVE_INFO.snapshotLabel, "string");
    assert.ok(!/Pre-Phase 4/i.test(SEP58_ARCHIVE_INFO.snapshotLabel));
    assert.match(SEP58_ARCHIVE_INFO.sourceSha256, /^[0-9a-f]{64}$/i);
    assert.ok(Number.isInteger(SEP58_ARCHIVE_INFO.filesArchived) && SEP58_ARCHIVE_INFO.filesArchived > 0);
    assert.equal(
      SEP58_ARCHIVE_INFO.reproducibleCommand,
      "stellar contract build archive --dry-run"
    );
  });
});

// ============================================================================
// 4. Relayer OZ Channels Timeout & Fallback (Audit #3)
// ============================================================================

describe("Relayer bounded timeout & OZ Channels fallback (Audit #3)", () => {
  it("bounds default OZ_CHANNELS_TIMEOUT_MS to <= 20_000ms and honors valid env overrides", () => {
    assert.equal(DEFAULT_OZ_CHANNELS_TIMEOUT_MS, 15_000);
    assert.ok(DEFAULT_OZ_CHANNELS_TIMEOUT_MS <= 20_000);
    assert.equal(getOzChannelsTimeoutMs(undefined), 15_000);
    assert.equal(getOzChannelsTimeoutMs(""), 15_000);
    assert.equal(getOzChannelsTimeoutMs("not-a-number"), 15_000);
    assert.equal(getOzChannelsTimeoutMs("-100"), 15_000);
    assert.equal(getOzChannelsTimeoutMs("12000"), 12_000);
    if (!process.env.OZ_CHANNELS_TIMEOUT_MS) {
      assert.ok(OZ_CHANNELS_TIMEOUT_MS <= 20_000);
    }
  });

  it("aborts hanging OZ Channels calls cleanly and falls back to server-sponsor", async () => {
    const hangingFetch = (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        });
      });

    const ozRes = await submitViaOzChannels(
      { func: "AAAA", auth: [] },
      {
        fetchImpl: hangingFetch,
        timeoutMs: 25,
        ozApiKey: "test-oz-api-key-placeholder",
        ozChannelsUrl: "https://channels.openzeppelin.com/testnet",
      }
    );

    assert.equal(ozRes.ok, false);
    assert.equal(ozRes.status, 504);
    assert.equal(ozRes.timedOut, true);
    assert.equal(ozRes.fallback, true);
    assert.equal(ozRes.code, RelayerErrorCodes.POOL_CAPACITY);

    let fallbackCalls = 0;
    const finalRes = await executeWithOzChannelsFallback({
      tryOzChannels: true,
      submitOz: async () => ozRes,
      submitFallback: async () => {
        fallbackCalls += 1;
        return {
          success: true,
          hash: "f".repeat(64),
          sponsorMode: "server-sponsor",
        };
      },
    });

    assert.equal(fallbackCalls, 1);
    assert.equal(finalRes.success, true);
    assert.equal(finalRes.sponsorMode, "server-sponsor");
  });

  it("handles upstream HTTP 502 (even non-JSON HTML) from OZ Channels and falls back cleanly", async () => {
    const badGatewayFetch = async () => ({
      ok: false,
      status: 502,
      async json() {
        throw new SyntaxError("Unexpected token < in JSON at position 0");
      },
    });

    const ozRes = await submitViaOzChannels(
      { func: "AAAA", auth: [] },
      {
        fetchImpl: badGatewayFetch,
        timeoutMs: 500,
        ozApiKey: "test-oz-api-key-placeholder",
        ozChannelsUrl: "https://channels.openzeppelin.com/testnet",
      }
    );

    assert.equal(ozRes.ok, false);
    assert.equal(ozRes.status, 502);
    assert.equal(ozRes.transient, true);
    assert.equal(ozRes.fallback, true);
    assert.equal(ozRes.code, RelayerErrorCodes.POOL_CAPACITY);

    let fallbackCalls = 0;
    const finalRes = await executeWithOzChannelsFallback({
      tryOzChannels: true,
      submitOz: async () => ozRes,
      submitFallback: async () => {
        fallbackCalls += 1;
        return {
          success: true,
          hash: "e".repeat(64),
          sponsorMode: "server-sponsor",
        };
      },
    });

    assert.equal(fallbackCalls, 1);
    assert.equal(finalRes.sponsorMode, "server-sponsor");
  });

  it("does not double-submit when OZ Channels transaction fails on-chain", async () => {
    let fallbackCalls = 0;
    await assert.rejects(
      () =>
        executeWithOzChannelsFallback({
          tryOzChannels: true,
          submitOz: async () => ({
            ok: true,
            hash: "d".repeat(64),
            transactionId: "tx-1",
            status: "SUCCESS",
          }),
          confirmTx: async () => ({
            status: "FAILED",
            ledger: 4242,
            resultXdr: "AAAA",
          }),
          submitFallback: async () => {
            fallbackCalls += 1;
            return { success: true };
          },
        }),
      (err) =>
        err instanceof RelayerHttpError &&
        err.status === 400 &&
        err.code === RelayerErrorCodes.ONCHAIN_FAILED
    );
    assert.equal(fallbackCalls, 0);
  });
});

// ============================================================================
// 5. x402 Zero-Secret Enforcement (Audit #21)
// ============================================================================

describe("POST /api/x402/agent/pay zero-secret enforcement (Audit #21)", () => {
  it("removes legacy server-side secret signing export from server/routes/x402.mjs", () => {
    assert.equal("payX402FromSmartAccount" in x402RoutesModule, false);
  });

  it("rejects agentSecretKey on POST /api/x402/agent/pay with HTTP 400 secret_not_allowed", async () => {
    const res = await fetch(`${testServer.url}/api/x402/agent/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "fx-brief",
        agentSecretKey: "redacted-test-secret-input",
      }),
    });

    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error, "secret_not_allowed");
  });

  it("rejects agentSecret on POST /api/x402/agent/pay with HTTP 400 secret_not_allowed", async () => {
    const res = await fetch(`${testServer.url}/api/x402/agent/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "fx-brief",
        agentSecret: "redacted-test-secret-input",
      }),
    });

    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error, "secret_not_allowed");
  });

  it("rejects agentSecretKey on POST /api/x402/agent/prepare with HTTP 400 secret_not_allowed", async () => {
    const res = await fetch(`${testServer.url}/api/x402/agent/prepare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "fx-brief",
        agentSecretKey: "redacted-test-secret-input",
      }),
    });

    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error, "secret_not_allowed");
  });
});

// ============================================================================
// 6. Opt-In MERIDIAN_TRUST_PROXY IP Extraction & Relayer Allowlist Enforcement
// ============================================================================

describe("MERIDIAN_TRUST_PROXY IP extraction & relayer allowlist", () => {
  it("parses MERIDIAN_TRUST_PROXY strictly opt-in", () => {
    assert.equal(parseTrustProxySetting(undefined), false);
    assert.equal(parseTrustProxySetting(""), false);
    assert.equal(parseTrustProxySetting("0"), false);
    assert.equal(parseTrustProxySetting("false"), false);
    assert.equal(parseTrustProxySetting("FALSE"), false);
    assert.equal(parseTrustProxySetting("true"), true);
    assert.equal(parseTrustProxySetting("1"), 1);
    assert.equal(parseTrustProxySetting("2"), 2);
    assert.equal(parseTrustProxySetting("loopback"), "loopback");
  });

  it("ignores spoofed req.ip unless Express trust proxy is enabled", () => {
    const untrustedReq = {
      ip: "203.0.113.99",
      socket: { remoteAddress: "127.0.0.1" },
      app: { get: () => false },
    };
    assert.equal(resolveClientIp(untrustedReq), "127.0.0.1");

    const trustedReq = {
      ip: "203.0.113.99",
      socket: { remoteAddress: "10.0.0.5" },
      app: { get: (key) => (key === "trust proxy" ? 1 : undefined) },
    };
    assert.equal(resolveClientIp(trustedReq), "203.0.113.99");

    const defaultApp = createApp({ enableLogging: false, trustProxy: false });
    assert.equal(Boolean(defaultApp.get("trust proxy")), false);

    const optInApp = createApp({ enableLogging: false, trustProxy: 1 });
    assert.equal(optInApp.get("trust proxy"), 1);
  });

  it("enforces relayer allowlist: blocks WASM uploads, source-account auth, and non-canonical WASM creates", async () => {
    // 1. Block UploadContractWasm
    const uploadFn = xdr.HostFunction.hostFunctionTypeUploadContractWasm(
      Buffer.from([0x00, 0x61, 0x73, 0x6d])
    );
    await assert.rejects(
      () => validateHostFunctionAndAuth(uploadFn, []),
      (err) =>
        err instanceof RelayerHttpError &&
        err.status === 403 &&
        err.code === RelayerErrorCodes.UNAUTHORIZED
    );

    // 2. Allow static-allowlisted MeridianAgentPolicy.revoke call
    const allowedInvoke = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(config.agentPolicyId).toScAddress(),
        functionName: "revoke",
        args: [xdr.ScVal.scvU32(1)],
      })
    );
    const validResult = await validateHostFunctionAndAuth(allowedInvoke, [], {
      allowSourceAccountAuth: false,
    });
    assert.deepEqual(validResult.invokedContracts, [config.agentPolicyId]);
    assert.equal(validResult.requiresDeFiCpuLeeway, false);

    // 3. Block sorobanCredentialsSourceAccount in { func, auth } mode
    const sourceAuthEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: Address.fromString(
                config.agentPolicyId
              ).toScAddress(),
              functionName: "revoke",
              args: [xdr.ScVal.scvU32(1)],
            })
          ),
        subInvocations: [],
      }),
    });
    await assert.rejects(
      () =>
        validateHostFunctionAndAuth(allowedInvoke, [sourceAuthEntry], {
          allowSourceAccountAuth: false,
        }),
      (err) =>
        err instanceof RelayerHttpError &&
        err.status === 403 &&
        err.code === RelayerErrorCodes.UNAUTHORIZED
    );

    // 4. Block CreateContractV2 with non-canonical WASM hash
    const randomOwner = Keypair.random().publicKey();
    const rogueCreate = xdr.HostFunction.hostFunctionTypeCreateContractV2(
      new xdr.CreateContractArgsV2({
        contractIdPreimage:
          xdr.ContractIdPreimage.contractIdPreimageFromAddress(
            new xdr.ContractIdPreimageFromAddress({
              address: Address.fromString(randomOwner).toScAddress(),
              salt: Buffer.alloc(32, 7),
            })
          ),
        executable: xdr.ContractExecutable.contractExecutableWasm(
          Buffer.alloc(32, 0xaa)
        ),
        constructorArgs: [],
      })
    );
    await assert.rejects(
      () => validateHostFunctionAndAuth(rogueCreate, []),
      (err) =>
        err instanceof RelayerHttpError &&
        err.status === 403 &&
        err.code === RelayerErrorCodes.UNAUTHORIZED
    );

    // 5. Verify live POST /api/relayer returns HTTP 403 UNAUTHORIZED for UploadContractWasm XDR
    const httpRes = await fetch(`${testServer.url}/api/relayer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        func: uploadFn.toXdr("base64"),
        auth: [],
      }),
    });
    assert.equal(httpRes.status, 403);
    const httpJson = await httpRes.json();
    assert.equal(httpJson.success, false);
    assert.equal(httpJson.code, RelayerErrorCodes.UNAUTHORIZED);
  });
});

// ============================================================================
// 7. Invoice Scan Window Non-Collapse (2026-12-27 Audit #5)
// ============================================================================

describe("computeInvoiceScanStartLedger (2026-12-27 Audit #5)", () => {
  it("never collapses the scan window to 0-1 ledgers when a brand-new open invoice is created", () => {
    const start = computeInvoiceScanStartLedger({
      latestLedger: 6_463_946,
      retentionFloor: 6_400_000,
      earliestOpenInvoiceCreatedLedger: 6_463_946,
      allCreatedLedgers: [6_455_055, 6_463_946],
    });
    assert.equal(start, 6_453_946);
  });

  it("expands earlier than the 10,000-ledger default when an older open invoice exists within retention", () => {
    const start = computeInvoiceScanStartLedger({
      latestLedger: 6_463_946,
      retentionFloor: 6_400_000,
      earliestOpenInvoiceCreatedLedger: 6_430_000,
      allCreatedLedgers: [6_430_000, 6_463_946],
    });
    assert.equal(start, 6_430_000);
  });

  it("clamps to retentionFloor when an invoice predates RPC retention", () => {
    const start = computeInvoiceScanStartLedger({
      latestLedger: 6_463_946,
      retentionFloor: 6_450_000,
      earliestOpenInvoiceCreatedLedger: 6_410_000,
      allCreatedLedgers: [6_410_000],
    });
    assert.equal(start, 6_450_000);
  });
});

// ============================================================================
// 8. Custom x402 402 Browser Paywall HTML (No Developer Stub Leak)
// ============================================================================

describe("buildMeridianPaywallHtml (x402 402 browser instructions)", () => {
  it("renders user-facing Meridian instructions with no @x402/paywall developer note or inline script", () => {
    const html = buildMeridianPaywallHtml(
      {
        resource: {
          url: "/api/x402/paid/fx-brief",
          description: "Live 3-oracle Stellar Testnet FX brief",
        },
        accepts: [
          {
            network: "stellar:testnet",
            amount: "100000",
            payTo: "GCTESTMERCHANT12345",
          },
        ],
      },
      { appName: "Meridian", testnet: true }
    );

    assert.match(html, /Payment Required \(0\.01 USDC\)/);
    assert.match(html, /href="\/agents"/);
    assert.match(html, /PAYMENT-SIGNATURE/);
    assert.doesNotMatch(html, /@x402\/paywall/i);
    assert.doesNotMatch(html, /npm install/i);
    assert.doesNotMatch(html, /<script/i);
  });

  it("escapes untrusted characters in resource description and URL", () => {
    const html = buildMeridianPaywallHtml({
      resource: {
        url: '/api/x402/paid/fx-brief?q="><script>alert(1)</script>',
        description: "Test <img src=x onerror=alert(1)>",
      },
      accepts: [{ amount: "200000", network: "stellar:testnet" }],
    });

    assert.doesNotMatch(html, /<script>/i);
    assert.doesNotMatch(html, /<img /i);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });
});

// ============================================================================
// 9. Reproducible Build Verification Classifier (Never Masks Hash Mismatch)
// ============================================================================

describe("classifyWasmComparison (strict on-chain WASM hash honesty)", () => {
  const ON_CHAIN = "fef50e79f4fe4fd15b18f3bf605d4a8ad2191ebb04012574828dfdca3343d89d";
  const LINUX_PIN = "7a29c5d139bc48ec40de4d9209ed1c8f1ee94866832b278e6937d51566d36442";

  it("returns MATCH only when local SHA-256 equals live on-chain SHA-256", () => {
    const res = classifyWasmComparison({
      localSha256: ON_CHAIN,
      localBytes: 21380,
      onChainSha256: ON_CHAIN,
      expectedBytes: 21380,
      linuxCiObservedSha256: LINUX_PIN,
      platform: "win32",
    });
    assert.equal(res.status, "MATCH");
    assert.equal(res.exactOnChainMatch, true);
  });

  it("never reports MATCH for Linux cross-OS hash drift (flags CROSS_OS_MISMATCH honestly)", () => {
    const res = classifyWasmComparison({
      localSha256: LINUX_PIN,
      localBytes: 21380,
      onChainSha256: ON_CHAIN,
      expectedBytes: 21380,
      linuxCiObservedSha256: LINUX_PIN,
      platform: "linux",
    });
    assert.equal(res.status, "CROSS_OS_MISMATCH");
    assert.equal(res.exactOnChainMatch, false);
  });

  it("flags MISMATCH for any unexpected local hash drift and MISSING_LOCAL_WASM when absent", () => {
    const drift = classifyWasmComparison({
      localSha256: "0".repeat(64),
      localBytes: 21380,
      onChainSha256: ON_CHAIN,
      expectedBytes: 21380,
      linuxCiObservedSha256: LINUX_PIN,
      platform: "win32",
    });
    assert.equal(drift.status, "MISMATCH");
    assert.equal(drift.exactOnChainMatch, false);

    const missing = classifyWasmComparison({
      localSha256: null,
      localBytes: null,
      onChainSha256: ON_CHAIN,
      expectedBytes: 21380,
      linuxCiObservedSha256: LINUX_PIN,
      platform: "win32",
    });
    assert.equal(missing.status, "MISSING_LOCAL_WASM");
    assert.equal(missing.exactOnChainMatch, false);
  });
});

// ============================================================================
// 10. Per-Account Cumulative Faucet Cap (`createFundAccountBudgetMiddleware`)
// ============================================================================

describe("createFundAccountBudgetMiddleware (per-account rolling USDC cap)", () => {
  function runMiddleware(mw, body, downstreamStatus = 200) {
    let nextCalled = false;
    let statusCode = downstreamStatus;
    let jsonPayload = null;
    const headers = new Map();
    const listeners = new Map();
    const req = { body };
    const res = {
      writableEnded: false,
      get statusCode() {
        return statusCode;
      },
      setHeader(k, v) {
        headers.set(k.toLowerCase(), v);
      },
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        jsonPayload = payload;
        this.writableEnded = true;
        return this;
      },
      on(event, fn) {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      finishWith(code) {
        statusCode = code;
        this.writableEnded = true;
        for (const fn of listeners.get("finish") ?? []) fn();
      },
    };

    mw(req, res, () => {
      nextCalled = true;
      res.finishWith(downstreamStatus);
    });

    return { nextCalled, statusCode, jsonPayload, headers };
  }

  it("allows up to 30 USDC per account per window and refuses the 3rd +15 USDC with HTTP 429", () => {
    let now = 1_000_000;
    const mw = createFundAccountBudgetMiddleware({
      maxUsdcPerWindow: 30,
      windowMs: 60_000,
      nowFn: () => now,
    });
    const accountA = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const accountB = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

    const r1 = runMiddleware(mw, { smartAccountId: accountA, usdcAmount: "15" }, 200);
    assert.equal(r1.nextCalled, true);
    assert.equal(r1.headers.get("x-faucet-account-remaining-usdc"), "15.00");

    now += 15_000;
    const r2 = runMiddleware(mw, { smartAccountId: accountA, usdcAmount: "15" }, 200);
    assert.equal(r2.nextCalled, true);
    assert.equal(r2.headers.get("x-faucet-account-remaining-usdc"), "0.00");

    // 3rd +15 USDC within the window must be blocked with HTTP 429
    now += 15_000;
    const r3 = runMiddleware(mw, { smartAccountId: accountA, usdcAmount: "15" }, 200);
    assert.equal(r3.nextCalled, false);
    assert.equal(r3.statusCode, 429);
    assert.equal(r3.jsonPayload?.code, "FAUCET_ACCOUNT_CAP_EXCEEDED");
    assert.equal(r3.headers.get("x-faucet-account-remaining-usdc"), "0.00");
    assert.ok(Number(r3.headers.get("retry-after")) >= 1);

    // Separate account is unaffected
    const rB = runMiddleware(mw, { smartAccountId: accountB, usdcAmount: "15" }, 200);
    assert.equal(rB.nextCalled, true);

    // After window expires past the first grant, accountA gets capacity back
    now += 31_000;
    const r4 = runMiddleware(mw, { smartAccountId: accountA, usdcAmount: "15" }, 200);
    assert.equal(r4.nextCalled, true);
  });

  it("rolls back reservation on downstream failure and passes malformed amounts through for 400 validation", () => {
    const mw = createFundAccountBudgetMiddleware({
      maxUsdcPerWindow: 30,
      windowMs: 60_000,
    });
    const account = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";

    const failed = runMiddleware(mw, { smartAccountId: account, usdcAmount: "30" }, 503);
    assert.equal(failed.nextCalled, true);

    // Since the 503 failed, the full 30 USDC budget must still be available
    const retry = runMiddleware(mw, { smartAccountId: account, usdcAmount: "30" }, 200);
    assert.equal(retry.nextCalled, true);
    assert.equal(retry.headers.get("x-faucet-account-remaining-usdc"), "0.00");

    // Malformed amount passes through to handleFundAccount for HTTP 400 validation
    const malformed = runMiddleware(mw, { smartAccountId: account, usdcAmount: "-5" }, 400);
    assert.equal(malformed.nextCalled, true);
  });
});
