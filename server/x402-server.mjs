/**
 * Meridian Phase 3 — Live x402 Paid API Server (Stellar Testnet ONLY)
 *
 * STRICT ZERO-MOCK IMPLEMENTATION:
 * - Real `@x402/express` + `@x402/core/server` + `@x402/stellar/exact/server` HTTP 402 protocol.
 * - Real Circle Testnet USDC (`CBIELTK6...`) settlement via LIVE Testnet x402 Facilitator:
 *     Primary:  https://channels.openzeppelin.com/x402/testnet (Bearer OZ_API_KEY)
 *     Fallback: https://testnet.agentsmith.xyz/facilitator     (ONLY when OZ_API_KEY is absent)
 * - Fail-closed HTTP 503 gate if facilitator initialization or merchant `payTo` validation fails.
 *   Protected paid endpoints NEVER return 200 without verified & settled on-chain payment.
 * - Two REAL live-data paid routes mounted under `/api/x402/paid`:
 *     1. GET /api/x402/paid/fx-brief    ($0.01 = 100_000 Circle USDC) -> Live OracleGuard 3-oracle brief
 *     2. GET /api/x402/paid/yield-brief ($0.02 = 200_000 Circle USDC) -> Live XOXNO Testnet lending brief
 */

import crypto from "node:crypto";
import express from "express";
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  MuxedAccount,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import {
  HTTPFacilitatorClient,
  x402HTTPResourceServer,
  x402ResourceServer,
} from "@x402/core/server";
import { paymentMiddlewareFromHTTPServer } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import config from "./config.mjs";

export const STELLAR_TESTNET_CAIP2 = "stellar:testnet";
export const EXPLORER_TX_BASE = "https://stellar.expert/explorer/testnet/tx";
export const EXPLORER_ACCOUNT_BASE = "https://stellar.expert/explorer/testnet/account";
export const EXPLORER_CONTRACT_BASE = "https://stellar.expert/explorer/testnet/contract";

const FRIENDBOT_URL = "https://friendbot.stellar.org";
const DUMMY_SIM_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const PAID_ENDPOINTS_CATALOG = Object.freeze([
  Object.freeze({
    slug: "fx-brief",
    method: "GET",
    relativePath: "/fx-brief",
    path: "/api/x402/paid/fx-brief",
    priceUsd: "$0.01",
    priceUsdc: "0.0100000",
    amountStroops: "100000",
    asset: config.usdcSac,
    assetSymbol: "USDC",
    network: STELLAR_TESTNET_CAIP2,
    maxTimeoutSeconds: 60,
    description:
      "Live 3-oracle Stellar Testnet FX brief (USDC, EURC, XLM) read directly from Meridian OracleGuard (Reflector CEX/FX + RedStone + Chainlink).",
  }),
  Object.freeze({
    slug: "yield-brief",
    method: "GET",
    relativePath: "/yield-brief",
    path: "/api/x402/paid/yield-brief",
    priceUsd: "$0.02",
    priceUsdc: "0.0200000",
    amountStroops: "200000",
    asset: config.usdcSac,
    assetSymbol: "USDC",
    network: STELLAR_TESTNET_CAIP2,
    maxTimeoutSeconds: 60,
    description:
      "Live XOXNO Stellar Testnet lending supply/borrow APYs & spoke liquidity utilization for Circle USDC, Circle EURC, and XLM.",
  }),
]);

const SOURCE_KIND_NAMES = Object.freeze({
  1: "Reflector",
  2: "RedStone",
  3: "Chainlink",
});

const SOURCE_STATUS_NAMES = Object.freeze({
  0: "Ok",
  1: "CallFailed",
  2: "NoPrice",
  3: "NonPositivePrice",
  4: "PriceOverflow",
  5: "InvalidTimestamp",
  6: "FutureTimestamp",
  7: "Stale",
});

const FAILURE_REASON_NAMES = Object.freeze({
  0: "None",
  1: "AssetNotConfigured",
  2: "AllSourcesStale",
  3: "FutureTimestampSkew",
  4: "ZeroOrNegativePrice",
  5: "InsufficientFreshSources",
  6: "PriceOutOfBounds",
  7: "OracleDivergenceExceeded",
  8: "MathOverflow",
});

const rpcServer = new rpc.Server(config.sorobanRpcUrl);
const horizonServer = new Horizon.Server(config.horizonUrl);
const USDC_ASSET = new Asset("USDC", config.usdcIssuer);

let merchantState = null;
let merchantInitPromise = null;

let x402State = {
  ready: false,
  initializing: false,
  error: null,
  facilitatorUrl: null,
  facilitatorMode: null,
  supported: null,
  merchant: null,
  httpServer: null,
  middleware: null,
  initializedAt: null,
};
let x402InitPromise = null;

// ============================================================================
// Merchant Auto-Provisioning (Real Stellar Testnet Account + Circle USDC Trustline)
// ============================================================================

function hasCircleUsdcTrustline(horizonAccount) {
  const balances = horizonAccount?.balances ?? [];
  return balances.some(
    (b) =>
      b.asset_type === "credit_alphanum4" &&
      b.asset_code === "USDC" &&
      b.asset_issuer === config.usdcIssuer
  );
}

async function loadHorizonAccountOrNull(publicKey) {
  try {
    return await horizonServer.loadAccount(publicKey);
  } catch (err) {
    const status = err?.response?.status ?? err?.status;
    if (status === 404) return null;
    throw err;
  }
}

async function fundViaFriendbot(publicKey) {
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Friendbot funding failed for merchant ${publicKey} (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  return data.hash || null;
}

async function addCircleUsdcTrustline(merchantKp) {
  const account = await horizonServer.loadAccount(merchantKp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset: USDC_ASSET }))
    .setTimeout(120)
    .build();
  tx.sign(merchantKp);
  const res = await horizonServer.submitTransaction(tx);
  return res.hash;
}

/**
 * Ensures a valid, funded Stellar Testnet merchant recipient with an official
 * Circle Testnet USDC trustline exists for x402 `payTo`.
 *
 * - If `X402_MERCHANT_ADDRESS` is set in `.env`: validates StrKey and (for G/M
 *   accounts) verifies the account exists on Horizon with Circle USDC trustline.
 * - If unset and `TESTNET_DEPLOYER_SECRET` is set: deterministically derives a
 *   dedicated Testnet merchant keypair (no secret files written, same `payTo`
 *   across restarts!), funds via Friendbot + adds Circle USDC trustline once.
 * - If both are unset: provisions an ephemeral Friendbot-funded Testnet G-account
 *   with a Circle USDC trustline for the server session.
 *
 * NEVER logs or returns any secret key.
 */
export async function ensureX402Merchant() {
  if (merchantState) {
    return merchantState;
  }
  if (merchantInitPromise) {
    return merchantInitPromise;
  }

  merchantInitPromise = (async () => {
    const configured = config.x402MerchantAddress;

    if (configured) {
      if (StrKey.isValidContract(configured)) {
        merchantState = Object.freeze({
          address: configured,
          accountType: "contract",
          source: "env",
          usdcTrustlineVerified: true,
          explorerUrl: `${EXPLORER_CONTRACT_BASE}/${configured}`,
          friendbotTxHash: null,
          trustlineTxHash: null,
        });
        return merchantState;
      }

      let baseGAccount = null;
      if (StrKey.isValidEd25519PublicKey(configured)) {
        baseGAccount = configured;
      } else if (StrKey.isValidMed25519PublicKey(configured)) {
        baseGAccount = MuxedAccount.fromAddress(configured, "0").baseAccount().accountId();
      } else {
        throw new Error(
          `Invalid X402_MERCHANT_ADDRESS "${configured}": must be a valid Stellar G..., M..., or C... address`
        );
      }

      const acct = await loadHorizonAccountOrNull(baseGAccount);
      if (!acct) {
        throw new Error(
          `Configured X402_MERCHANT_ADDRESS ${configured} does not exist on Stellar Testnet Horizon`
        );
      }
      if (!hasCircleUsdcTrustline(acct)) {
        throw new Error(
          `Configured X402_MERCHANT_ADDRESS ${configured} is missing a Circle Testnet USDC trustline (${config.usdcIssuer})`
        );
      }

      merchantState = Object.freeze({
        address: configured,
        accountType: StrKey.isValidMed25519PublicKey(configured) ? "muxed" : "classic",
        source: "env",
        usdcTrustlineVerified: true,
        explorerUrl: `${EXPLORER_ACCOUNT_BASE}/${baseGAccount}`,
        friendbotTxHash: null,
        trustlineTxHash: null,
      });
      return merchantState;
    }

    // Auto-provision a real Friendbot-funded Testnet G-account with Circle USDC trustline.
    let merchantKp;
    let source;
    if (config.deployerSecret) {
      const deployerRaw = Keypair.fromSecret(config.deployerSecret).rawSecretKey();
      const derivedSeed = crypto
        .createHash("sha256")
        .update("meridian:x402:testnet-merchant:v1:")
        .update(deployerRaw)
        .digest();
      merchantKp = Keypair.fromRawEd25519Seed(derivedSeed);
      source = "derived_deterministic";
    } else {
      merchantKp = Keypair.random();
      source = "ephemeral_friendbot";
    }

    const publicKey = merchantKp.publicKey();
    let friendbotTxHash = null;
    let trustlineTxHash = null;

    let acct = await loadHorizonAccountOrNull(publicKey);
    if (!acct) {
      friendbotTxHash = await fundViaFriendbot(publicKey);
      acct = await loadHorizonAccountOrNull(publicKey);
      if (!acct) {
        throw new Error(`Merchant account ${publicKey} not visible on Horizon after Friendbot funding`);
      }
    }

    if (!hasCircleUsdcTrustline(acct)) {
      trustlineTxHash = await addCircleUsdcTrustline(merchantKp);
      acct = await loadHorizonAccountOrNull(publicKey);
      if (!acct || !hasCircleUsdcTrustline(acct)) {
        throw new Error(`Circle Testnet USDC trustline verification failed for merchant ${publicKey}`);
      }
    }

    merchantState = Object.freeze({
      address: publicKey,
      accountType: "classic",
      source,
      usdcTrustlineVerified: true,
      explorerUrl: `${EXPLORER_ACCOUNT_BASE}/${publicKey}`,
      friendbotTxHash,
      trustlineTxHash,
    });

    console.log(
      `[x402] Merchant payTo ready (${source}): ${publicKey}` +
        (friendbotTxHash ? ` [friendbot=${friendbotTxHash}]` : "") +
        (trustlineTxHash ? ` [usdcTrustline=${trustlineTxHash}]` : " [existing USDC trustline]")
    );
    return merchantState;
  })().catch((err) => {
    merchantInitPromise = null;
    throw err;
  });

  return merchantInitPromise;
}

// ============================================================================
// Facilitator Client & x402 Resource Server Initialization
// ============================================================================

export function resolveFacilitatorTarget() {
  if (config.ozApiKey) {
    return {
      url: config.x402FacilitatorUrl.replace(/\/+$/, ""),
      mode: "openzeppelin_channels",
      authenticated: true,
      createAuthHeaders: async () => ({
        verify: { Authorization: `Bearer ${config.ozApiKey}` },
        settle: { Authorization: `Bearer ${config.ozApiKey}` },
        supported: { Authorization: `Bearer ${config.ozApiKey}` },
      }),
    };
  }

  return {
    url: config.x402FallbackFacilitatorUrl.replace(/\/+$/, ""),
    mode: "agentsmith_testnet_fallback",
    authenticated: false,
    createAuthHeaders: undefined,
  };
}

function escapeHtml(raw) {
  return String(raw ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatStroopsUsdc(rawAmount) {
  try {
    const stroops = BigInt(String(rawAmount ?? "0"));
    const whole = stroops / 10_000_000n;
    const frac = (stroops % 10_000_000n)
      .toString()
      .padStart(7, "0")
      .replace(/0+$/, "");
    const paddedFrac = frac.length >= 2 ? frac : frac.padEnd(2, "0");
    return `${whole}.${paddedFrac}`;
  } catch {
    return "0.01";
  }
}

/**
 * Custom user-facing HTML page for browser requests to HTTP 402 x402 endpoints.
 * Replaces @x402/express's default developer stub ("install @x402/paywall...")
 * while keeping strict CSP compatibility (zero inline scripts) and standard
 * x402 v2 PAYMENT-REQUIRED headers intact.
 */
export function buildMeridianPaywallHtml(paymentRequired, paywallConfig = {}) {
  const appName = escapeHtml(paywallConfig?.appName || "Meridian");
  const resource = paymentRequired?.resource ?? {};
  const firstAccept = Array.isArray(paymentRequired?.accepts)
    ? paymentRequired.accepts[0] ?? {}
    : {};
  const amountUsdc = escapeHtml(
    formatStroopsUsdc(firstAccept.amount ?? firstAccept.maxAmountRequired)
  );
  const network = escapeHtml(firstAccept.network || STELLAR_TESTNET_CAIP2);
  const payTo = escapeHtml(firstAccept.payTo || "");
  const resourceUrl = escapeHtml(
    resource.url || paywallConfig?.currentUrl || "/api/x402/paid"
  );
  const description = escapeHtml(
    resource.description ||
      "Paid Stellar Testnet intelligence endpoint protected by HTTP 402 (x402 v2)."
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>402 Payment Required · ${appName}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.55; }
    main { max-width: 600px; margin: 48px auto; padding: 28px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; box-shadow: 0 4px 20px rgba(15, 23, 42, 0.05); }
    .badge { display: inline-block; font-size: 12px; font-weight: 600; color: #0369a1; background: #e0f2fe; padding: 4px 10px; border-radius: 999px; }
    h1 { margin: 12px 0 8px; font-size: 24px; letter-spacing: -0.02em; }
    p { margin: 0 0 14px; color: #475569; font-size: 14px; }
    dl { margin: 18px 0; padding: 14px 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; font-size: 13px; }
    dt { color: #64748b; font-weight: 500; margin-top: 8px; }
    dt:first-child { margin-top: 0; }
    dd { margin: 2px 0 0; color: #0f172a; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 20px; }
    a.btn { display: inline-block; text-decoration: none; font-size: 14px; font-weight: 600; padding: 10px 16px; border-radius: 10px; }
    a.primary { background: #2563eb; color: #ffffff; }
    a.secondary { background: #f1f5f9; color: #0f172a; border: 1px solid #cbd5e1; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f1f5f9; padding: 2px 6px; border-radius: 6px; color: #0f172a; }
  </style>
</head>
<body>
  <main>
    <span class="badge">HTTP 402 · x402 v2 · Stellar Testnet</span>
    <h1>Payment Required (${amountUsdc} USDC)</h1>
    <p>${description}</p>
    <dl>
      <dt>Endpoint</dt>
      <dd>${resourceUrl}</dd>
      <dt>Price &amp; Network</dt>
      <dd>${amountUsdc} Circle USDC on ${network}</dd>${payTo ? `\n      <dt>Recipient (payTo)</dt>\n      <dd>${payTo}</dd>` : ""}
    </dl>
    <p><strong>How to pay interactively:</strong> Open <strong>Meridian Agents</strong> to pay this endpoint from a policy-bounded 0-XLM Smart Account (signed locally in your browser).</p>
    <p><strong>Automated x402 clients:</strong> Retry this request with a valid <code>PAYMENT-SIGNATURE</code> header matching the <code>PAYMENT-REQUIRED</code> response header.</p>
    <div class="actions">
      <a class="btn primary" href="/agents">Pay via Meridian Agents</a>
      <a class="btn secondary" href="/tour">Run Live Tour</a>
      <a class="btn secondary" href="/docs">Read x402 Docs</a>
    </div>
  </main>
</body>
</html>`;
}

function buildX402RoutesConfig(payToAddress) {
  const routes = {};
  for (const item of PAID_ENDPOINTS_CATALOG) {
    routes[`${item.method} ${item.relativePath}`] = {
      accepts: {
        scheme: "exact",
        network: STELLAR_TESTNET_CAIP2,
        payTo: payToAddress,
        price: {
          amount: item.amountStroops,
          asset: config.usdcSac,
          extra: {},
        },
        maxTimeoutSeconds: item.maxTimeoutSeconds,
      },
      description: item.description,
      mimeType: "application/json",
    };
  }
  return routes;
}

/**
 * Initializes the live x402 Resource Server:
 * 1. Provisions/validates the Stellar Testnet merchant (`payTo`) + Circle USDC trustline.
 * 2. Connects to the live x402 facilitator (`channels.openzeppelin.com/x402/testnet` with
 *    Bearer `OZ_API_KEY`, or `testnet.agentsmith.xyz/facilitator` ONLY when `OZ_API_KEY` is absent).
 * 3. Fetches `/supported`, verifies `stellar:testnet` `exact` support, and compiles the
 *    `@x402/express` payment middleware (with `syncFacilitatorOnStart: false` so failures
 *    fail closed with HTTP 503 rather than crashing the process or bypassing payment).
 */
export async function initX402Server({ forceRetry = false } = {}) {
  if (x402State.ready && !forceRetry) {
    return x402State;
  }
  if (x402InitPromise && !forceRetry) {
    return x402InitPromise;
  }

  x402State.initializing = true;

  x402InitPromise = (async () => {
    try {
      const merchant = await ensureX402Merchant();
      const target = resolveFacilitatorTarget();

      const facilitatorClient = new HTTPFacilitatorClient({
        url: target.url,
        createAuthHeaders: target.createAuthHeaders,
      });

      const supported = await facilitatorClient.getSupported();
      const stellarExactKind = (supported?.kinds ?? []).find(
        (k) =>
          k.x402Version === 2 &&
          k.scheme === "exact" &&
          k.network === STELLAR_TESTNET_CAIP2
      );
      if (!stellarExactKind) {
        throw new Error(
          `Facilitator ${target.url} does not advertise x402 v2 exact support for ${STELLAR_TESTNET_CAIP2}`
        );
      }

      const resourceServer = new x402ResourceServer(facilitatorClient);
      resourceServer.register(STELLAR_TESTNET_CAIP2, new ExactStellarScheme());

      const routesConfig = buildX402RoutesConfig(merchant.address);
      const httpServer = new x402HTTPResourceServer(resourceServer, routesConfig);
      await httpServer.initialize();

      // Already explicitly initialized above -> pass syncFacilitatorOnStart=false
      // so @x402/core never calls process.exit(1) via background init handler,
      // and pass Meridian's branded user-facing HTML paywall provider instead of
      // @x402/express's default developer stub ("install @x402/paywall...").
      const middleware = paymentMiddlewareFromHTTPServer(
        httpServer,
        {
          appName: "Meridian",
          testnet: true,
        },
        {
          generateHtml: buildMeridianPaywallHtml,
        },
        false
      );

      x402State = {
        ready: true,
        initializing: false,
        error: null,
        facilitatorUrl: target.url,
        facilitatorMode: target.mode,
        supported,
        merchant,
        httpServer,
        middleware,
        initializedAt: new Date().toISOString(),
      };

      console.log(
        `[x402] Live facilitator ready (${target.mode}): ${target.url} | ` +
          `areFeesSponsored=${Boolean(stellarExactKind.extra?.areFeesSponsored)} | ` +
          `payTo=${merchant.address}`
      );
      return x402State;
    } catch (err) {
      const safeMessage =
        err instanceof Error ? err.message : "Failed to initialize x402 server";
      x402State = {
        ready: false,
        initializing: false,
        error: safeMessage,
        facilitatorUrl: resolveFacilitatorTarget().url,
        facilitatorMode: resolveFacilitatorTarget().mode,
        supported: null,
        merchant: merchantState,
        httpServer: null,
        middleware: null,
        initializedAt: null,
      };
      x402InitPromise = null;
      throw err;
    }
  })();

  return x402InitPromise;
}

/**
 * Returns live, secret-free metadata about the x402 server, merchant,
 * facilitator `/supported` status, and priced endpoint catalog.
 */
export async function getX402ServerInfo({ refreshSupported = false } = {}) {
  if (!x402State.ready) {
    try {
      await initX402Server();
    } catch {
      // Fail-closed status will be reflected in `ready: false` and `error`.
    }
  }

  let liveSupported = x402State.supported;
  if (refreshSupported && x402State.facilitatorUrl) {
    try {
      const target = resolveFacilitatorTarget();
      const client = new HTTPFacilitatorClient({
        url: target.url,
        createAuthHeaders: target.createAuthHeaders,
      });
      liveSupported = await client.getSupported();
      x402State.supported = liveSupported;
    } catch {
      // Retain last known status; surfaced via ready/error if not ready.
    }
  }

  const stellarExactKind = (liveSupported?.kinds ?? []).find(
    (k) =>
      k.x402Version === 2 &&
      k.scheme === "exact" &&
      k.network === STELLAR_TESTNET_CAIP2
  );

  return {
    ready: x402State.ready,
    error: x402State.error,
    initializedAt: x402State.initializedAt,
    network: STELLAR_TESTNET_CAIP2,
    asset: {
      symbol: "USDC",
      sac: config.usdcSac,
      issuer: config.usdcIssuer,
      decimals: 7,
    },
    merchant: x402State.merchant,
    payTo: x402State.merchant?.address ?? null,
    facilitator: {
      url: x402State.facilitatorUrl ?? resolveFacilitatorTarget().url,
      mode: x402State.facilitatorMode ?? resolveFacilitatorTarget().mode,
      ozApiKeyConfigured: Boolean(config.ozApiKey),
      areFeesSponsored: Boolean(stellarExactKind?.extra?.areFeesSponsored),
      supported: liveSupported,
    },
    endpoints: PAID_ENDPOINTS_CATALOG.map((item) => ({
      ...item,
      payTo: x402State.merchant?.address ?? null,
    })),
  };
}

// ============================================================================
// Live On-Chain OracleGuard & Live XOXNO Data Fetchers (ZERO MOCKS!)
// ============================================================================

function toNumberSafe(val) {
  if (typeof val === "bigint") return Number(val);
  if (typeof val === "number") return val;
  return Number(val ?? 0);
}

function decodeEnumName(val, table) {
  if (typeof val === "number" && table[val] !== undefined) return table[val];
  if (typeof val === "string") return val;
  if (Array.isArray(val) && typeof val[0] === "string") return val[0];
  return String(val);
}

async function readContractView(contractId, fnName, args = []) {
  const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
  const tx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: contractId,
        function: fnName,
        args,
      })
    )
    .setTimeout(60)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Soroban read ${contractId}.${fnName} failed: ${sim.error}`);
  }
  return {
    value: scValToNative(sim.result.retval),
    latestLedger: sim.latestLedger,
  };
}

function formatGuardInspection(symbol, raw) {
  const decimals = toNumberSafe(raw.decimals ?? 14);
  const scale = 10 ** decimals;
  const medianRaw = BigInt(raw.median_price ?? 0n);

  return {
    symbol,
    asset: String(raw.asset),
    configured: Boolean(raw.configured),
    healthy: Boolean(raw.healthy),
    failureReason: decodeEnumName(raw.failure_reason, FAILURE_REASON_NAMES),
    medianPriceRaw: medianRaw.toString(),
    medianPriceUsd: Number(medianRaw) / scale,
    decimals,
    validSources: toNumberSafe(raw.valid_sources),
    minSources: toNumberSafe(raw.min_sources),
    totalSources: toNumberSafe(raw.total_sources),
    spreadBps: toNumberSafe(raw.spread_bps),
    maxDeviationBps: toNumberSafe(raw.max_deviation_bps),
    maxAgeSecs: toNumberSafe(raw.max_age_secs),
    ledgerTimestamp: toNumberSafe(raw.ledger_timestamp),
    readings: (raw.readings ?? []).map((r) => {
      const normRaw = BigInt(r.normalized_price ?? 0n);
      return {
        sourceKind: decodeEnumName(r.source_kind, SOURCE_KIND_NAMES),
        contract: String(r.contract),
        rawPrice: BigInt(r.raw_price ?? 0n).toString(),
        sourceDecimals: toNumberSafe(r.source_decimals),
        normalizedPriceRaw: normRaw.toString(),
        normalizedPriceUsd: Number(normRaw) / scale,
        timestamp: toNumberSafe(r.timestamp),
        ageSecs: toNumberSafe(r.age_secs),
        status: decodeEnumName(r.status, SOURCE_STATUS_NAMES),
      };
    }),
  };
}

/**
 * Queries LIVE `OracleGuard.inspect_asset` on Stellar Testnet for USDC, EURC, and XLM,
 * plus live `OracleGuard.quote_min_out(1.00 USDC -> EURC, 250 bps)`.
 */
export async function fetchLiveFxBrief() {
  const [usdcRes, eurcRes, xlmRes, quoteRes] = await Promise.all([
    readContractView(config.oracleGuardId, "inspect_asset", [
      Address.fromString(config.usdcSac).toScVal(),
    ]),
    readContractView(config.oracleGuardId, "inspect_asset", [
      Address.fromString(config.eurcSac).toScVal(),
    ]),
    readContractView(config.oracleGuardId, "inspect_asset", [
      Address.fromString(config.xlmSac).toScVal(),
    ]),
    readContractView(config.oracleGuardId, "quote_min_out", [
      Address.fromString(config.usdcSac).toScVal(),
      Address.fromString(config.eurcSac).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }),
      nativeToScVal(250, { type: "u32" }),
    ]).catch((err) => ({ error: err instanceof Error ? err.message : String(err) })),
  ]);

  const usdc = formatGuardInspection("USDC", usdcRes.value);
  const eurc = formatGuardInspection("EURC", eurcRes.value);
  const xlm = formatGuardInspection("XLM", xlmRes.value);

  const usdcPerEurc =
    usdc.medianPriceUsd > 0 && eurc.medianPriceUsd > 0
      ? eurc.medianPriceUsd / usdc.medianPriceUsd
      : null;
  const eurcPerUsdc =
    usdc.medianPriceUsd > 0 && eurc.medianPriceUsd > 0
      ? usdc.medianPriceUsd / eurc.medianPriceUsd
      : null;
  const xlmPerUsdc =
    usdc.medianPriceUsd > 0 && xlm.medianPriceUsd > 0
      ? usdc.medianPriceUsd / xlm.medianPriceUsd
      : null;

  let usdcToEurcQuote1Usdc = null;
  if (quoteRes && !quoteRes.error && quoteRes.value) {
    const q = quoteRes.value;
    usdcToEurcQuote1Usdc = {
      amountInUsdc: "1.0000000",
      maxSlippageBps: 250,
      fairOutRaw: BigInt(q.fair_out).toString(),
      fairOutEurc: (Number(BigInt(q.fair_out)) / 1e7).toFixed(7),
      minAcceptableOutRaw: BigInt(q.min_acceptable_out).toString(),
      minAcceptableOutEurc: (Number(BigInt(q.min_acceptable_out)) / 1e7).toFixed(7),
    };
  }

  return {
    ok: true,
    briefType: "meridian-fx-brief",
    endpoint: "/api/x402/paid/fx-brief",
    priceUsd: "$0.01",
    priceStroops: "100000",
    asset: config.usdcSac,
    network: STELLAR_TESTNET_CAIP2,
    oracleGuardId: config.oracleGuardId,
    oracleGuardExplorerUrl: `${EXPLORER_CONTRACT_BASE}/${config.oracleGuardId}`,
    latestLedger: usdcRes.latestLedger,
    generatedAt: new Date().toISOString(),
    assets: {
      USDC: usdc,
      EURC: eurc,
      XLM: xlm,
    },
    fxRates: {
      eurcPerUsdc: eurcPerUsdc !== null ? Number(eurcPerUsdc.toFixed(6)) : null,
      usdcPerEurc: usdcPerEurc !== null ? Number(usdcPerEurc.toFixed(6)) : null,
      xlmPerUsdc: xlmPerUsdc !== null ? Number(xlmPerUsdc.toFixed(6)) : null,
      usdcToEurcQuote1Usdc,
    },
  };
}

function summarizeXoxnoAsset(asset) {
  const spokes = (asset.spokes ?? []).map((sp) => {
    const supplyUsd = Number(sp.supplyCapacity?.usd ?? 0);
    const borrowUsd = Number(sp.borrowCapacity?.usd ?? 0);
    return {
      spokeId: sp.spokeId,
      spokeName: sp.spokeName,
      ltvBps: sp.ltvBps,
      canSupply: Boolean(sp.canSupply),
      canBorrow: Boolean(sp.canBorrow),
      supplyCapacityAmount: sp.supplyCapacity?.amount ?? null,
      supplyCapacityUsd: supplyUsd,
      borrowCapacityAmount: sp.borrowCapacity?.amount ?? null,
      borrowCapacityUsd: borrowUsd,
      borrowToSupplyCapRatio:
        supplyUsd > 0 ? Number((borrowUsd / supplyUsd).toFixed(6)) : null,
    };
  });

  const supplyApy = Number(asset.supplyApy ?? 0);
  const borrowApy = Number(asset.borrowApy ?? 0);

  return {
    symbol: asset.symbol,
    name: asset.name,
    sac: asset.sac,
    decimals: asset.decimals,
    hubId: asset.hubId,
    hubName: asset.hubName,
    supplyApy,
    supplyApyPct: Number((supplyApy * 100).toFixed(4)),
    borrowApy,
    borrowApyPct: Number((borrowApy * 100).toFixed(4)),
    spreadApyPct: Number(((borrowApy - supplyApy) * 100).toFixed(4)),
    priceUsd: asset.priceUsd ?? null,
    priceStatus: asset.priceStatus ?? null,
    dataStatus: asset.dataStatus ?? null,
    indexedLedger: asset.indexedLedger ?? null,
    indexedAt: asset.indexedAt ?? null,
    spokes,
  };
}

/**
 * Queries LIVE `https://testnet-api.xoxno.com/stellar-lending/v1/assets`
 * for live Stellar Testnet USDC, EURC, and XLM supply/borrow APYs & spoke liquidity.
 */
export async function fetchLiveYieldBrief() {
  const apiUrl = `${config.xoxnoApiUrl.replace(/\/+$/, "")}/stellar-lending/v1/assets`;
  const res = await fetch(apiUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`XOXNO Testnet API returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }

  const allAssets = await res.json();
  if (!Array.isArray(allAssets)) {
    throw new Error("XOXNO Testnet API returned unexpected payload (expected array)");
  }

  const findCore = (sac) =>
    allAssets.find((a) => a.hubId === 1 && a.sac === sac) ||
    allAssets.find((a) => a.sac === sac);

  const usdcCore = findCore(config.usdcSac);
  const eurcCore = findCore(config.eurcSac);
  const xlmCore = findCore(config.xlmSac);

  const allUsdcHubs = allAssets
    .filter((a) => a.sac === config.usdcSac)
    .map(summarizeXoxnoAsset);

  return {
    ok: true,
    briefType: "meridian-yield-brief",
    endpoint: "/api/x402/paid/yield-brief",
    priceUsd: "$0.02",
    priceStroops: "200000",
    asset: config.usdcSac,
    network: STELLAR_TESTNET_CAIP2,
    sourceApi: apiUrl,
    xoxnoController: config.xoxnoController,
    xoxnoControllerExplorerUrl: `${EXPLORER_CONTRACT_BASE}/${config.xoxnoController}`,
    defiRouterId: config.defiRouterId,
    generatedAt: new Date().toISOString(),
    coreAssets: {
      USDC: usdcCore ? summarizeXoxnoAsset(usdcCore) : null,
      EURC: eurcCore ? summarizeXoxnoAsset(eurcCore) : null,
      XLM: xlmCore ? summarizeXoxnoAsset(xlmCore) : null,
    },
    allUsdcHubs,
  };
}

// ============================================================================
// Fail-Closed Express Router for Paid Routes (`/api/x402/paid/*`)
// ============================================================================

/**
 * Creates the fail-closed Express sub-router mounted at `/api/x402/paid`.
 *
 * Security invariants:
 * 1. If x402 initialization or merchant validation fails, ALWAYS responds HTTP 503
 *    (fail closed — NEVER calls `next()` into paid handlers).
 * 2. Runs real `@x402/express` `paymentMiddlewareFromHTTPServer` which requires
 *    facilitator `/verify` before invoking the route handler AND facilitator `/settle`
 *    before releasing the 200 response body.
 * 3. Route handlers double-check `x402State.ready` + presence of the payment header
 *    as defense-in-depth.
 */
export function createPaidRoutesRouter() {
  const paidRouter = express.Router();

  // Gate 1: Fail-closed initialization & facilitator readiness middleware
  paidRouter.use(async (req, res, next) => {
    if (!x402State.ready || !x402State.middleware) {
      try {
        await initX402Server();
      } catch (err) {
        return res.status(503).json({
          ok: false,
          error: "x402_facilitator_unavailable",
          message:
            err instanceof Error
              ? err.message
              : "x402 payment facilitator or merchant payTo is unavailable",
        });
      }
    }

    if (!x402State.ready || !x402State.middleware || !x402State.merchant?.address) {
      return res.status(503).json({
        ok: false,
        error: "x402_not_ready",
        message: x402State.error || "x402 server is not ready; failing closed",
      });
    }

    return x402State.middleware(req, res, next);
  });

  // Paid Route 1: GET /api/x402/paid/fx-brief ($0.01 = 100_000 Circle Testnet USDC)
  paidRouter.get("/fx-brief", async (req, res) => {
    // Defense-in-depth fail-closed assertion
    if (!x402State.ready || (!req.header("payment-signature") && !req.header("x-payment"))) {
      return res.status(402).json({ ok: false, error: "payment_required" });
    }
    try {
      const brief = await fetchLiveFxBrief();
      return res.status(200).json(brief);
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: "live_oracle_fetch_failed",
        message: err instanceof Error ? err.message : "Failed to fetch live OracleGuard FX brief",
      });
    }
  });

  // Paid Route 2: GET /api/x402/paid/yield-brief ($0.02 = 200_000 Circle Testnet USDC)
  paidRouter.get("/yield-brief", async (req, res) => {
    // Defense-in-depth fail-closed assertion
    if (!x402State.ready || (!req.header("payment-signature") && !req.header("x-payment"))) {
      return res.status(402).json({ ok: false, error: "payment_required" });
    }
    try {
      const brief = await fetchLiveYieldBrief();
      return res.status(200).json(brief);
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: "live_xoxno_fetch_failed",
        message: err instanceof Error ? err.message : "Failed to fetch live XOXNO yield brief",
      });
    }
  });

  return paidRouter;
}
