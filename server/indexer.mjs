/**
 * Meridian Phase 3 — Live Stellar Testnet RPC, Horizon & Protocol Indexer
 *
 * STRICT ZERO-MOCK ARCHITECTURE:
 * Every balance, Smart Account context rule, CAP-84 invoice, SAC `to_muxed_id`
 * transfer event, 3-oracle inspection, Soroswap reserve, XOXNO APY/position,
 * agent spending policy, and proof ledger metric is fetched LIVE from:
 * - Stellar Testnet Soroban RPC (`config.sorobanRpcUrl`) via zero-fee read simulations
 * - Stellar Testnet Horizon (`config.horizonUrl`)
 * - Live XOXNO Lending Testnet API (`config.xoxnoApiUrl`)
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  Account,
  Address,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { config } from "./config.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const WASM_RELEASE_DIR = path.join(ROOT_DIR, "target", "wasm32v1-none", "release");

const EXPLORER_BASE = `https://stellar.expert/explorer/${config.network}`;
const STELLAR_REGISTRY_TESTNET =
  "CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S";

// SEP-58 contract-publish baseline metadata (v0.1.0 Testnet WASMs).
// Because `server/indexer.mjs` is itself included in the source archive, no committed
// file can cryptographically embed its own HEAD commit's `source_sha256`; compute the
// current tree's archive hash dynamically via `reproducibleCommand`.
export const SEP58_ARCHIVE_INFO = Object.freeze({
  snapshotLabel:
    "Contract-publish baseline snapshot (v0.1.0 WASMs; verify current HEAD via reproducibleCommand)",
  sourceSha256:
    "38f7720c1d97cbf8692ff8ee944dc25f5b21ab8bfbc4d4cce1218605f95cb96b",
  filesArchived: 123,
  reproducibleCommand: "stellar contract build archive --dry-run",
});

// Published Stellar Testnet release WASM SHA-256 hashes (verified live on-chain)
const PUBLISHED_RELEASE_WASM_SHA256 = Object.freeze({
  mldsaVerifier:
    "993ca9eac07b3599a78da2a6ba720996e3c3b8db36887612cf30f1673dbfe4ca",
  agentPolicy:
    "fef50e79f4fe4fd15b18f3bf605d4a8ad2191ebb04012574828dfdca3343d89d",
  invoiceRouter:
    "9b96b7feaf2e61808020cbdc3dbdcfcbb388c44938e32fb5ca0d9b117afe99fe",
  oracleGuard:
    "52e27dd427e48c71a5bbc974f60ec3ba37f863b9869f8b8b94949235f3069fff",
  defiRouter:
    "73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f",
  parityDeFiRouter:
    "73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f",
});

// Verified Phase 1 & Phase 2 live Stellar Testnet proof transactions
// (can also be augmented/overridden via optional `proof-manifest.json` in repo root)
const VERIFIED_PHASE_PROOFS = Object.freeze({
  phase1: {
    label: "Phase 1 — ML-DSA-65 Post-Quantum Recovery & x402-Clean Agent Policy",
    smartAccountId: "CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6",
    transactions: [
      {
        proof: "Deploy OZ v0.8.0 Smart Account",
        txHash:
          "671dd5add418c730aa77ae9295b7cdb3d5cb92d031b402452ed91fbcde71ea1b",
      },
      {
        proof: "Proof A: Register ML-DSA-65 PQ Recovery Signer (Rule 1)",
        txHash:
          "ea17ed07680970c888f25e67b4ac98a5b06eb90264cf8e1e6a4f452f86c16869",
      },
      {
        proof:
          "Proof A: 1 Circle USDC Transfer Authorized ONLY by Protocol 30 ML-DSA-65",
        txHash:
          "fdd035459f0987253f935a5fdc2a45b38a97612c828e0803a768b025e40bbd90",
      },
      {
        proof:
          "Proof B: Install Expiring Agent Session Rule + MeridianAgentPolicy (Rule 2)",
        txHash:
          "b3f78a0e0a9f6c532ce0b60f6b174f4000089d5a524f77175cc2da1a948040f1",
      },
      {
        proof:
          "Proof B: 1 Circle USDC Transfer by Agent (EXACTLY 1 SAC event, 0 policy events)",
        txHash:
          "de370d260273053b660c2adfaae58de1482413dd6192ccc3a1254633d2e696d3",
      },
      {
        proof: "Proof B(iii): Owner Instant Kill-Switch MeridianAgentPolicy.revoke()",
        txHash:
          "f1b900dee426c4b52b7551a146691cb973b79e80c0db0a3aa9960f2da168f2c5",
      },
    ],
  },
  phase2: {
    label:
      "Phase 2 — CAP-84 Muxed Invoices, 3-Oracle Guard, XOXNO Yield & Guarded Swap-and-Pay",
    smartAccountId: "CBXIY7BLICWFHZHPDZR7O6UHYM5RS67TTDA2U74TUJLDTPTQPSWIS32P",
    transactions: [
      {
        proof: "Proof C: Create CAP-84 Invoice #1003 (W... Muxed Address)",
        txHash:
          "29915b7ce15abedc24ffd677a0c1b07bce7d7d4a5791251bbb931be8959d60ec",
      },
      {
        proof: "Proof C (Rail 1): Direct Circle USDC Transfer to W... (to_muxed_id=1003)",
        txHash:
          "9ed728ecf1d94da481674fe9c97a06efd925e1e82e6b33e02885af663746e483",
      },
      {
        proof: "Proof C: Reconcile Direct W... Settlement (record_muxed_settlement)",
        txHash:
          "d7b08a1853765ac7afccb2ff8b168cbe42eac89839fc14fc12a4aad32289d9ad",
      },
      {
        proof: "Proof C (Rail 2): Atomic InvoiceRouter.pay_invoice (#1004)",
        txHash:
          "9678cc7c4c21495fa315248b56d904b6cf151c59cec529afcbff3e51b9e98541",
      },
      {
        proof: "Proof E: Supply Excess Circle USDC to Live XOXNO Lending (Hub 1)",
        txHash:
          "4c9d4b72ab994b66f401cb44750c4b656961980288b8bbf782af55993534cd29",
      },
      {
        proof: "Proof E: Withdraw Full XOXNO Circle USDC Yield Position -> Smart Account",
        txHash:
          "6f061cfbcb49bc10758f622fe0c471ba3cb057eea7339fc912db982b194d68db",
      },
      {
        proof:
          "Proof F(ii): Oracle-Guarded Swap-and-Pay (Circle USDC -> Circle EURC -> Supplier)",
        txHash:
          "c1bb34df302c60de68eb91dd5ef44f62434facf7c598661748565cf4dc93cdb8",
      },
    ],
  },
});

const SOURCE_KIND_MAP = Object.freeze({
  1: "Reflector",
  2: "RedStone",
  3: "Chainlink",
});

const SOURCE_STATUS_MAP = Object.freeze({
  0: "Ok",
  1: "CallFailed",
  2: "NoPrice",
  3: "NonPositivePrice",
  4: "PriceOverflow",
  5: "InvalidTimestamp",
  6: "FutureTimestamp",
  7: "Stale",
});

const FAILURE_REASON_MAP = Object.freeze({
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

export const AGENT_POLICY_ERROR_MAP = Object.freeze({
  4001: "NotInstalled",
  4002: "AlreadyInstalled",
  4003: "OnlyCallContractAllowed",
  4004: "AssetMismatch",
  4005: "InvalidLimits",
  4006: "InvalidPeriod",
  4007: "EmptyAllowlist",
  4008: "TooManyMerchants",
  4009: "PolicyRevoked",
  4010: "PolicyExpired",
  4011: "NoAuthenticatedSigners",
  4012: "OnlyContractCallAllowed",
  4013: "AssetNotAllowed",
  4014: "FunctionNotAllowed",
  4015: "InvalidTransferArgs",
  4016: "InvalidSender",
  4017: "MerchantNotAllowed",
  4018: "InvalidAmount",
  4019: "PerTxCapExceeded",
  4020: "DailyLimitExceeded",
  4021: "SpendHistoryFull",
});

// Shared RPC & Horizon clients
export const rpcServer = new rpc.Server(config.sorobanRpcUrl);
export const horizonServer = new Horizon.Server(config.horizonUrl);

// Valid source account for ZERO-FEE read-only Soroban simulations.
// Uses the sponsor public key if `deployerSecret` is set (never exposing the secret),
// or a deterministic read-only G-address otherwise.
function createReadOnlySourceAccount() {
  if (config.deployerSecret) {
    try {
      const pub = Keypair.fromSecret(config.deployerSecret).publicKey();
      return new Account(pub, "0");
    } catch {
      // Fall through to deterministic read-only source account
    }
  }
  const fallbackPub = Keypair.fromRawEd25519Seed(
    hash(Buffer.from("meridian-indexer-readonly-sim"))
  ).publicKey();
  return new Account(fallbackPub, "0");
}

const READ_ONLY_ACCOUNT = createReadOnlySourceAccount();

// ============================================================================
// Core Formatting, Validation & Simulation Helpers
// ============================================================================

export function txExplorerUrl(txHash) {
  return `${EXPLORER_BASE}/tx/${txHash}`;
}

export function contractExplorerUrl(contractId) {
  return `${EXPLORER_BASE}/contract/${contractId}`;
}

export function accountExplorerUrl(accountId) {
  return StrKey.isValidContract(accountId)
    ? contractExplorerUrl(accountId)
    : `${EXPLORER_BASE}/account/${accountId}`;
}

export function isValidContractId(id) {
  return typeof id === "string" && StrKey.isValidContract(id);
}

export function isValidStellarAddress(addr) {
  return (
    typeof addr === "string" &&
    (StrKey.isValidContract(addr) || StrKey.isValidEd25519PublicKey(addr))
  );
}

export function formatUnits(rawValue, decimals = 7) {
  const n = BigInt(rawValue ?? 0);
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const frac = (abs % divisor).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

export function formatSep7Amount(rawValue, decimals = 7) {
  const full = formatUnits(rawValue, decimals);
  const [whole, frac] = full.split(".");
  const trimmed = frac.replace(/0+$/, "");
  const padded = trimmed.length < 2 ? trimmed.padEnd(2, "0") : trimmed;
  return `${whole}.${padded}`;
}

export function assetMetaFromSac(sacId) {
  if (sacId === config.usdcSac) {
    return {
      symbol: "USDC",
      name: "Circle USD Coin",
      sac: config.usdcSac,
      issuer: config.usdcIssuer,
      decimals: 7,
    };
  }
  if (sacId === config.eurcSac) {
    return {
      symbol: "EURC",
      name: "Circle Euro Coin",
      sac: config.eurcSac,
      issuer: config.eurcIssuer,
      decimals: 7,
    };
  }
  if (sacId === config.xlmSac) {
    return {
      symbol: "XLM",
      name: "Stellar Lumens",
      sac: config.xlmSac,
      issuer: null,
      decimals: 7,
    };
  }
  return {
    symbol: "TOKEN",
    name: "Unknown SAC",
    sac: sacId,
    issuer: null,
    decimals: 7,
  };
}

function extractContractErrorCode(errorText) {
  if (!errorText) return null;
  const match = String(errorText).match(/Error\(Contract,\s*#(\d+)\)/);
  return match ? Number.parseInt(match[1], 10) : null;
}

const TRANSPORT_OR_RPC_ERROR_RE =
  /\b(timeout|timed\s*out|etimedout|econnreset|econnrefused|enotfound|eai_again|ehostunreach|enetunreach|abort|aborted|fetch\s+failed|network|socket\s+hang\s+up|(?:http|status|rpc)\s*[:=]?\s*(?:5\d\d|429|408)|50[0234]\s+(?:internal|bad|service|gateway)|bad\s+gateway|service\s+unavailable|gateway\s+timeout|too\s+many\s+requests|rate\s*limit)\b/i;

/**
 * Classifies whether an error from `get_context_rule(ruleId)` is an explicit
 * on-chain Soroban contract "rule not found" error vs a transport/RPC/timeout failure.
 */
export function isRuleNotFoundContractError(err) {
  if (!err) return false;
  const errName = String(err?.name ?? "");
  if (errName === "AbortError" || errName === "TimeoutError") {
    return false;
  }
  const errCode = String(err?.code ?? "");
  if (
    /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_|ABORT_ERR)/i.test(
      errCode
    )
  ) {
    return false;
  }
  const status = Number(err?.status ?? err?.statusCode ?? 0);
  if (status >= 500 || status === 429 || status === 408) {
    return false;
  }

  const text = [
    err?.simulationError,
    err?.message,
    typeof err === "string" ? err : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (TRANSPORT_OR_RPC_ERROR_RE.test(text)) {
    return false;
  }

  if (Number.isInteger(err?.contractErrorCode) && err.contractErrorCode > 0) {
    return true;
  }
  if (/Error\(Contract,\s*#\d+\)/i.test(text)) {
    return true;
  }
  if (/\b(ContextRuleNotFound|RuleNotFound|ContractError)\b/i.test(text)) {
    return true;
  }
  if (/context\s*rule.*not\s*found/i.test(text)) {
    return true;
  }
  return false;
}

function parseRuleIdInput(ruleIdInput) {
  const raw = String(ruleIdInput ?? "").trim();
  const ruleId = Number.parseInt(raw, 10);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isInteger(ruleId) ||
    ruleId < 0 ||
    ruleId > 0xffffffff ||
    String(ruleId) !== raw
  ) {
    const err = new Error(
      `Invalid ruleId "${ruleIdInput}": expected non-negative integer`
    );
    err.statusCode = 400;
    err.code = "INVALID_RULE_ID";
    throw err;
  }
  return ruleId;
}

function toHexString(bytesLike) {
  if (!bytesLike) return "";
  if (typeof bytesLike === "string") return bytesLike;
  return Buffer.from(bytesLike).toString("hex");
}

function normalizeEnumTag(val) {
  if (Array.isArray(val) && val.length > 0) return String(val[0]);
  if (val && typeof val === "object" && "tag" in val) return String(val.tag);
  return String(val ?? "");
}

function oracleProviderLabel(contractId, sourceKindCode) {
  if (contractId === config.reflectorCexOracle) return "Reflector CEX";
  if (contractId === config.reflectorFxOracle) return "Reflector FX";
  if (contractId === config.redstoneOracle) return "RedStone MultiFeed";
  if (contractId === config.chainlinkProxy) return "Chainlink Data Feeds";
  return SOURCE_KIND_MAP[sourceKindCode] ?? `Oracle(${sourceKindCode})`;
}

/**
 * Executes a zero-fee read-only contract simulation against live Stellar Testnet RPC.
 */
export async function readContractView(contractId, fnName, args = []) {
  const tx = new TransactionBuilder(READ_ONLY_ACCOUNT, {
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
    .setTimeout(30)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    const err = new Error(
      `Simulation ${contractId}.${fnName} failed: ${sim.error ?? "unknown error"}`
    );
    err.contractErrorCode = extractContractErrorCode(sim.error);
    err.simulationError = sim.error;
    throw err;
  }
  if (!sim.result?.retval) {
    return null;
  }
  return scValToNative(sim.result.retval);
}

/**
 * Queries latest Testnet ledger and RPC health in parallel.
 */
export async function getLatestNetworkState() {
  const [latestRes, healthRes] = await Promise.allSettled([
    rpcServer.getLatestLedger(),
    rpcServer.getHealth(),
  ]);

  if (latestRes.status === "rejected") {
    throw latestRes.reason;
  }

  const latest = latestRes.value;
  const health = healthRes.status === "fulfilled" ? healthRes.value : {};

  return {
    sequence: Number(latest.sequence),
    protocolVersion: Number(latest.protocolVersion),
    closeTime: Number(latest.closeTime ?? 0),
    rpcStatus: health.status ?? "healthy",
    oldestLedger:
      health.oldestLedger != null ? Number(health.oldestLedger) : null,
    ledgerRetentionWindow:
      health.ledgerRetentionWindow != null
        ? Number(health.ledgerRetentionWindow)
        : null,
  };
}

// ============================================================================
// Live XOXNO Lending Testnet API Reader (short 15s cache, zero mocks)
// ============================================================================

let xoxnoAssetsCache = { fetchedAtMs: 0, assets: null };
const XOXNO_CACHE_TTL_MS = 15_000;

export async function fetchLiveXoxnoAssets({ bypassCache = false } = {}) {
  const now = Date.now();
  if (
    !bypassCache &&
    xoxnoAssetsCache.assets &&
    now - xoxnoAssetsCache.fetchedAtMs < XOXNO_CACHE_TTL_MS
  ) {
    return {
      available: true,
      endpoint: `${config.xoxnoApiUrl}/stellar-lending/v1/assets`,
      assets: xoxnoAssetsCache.assets,
    };
  }

  const endpoint = `${config.xoxnoApiUrl.replace(/\/$/, "")}/stellar-lending/v1/assets`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);

  try {
    const res = await fetch(endpoint, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`XOXNO API HTTP ${res.status}`);
    }
    const payload = await res.json();
    const assets = Array.isArray(payload) ? payload : [];
    xoxnoAssetsCache = { fetchedAtMs: now, assets };
    return {
      available: true,
      endpoint,
      assets,
    };
  } catch (err) {
    return {
      available: false,
      endpoint,
      error: err instanceof Error ? err.message : String(err),
      assets: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

function formatXoxnoMarket(assetEntry) {
  if (!assetEntry) return null;
  const supplyApy = Number(assetEntry.supplyApy ?? 0);
  const borrowApy = Number(assetEntry.borrowApy ?? 0);
  return {
    sac: assetEntry.sac,
    symbol: assetEntry.symbol,
    name: assetEntry.name,
    decimals: Number(assetEntry.decimals ?? 7),
    hubId: Number(assetEntry.hubId ?? 1),
    hubName: assetEntry.hubName ?? "Core",
    supplyApy,
    supplyApyPercent: Number((supplyApy * 100).toFixed(4)),
    borrowApy,
    borrowApyPercent: Number((borrowApy * 100).toFixed(4)),
    priceUsd: Number(assetEntry.priceUsd ?? 0),
    priceStatus: assetEntry.priceStatus ?? null,
    dataStatus: assetEntry.dataStatus ?? null,
    indexedLedger:
      assetEntry.indexedLedger != null
        ? Number(assetEntry.indexedLedger)
        : null,
    indexedAt:
      assetEntry.indexedAt != null ? Number(assetEntry.indexedAt) : null,
    spokes: Array.isArray(assetEntry.spokes) ? assetEntry.spokes : [],
  };
}

// ============================================================================
// 1. Live Health State (`GET /api/health`)
// ============================================================================

export async function getHealthState() {
  const [network, horizonCheck] = await Promise.all([
    getLatestNetworkState(),
    fetch(config.horizonUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    })
      .then(async (r) => {
        if (!r.ok) return { healthy: false, status: r.status };
        const json = await r.json();
        return {
          healthy: true,
          horizonVersion: json.horizon_version ?? null,
          coreVersion: json.core_version ?? null,
          historyLatestLedger: json.history_latest_ledger ?? null,
          currentProtocolVersion: json.current_protocol_version ?? null,
        };
      })
      .catch((err) => ({
        healthy: false,
        error: err instanceof Error ? err.message : String(err),
      })),
  ]);

  return {
    ledger: network.sequence,
    data: {
      status: "ok",
      network: config.network,
      networkPassphrase: config.networkPassphrase,
      sorobanRpcUrl: config.sorobanRpcUrl,
      horizonUrl: config.horizonUrl,
      rpcStatus: network.rpcStatus,
      latestLedger: network.sequence,
      oldestLedger: network.oldestLedger,
      ledgerRetentionWindow: network.ledgerRetentionWindow,
      protocolVersion: network.protocolVersion,
      closeTime: network.closeTime,
      horizon: horizonCheck,
      relayer: {
        ozChannelsConfigured: Boolean(config.ozApiKey),
        sponsorConfigured: Boolean(config.deployerSecret),
      },
      contracts: {
        mldsaVerifierId: config.mldsaVerifierId,
        agentPolicyId: config.agentPolicyId,
        invoiceRouterId: config.invoiceRouterId,
        oracleGuardId: config.oracleGuardId,
        defiRouterId: config.defiRouterId,
        defiRouterParityId: config.defiRouterParityId,
      },
    },
  };
}

// ============================================================================
// 2. Account Balances, OZ v0.8.0 Smart Account Introspection & XOXNO Yield
//    (`GET /api/account/:contractId/summary`)
// ============================================================================

export async function readSacBalance(
  sacId,
  holder,
  { readView = readContractView } = {}
) {
  const meta = assetMetaFromSac(sacId);
  try {
    const raw = BigInt(
      await readView(sacId, "balance", [
        Address.fromString(holder).toScVal(),
      ])
    );
    return {
      symbol: meta.symbol,
      name: meta.name,
      sac: sacId,
      issuer: meta.issuer,
      decimals: meta.decimals,
      raw: raw.toString(),
      formatted: formatUnits(raw, meta.decimals),
      amount: Number(raw) / 10 ** meta.decimals,
      available: true,
    };
  } catch (err) {
    return {
      symbol: meta.symbol,
      name: meta.name,
      sac: sacId,
      issuer: meta.issuer,
      decimals: meta.decimals,
      raw: "0",
      formatted: formatUnits(0n, meta.decimals),
      amount: 0,
      available: false,
      readError: err instanceof Error ? err.message : String(err),
    };
  }
}

function decodeContextType(rawContextType) {
  if (!Array.isArray(rawContextType) || rawContextType.length === 0) {
    return { kind: "Unknown", target: null };
  }
  const kind = String(rawContextType[0]);
  if (kind === "Default") {
    return { kind: "Default", target: null };
  }
  if (kind === "CallContract") {
    const target = String(rawContextType[1] ?? "");
    const assetMeta =
      target === config.usdcSac ||
      target === config.eurcSac ||
      target === config.xlmSac
        ? assetMetaFromSac(target)
        : null;
    return {
      kind: "CallContract",
      target,
      targetLabel: assetMeta ? `${assetMeta.symbol} SAC` : null,
    };
  }
  if (kind === "CreateContract") {
    return {
      kind: "CreateContract",
      wasmHash: toHexString(rawContextType[1]),
    };
  }
  if (kind === "CreateContractExternalRef") {
    return {
      kind: "CreateContractExternalRef",
      owner: String(rawContextType[1] ?? ""),
      tag: String(rawContextType[2] ?? ""),
    };
  }
  return { kind, raw: rawContextType };
}

function decodeSignerEntry(rawSigner, signerId = null) {
  if (!Array.isArray(rawSigner) || rawSigner.length === 0) {
    return { kind: "Unknown", signerId };
  }
  const kind = String(rawSigner[0]);
  if (kind === "External") {
    const verifier = String(rawSigner[1] ?? "");
    const keyDataHex = toHexString(rawSigner[2]);
    const keyDataLength =
      rawSigner[2] instanceof Uint8Array || Buffer.isBuffer(rawSigner[2])
        ? rawSigner[2].length
        : keyDataHex.length / 2;

    let role = "external_custom";
    let label = "External Verifier Signer";
    if (verifier === config.ozWebauthnVerifier) {
      role = "passkey";
      label = "Passkey (WebAuthn secp256r1)";
    } else if (verifier === config.mldsaVerifierId) {
      role = "pq_recovery";
      label = "Post-Quantum Recovery (ML-DSA-65)";
    } else if (verifier === config.ozEd25519Verifier) {
      role = "ed25519";
      label = "Ed25519 Keypair Signer";
    }

    return {
      kind: "External",
      signerId,
      role,
      label,
      verifier,
      verifierExplorerUrl: contractExplorerUrl(verifier),
      keyDataHex,
      keyDataLength,
    };
  }
  if (kind === "Delegated") {
    const address = String(rawSigner[1] ?? "");
    return {
      kind: "Delegated",
      signerId,
      role: "delegated",
      label: "Delegated Stellar Address",
      address,
      addressExplorerUrl: accountExplorerUrl(address),
    };
  }
  return { kind, signerId, raw: rawSigner };
}

function decodePolicyAddress(policyAddr, policyId = null) {
  if (policyAddr === config.agentPolicyId) {
    return {
      contract: policyAddr,
      policyId,
      kind: "meridian_agent_policy",
      label: "MeridianAgentPolicy (x402)",
      explorerUrl: contractExplorerUrl(policyAddr),
    };
  }
  return {
    contract: policyAddr,
    policyId,
    kind: "custom_policy",
    label: "Custom Smart Account Policy",
    explorerUrl: contractExplorerUrl(policyAddr),
  };
}

function classifyRuleCategory(contextType, signers, policies) {
  if (signers.some((s) => s.role === "pq_recovery")) return "pq_recovery";
  if (policies.some((p) => p.kind === "meridian_agent_policy")) {
    return "agent_session";
  }
  if (signers.some((s) => s.role === "passkey")) return "passkey_owner";
  if (contextType.kind === "Default") return "owner_default";
  return "scoped_rule";
}

function decodeSmartAccountRuleBasic(rawRule, latestLedger = null) {
  const id = Number(rawRule.id);
  const contextType = decodeContextType(rawRule.context_type);
  const signerIds = Array.isArray(rawRule.signer_ids)
    ? rawRule.signer_ids.map(Number)
    : [];
  const policyIds = Array.isArray(rawRule.policy_ids)
    ? rawRule.policy_ids.map(Number)
    : [];

  const signers = (rawRule.signers ?? []).map((s, idx) =>
    decodeSignerEntry(s, signerIds[idx] ?? null)
  );
  const policies = (rawRule.policies ?? []).map((p, idx) =>
    decodePolicyAddress(String(p), policyIds[idx] ?? null)
  );

  const validUntil =
    rawRule.valid_until != null ? Number(rawRule.valid_until) : null;
  const ruleExpired =
    validUntil != null && latestLedger != null
      ? latestLedger > validUntil
      : false;
  const category = classifyRuleCategory(contextType, signers, policies);

  return {
    id,
    name: String(rawRule.name ?? ""),
    category,
    contextType,
    validUntil,
    ...(latestLedger != null ? { expired: ruleExpired, ruleExpired } : {}),
    signers,
    policies,
  };
}

/**
 * Definitive direct read for a single OZ v0.8.0 Smart Account context rule.
 * Distinguishes:
 * - "present" (`exists: true`) when `get_context_rule(ruleId)` returns the rule
 * - "absent" (`exists: false`) ONLY on explicit contract rule-not-found errors (or empty retval)
 * - "unknown" (`exists: null`) on any RPC/network/timeout/transport error
 */
export async function getSmartAccountRulePresence(
  contractId,
  ruleIdInput,
  deps = {}
) {
  if (!isValidContractId(contractId)) {
    const err = new Error(
      `Invalid contractId "${contractId}": expected C... contract ID`
    );
    err.statusCode = 400;
    err.code = "INVALID_CONTRACT_ID";
    throw err;
  }

  const ruleId = parseRuleIdInput(ruleIdInput);
  const readView = deps.readView ?? readContractView;
  const shouldFetchNetwork =
    typeof deps.getNetworkState === "function" ||
    (!deps.readView && deps.latestLedger === undefined);
  const getNetworkState = deps.getNetworkState ?? getLatestNetworkState;

  const [ruleResult, networkResult] = await Promise.all([
    readView(contractId, "get_context_rule", [xdr.ScVal.scvU32(ruleId)])
      .then((value) => ({ ok: true, value }))
      .catch((error) => ({ ok: false, error })),
    shouldFetchNetwork
      ? getNetworkState().catch(() => null)
      : Promise.resolve(
          deps.latestLedger != null ? { sequence: Number(deps.latestLedger) } : null
        ),
  ]);

  const latestLedger =
    networkResult?.sequence != null ? Number(networkResult.sequence) : null;

  if (ruleResult.ok) {
    if (ruleResult.value) {
      return {
        ledger: latestLedger,
        data: {
          status: "present",
          exists: true,
          ruleId,
          rule: decodeSmartAccountRuleBasic(ruleResult.value, latestLedger),
        },
      };
    }
    return {
      ledger: latestLedger,
      data: {
        status: "absent",
        exists: false,
        ruleId,
      },
    };
  }

  if (isRuleNotFoundContractError(ruleResult.error)) {
    return {
      ledger: latestLedger,
      data: {
        status: "absent",
        exists: false,
        ruleId,
      },
    };
  }

  return {
    ledger: latestLedger,
    data: {
      status: "unknown",
      exists: null,
      ruleId,
      error:
        ruleResult.error instanceof Error
          ? ruleResult.error.message
          : String(ruleResult.error),
    },
  };
}

export async function introspectSmartAccountRules(
  contractId,
  latestLedger,
  { readView = readContractView, readAgentPolicy } = {}
) {
  let rulesCount;
  try {
    rulesCount = Number(await readView(contractId, "get_context_rules_count"));
  } catch (err) {
    return {
      isSmartAccount: false,
      contextRulesCount: 0,
      activeContextRulesCount: 0,
      rules: [],
      rulesComplete: false,
      failedRuleReadCount: 0,
      failedRuleIds: [],
      hasPasskeySigner: false,
      hasPqRecoverySigner: false,
      hasAgentSessionRule: false,
      hasActiveAgentSessionRule: false,
      agentPolicyStatus: "none",
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const foundRules = [];
  const failedRuleReads = [];
  if (rulesCount > 0) {
    // Fast path: probe contiguous IDs 0..min(rulesCount, 25)-1 in parallel first
    const initialIds = Array.from(
      { length: Math.min(rulesCount, 25) },
      (_, i) => i
    );
    const initialResults = await Promise.allSettled(
      initialIds.map((id) =>
        readView(contractId, "get_context_rule", [xdr.ScVal.scvU32(id)])
      )
    );
    for (let idx = 0; idx < initialResults.length; idx += 1) {
      const res = initialResults[idx];
      const ruleId = initialIds[idx];
      if (res.status === "fulfilled") {
        if (res.value) {
          foundRules.push(res.value);
        }
      } else if (!isRuleNotFoundContractError(res.reason)) {
        failedRuleReads.push(ruleId);
      }
    }

    // Sparse-ID fallback: probe all the way to maxProbeId without stopping after 5
    // absent misses when earlier rule IDs were deleted (e.g., rules at IDs 0 and 7).
    let nextId = initialIds.length;
    const maxProbeId = Math.min(Math.max(rulesCount + 32, 64), 128);
    const SPARSE_BATCH_SIZE = 8;
    const MAX_CONSECUTIVE_TRANSPORT_FAILURES = 16;
    let consecutiveTransportFailures = 0;

    while (
      foundRules.length < rulesCount &&
      nextId < maxProbeId &&
      consecutiveTransportFailures < MAX_CONSECUTIVE_TRANSPORT_FAILURES
    ) {
      const batchIds = [];
      for (
        let id = nextId;
        id < maxProbeId && batchIds.length < SPARSE_BATCH_SIZE;
        id += 1
      ) {
        batchIds.push(id);
      }
      nextId += batchIds.length;

      const batchResults = await Promise.allSettled(
        batchIds.map((id) =>
          readView(contractId, "get_context_rule", [xdr.ScVal.scvU32(id)])
        )
      );

      for (let idx = 0; idx < batchResults.length; idx += 1) {
        if (foundRules.length >= rulesCount) {
          break;
        }
        const res = batchResults[idx];
        const ruleId = batchIds[idx];
        if (res.status === "fulfilled") {
          consecutiveTransportFailures = 0;
          if (res.value) {
            foundRules.push(res.value);
          }
        } else if (isRuleNotFoundContractError(res.reason)) {
          consecutiveTransportFailures = 0;
        } else {
          failedRuleReads.push(ruleId);
          consecutiveTransportFailures += 1;
          if (consecutiveTransportFailures >= MAX_CONSECUTIVE_TRANSPORT_FAILURES) {
            break;
          }
        }
      }
    }
  }

  foundRules.sort((a, b) => Number(a.id) - Number(b.id));

  const decodedRules = await Promise.all(
    foundRules.map(async (rawRule) => {
      const id = Number(rawRule.id);
      const contextType = decodeContextType(rawRule.context_type);
      const signerIds = Array.isArray(rawRule.signer_ids)
        ? rawRule.signer_ids.map(Number)
        : [];
      const policyIds = Array.isArray(rawRule.policy_ids)
        ? rawRule.policy_ids.map(Number)
        : [];

      const signers = (rawRule.signers ?? []).map((s, idx) =>
        decodeSignerEntry(s, signerIds[idx] ?? null)
      );
      const policies = (rawRule.policies ?? []).map((p, idx) =>
        decodePolicyAddress(String(p), policyIds[idx] ?? null)
      );

      const validUntil =
        rawRule.valid_until != null ? Number(rawRule.valid_until) : null;
      const ruleExpired = validUntil != null ? latestLedger > validUntil : false;
      const category = classifyRuleCategory(contextType, signers, policies);

      let agentPolicy = null;
      let policyStatusUnknown = false;
      let policyReadError = null;
      if (policies.some((p) => p.kind === "meridian_agent_policy")) {
        try {
          const policyState = readAgentPolicy
            ? await readAgentPolicy(contractId, id, latestLedger, validUntil)
            : await readAgentPolicyLive(
                contractId,
                id,
                latestLedger,
                validUntil,
                { readView }
              );
          agentPolicy = policyState;
        } catch (err) {
          // Fail-safe: never mark an agent policy rule Active when live on-chain status cannot be read
          agentPolicy = null;
          policyStatusUnknown = true;
          policyReadError =
            err instanceof Error ? err.message : "Failed to read live policy state";
        }
      }

      const policyExpired = Boolean(agentPolicy?.policyExpired);
      const effectiveExpired =
        ruleExpired || policyExpired || Boolean(agentPolicy?.expired);
      const active =
        !effectiveExpired &&
        !policyStatusUnknown &&
        !(agentPolicy?.revoked ?? false);

      return {
        id,
        name: String(rawRule.name ?? ""),
        category,
        contextType,
        validUntil,
        expired: effectiveExpired,
        ruleExpired,
        policyExpired,
        active,
        policyStatusUnknown,
        ...(policyReadError ? { policyReadError } : {}),
        signers,
        policies,
        agentPolicy,
      };
    })
  );

  const passkeySigners = decodedRules.flatMap((r) =>
    r.signers
      .filter((s) => s.role === "passkey")
      .map((s) => ({ ruleId: r.id, ruleName: r.name, ...s }))
  );
  const pqRecoverySigners = decodedRules.flatMap((r) =>
    r.signers
      .filter((s) => s.role === "pq_recovery")
      .map((s) => ({ ruleId: r.id, ruleName: r.name, ...s }))
  );
  const agentSessionRules = decodedRules.filter(
    (r) => r.category === "agent_session"
  );
  const activeAgentSessionRules = agentSessionRules.filter(
    (r) =>
      r.active &&
      !r.expired &&
      !r.policyStatusUnknown &&
      !(r.agentPolicy?.revoked ?? false)
  );
  const unknownAgentSessionRules = agentSessionRules.filter((r) =>
    Boolean(r.policyStatusUnknown)
  );
  const revokedAgentSessionRules = agentSessionRules.filter((r) =>
    Boolean(r.agentPolicy?.revoked)
  );
  const agentPolicyStatus =
    agentSessionRules.length === 0
      ? "none"
      : activeAgentSessionRules.length > 0
        ? "active"
        : unknownAgentSessionRules.length > 0
          ? "unknown"
          : revokedAgentSessionRules.length > 0
            ? "revoked"
            : "expired";

  const activeContextRulesCount = decodedRules.filter((r) => r.active).length;
  const rulesComplete =
    foundRules.length >= rulesCount && failedRuleReads.length === 0;

  return {
    isSmartAccount: true,
    contextRulesCount: rulesCount,
    activeContextRulesCount,
    rulesComplete,
    failedRuleReadCount: failedRuleReads.length,
    failedRuleIds: failedRuleReads,
    rules: decodedRules,
    hasPasskeySigner: passkeySigners.length > 0,
    hasPqRecoverySigner: pqRecoverySigners.length > 0,
    hasAgentSessionRule: agentSessionRules.length > 0,
    hasActiveAgentSessionRule: activeAgentSessionRules.length > 0,
    agentPolicyStatus,
    passkeySigners,
    pqRecoverySigners,
    agentSessionRules,
  };
}

async function readYieldPositionFromRouter(routerId, routerRole, ownerId, assetSac) {
  if (!routerId) return null;
  const meta = assetMetaFromSac(assetSac);
  try {
    const view = await readContractView(routerId, "get_yield_position", [
      Address.fromString(ownerId).toScVal(),
      Address.fromString(assetSac).toScVal(),
    ]);
    const xoxnoAccountId = BigInt(view.xoxno_account_id ?? 0);
    const buffer = BigInt(view.buffer ?? 0);
    const currentCollateral = BigInt(view.current_collateral ?? 0);
    const totalSupplied = BigInt(view.total_supplied ?? 0);
    const totalWithdrawn = BigInt(view.total_withdrawn ?? 0);
    const supplyIndex = BigInt(view.supply_index ?? 0);

    return {
      routerContractId: routerId,
      routerRole,
      routerExplorerUrl: contractExplorerUrl(routerId),
      asset: assetSac,
      assetSymbol: meta.symbol,
      active: xoxnoAccountId > 0n && currentCollateral > 0n,
      xoxnoAccountId: xoxnoAccountId.toString(),
      hubId: Number(view.hub_id ?? 0),
      spokeId: Number(view.spoke_id ?? 0),
      buffer: {
        raw: buffer.toString(),
        formatted: formatUnits(buffer, meta.decimals),
        amount: Number(buffer) / 10 ** meta.decimals,
      },
      currentCollateral: {
        raw: currentCollateral.toString(),
        formatted: formatUnits(currentCollateral, meta.decimals),
        amount: Number(currentCollateral) / 10 ** meta.decimals,
      },
      totalSupplied: {
        raw: totalSupplied.toString(),
        formatted: formatUnits(totalSupplied, meta.decimals),
        amount: Number(totalSupplied) / 10 ** meta.decimals,
      },
      totalWithdrawn: {
        raw: totalWithdrawn.toString(),
        formatted: formatUnits(totalWithdrawn, meta.decimals),
        amount: Number(totalWithdrawn) / 10 ** meta.decimals,
      },
      supplyIndexRay: supplyIndex.toString(),
    };
  } catch (err) {
    return {
      routerContractId: routerId,
      routerRole,
      routerExplorerUrl: contractExplorerUrl(routerId),
      asset: assetSac,
      assetSymbol: meta.symbol,
      active: false,
      xoxnoAccountId: "0",
      readError: err instanceof Error ? err.message : String(err),
    };
  }
}

function parseEarliestLedgerFromRpcError(errorMsg) {
  const match = String(errorMsg ?? "").match(
    /ledger range:\s*\[(\d+)\s*[-,]\s*(\d+)\]/i
  );
  if (match) {
    return Number.parseInt(match[1], 10);
  }
  return null;
}

function decodeEventCursorLedger(cursor) {
  if (typeof cursor !== "string") return null;
  const prefix = cursor.split("-")[0];
  if (!/^\d+$/.test(prefix)) return null;
  try {
    return Number(BigInt(prefix) >> 32n);
  } catch {
    return null;
  }
}

async function fetchRecentAccountTransfers(contractId, network) {
  const contractIds = [config.usdcSac, config.eurcSac].filter(Boolean);
  if (contractIds.length === 0) return [];

  const latestLedger = network.sequence;
  const retentionFloor =
    network.oldestLedger != null
      ? network.oldestLedger
      : network.ledgerRetentionWindow != null
        ? Math.max(1, latestLedger - network.ledgerRetentionWindow + 1)
        : 1;
  const earliestWindowStart = Math.min(
    latestLedger,
    Math.max(latestLedger - 50_000, retentionFloor, 1)
  );

  const transferTopicXdr = xdr.ScVal.scvSymbol("transfer").toXdr("base64");
  const accountTopicXdr = Address.fromString(contractId).toScVal().toXdr("base64");

  const filters = [
    {
      type: "contract",
      contractIds,
      topics: [
        [transferTopicXdr, "*", accountTopicXdr, "*"],
        [transferTopicXdr, accountTopicXdr, "*", "*"],
      ],
    },
  ];

  // Soroban RPC getEvents scans ~10,000 ledgers per call; query newest-first in
  // 10,000-ledger slices so recent transfers are ALWAYS returned promptly even
  // when earlier slices are empty.
  const CHUNK_LEDGERS = 10_000;
  const PAGE_LIMIT = 100;
  const seenEventIds = new Set();
  const transfers = [];

  function ingestBatch(batch) {
    for (const ev of batch) {
      if (ev.id && seenEventIds.has(ev.id)) continue;
      if (ev.id) seenEventIds.add(ev.id);

      let topics;
      let value;
      try {
        topics = (ev.topic ?? []).map((t) => scValToNative(t));
        value = scValToNative(ev.value);
      } catch {
        continue;
      }

      if (topics[0] !== "transfer") continue;
      const from = String(topics[1] ?? "");
      const to = String(topics[2] ?? "");
      if (from !== contractId && to !== contractId) continue;

      let amountRaw = 0n;
      let muxedId = null;
      if (
        typeof value === "bigint" ||
        typeof value === "number" ||
        typeof value === "string"
      ) {
        amountRaw = BigInt(value);
      } else if (value && typeof value === "object") {
        amountRaw = BigInt(value.amount ?? 0);
        if (value.to_muxed_id !== undefined && value.to_muxed_id !== null) {
          muxedId = BigInt(value.to_muxed_id).toString();
        }
      } else {
        continue;
      }

      const sacId =
        typeof ev.contractId === "string"
          ? ev.contractId
          : ev.contractId?.contractId?.() ?? String(ev.contractId ?? "");
      const assetMeta = assetMetaFromSac(sacId);
      if (assetMeta.symbol !== "USDC" && assetMeta.symbol !== "EURC") {
        continue;
      }

      const direction = to === contractId && from !== contractId ? "in" : "out";
      const counterparty = direction === "in" ? from : to;

      transfers.push({
        _eventId: String(ev.id ?? ""),
        txHash: String(ev.txHash ?? ""),
        explorerUrl: txExplorerUrl(String(ev.txHash ?? "")),
        direction,
        assetSymbol: assetMeta.symbol,
        amountRaw: amountRaw.toString(),
        amountFormatted: formatUnits(amountRaw, assetMeta.decimals),
        counterparty,
        muxedId,
        ledger: Number(ev.ledger ?? 0),
        timestamp: ev.ledgerClosedAt ?? null,
      });
    }
  }

  async function scanSlice(sliceStart, sliceEnd, maxPages = 2) {
    let cursor = undefined;
    let effectiveStart = sliceStart;
    for (let page = 0; page < maxPages; page += 1) {
      const req = cursor
        ? { cursor, endLedger: sliceEnd, filters, limit: PAGE_LIMIT }
        : { startLedger: effectiveStart, endLedger: sliceEnd, filters, limit: PAGE_LIMIT };

      let res;
      try {
        res = await rpcServer.getEvents(req);
      } catch (err) {
        const earliest = parseEarliestLedgerFromRpcError(err?.message ?? err);
        if (!cursor && earliest != null && effectiveStart < earliest) {
          if (earliest > sliceEnd) return;
          effectiveStart = earliest;
          res = await rpcServer.getEvents({
            startLedger: effectiveStart,
            endLedger: sliceEnd,
            filters,
            limit: PAGE_LIMIT,
          });
        } else {
          throw err;
        }
      }

      const batch = res.events ?? [];
      ingestBatch(batch);

      if (!res.cursor || res.cursor === cursor) break;
      const cursorLedger = decodeEventCursorLedger(res.cursor);
      if (batch.length < PAGE_LIMIT && (cursorLedger === null || cursorLedger >= sliceEnd)) {
        break;
      }
      cursor = res.cursor;
    }
  }

  try {
    // 1. Scan most recent 10,000-ledger slice first (up to 3 pages for active accounts)
    const newestSliceStart = Math.max(latestLedger - CHUNK_LEDGERS, earliestWindowStart);
    await scanSlice(newestSliceStart, latestLedger, 3);

    // 2. If fewer than 25 transfers found and older ledgers remain in our 50k window,
    // scan older 10,000-ledger slices in parallel
    if (transfers.length < 25 && newestSliceStart > earliestWindowStart) {
      const olderSlices = [];
      let end = newestSliceStart - 1;
      while (end >= earliestWindowStart && olderSlices.length < 4) {
        const start = Math.max(earliestWindowStart, end - CHUNK_LEDGERS + 1);
        olderSlices.push([start, end]);
        end = start - 1;
      }
      await Promise.allSettled(
        olderSlices.map(([s, e]) => scanSlice(s, e, 1))
      );
    }
  } catch {
    if (transfers.length === 0) return [];
  }

  transfers.sort((a, b) => {
    if (b.ledger !== a.ledger) return b.ledger - a.ledger;
    return b._eventId.localeCompare(a._eventId);
  });

  return transfers.slice(0, 50).map(({ _eventId, ...item }) => item);
}

export async function getAccountSummary(contractId) {
  if (!isValidStellarAddress(contractId)) {
    const err = new Error(
      `Invalid Stellar address "${contractId}": expected C... contract ID or G... public key`
    );
    err.statusCode = 400;
    err.code = "INVALID_ADDRESS";
    throw err;
  }

  const network = await getLatestNetworkState();
  const isContract = StrKey.isValidContract(contractId);

  const hasDistinctParityRouter =
    Boolean(config.defiRouterParityId) &&
    config.defiRouterParityId !== config.defiRouterId;

  const [
    usdcBal,
    eurcBal,
    xlmBal,
    smartAccount,
    primaryYield,
    parityYield,
    xoxnoRes,
    recentTransfers,
  ] = await Promise.all([
    readSacBalance(config.usdcSac, contractId),
    readSacBalance(config.eurcSac, contractId),
    readSacBalance(config.xlmSac, contractId),
    isContract
      ? introspectSmartAccountRules(contractId, network.sequence)
      : Promise.resolve({
          isSmartAccount: false,
          contextRulesCount: 0,
          activeContextRulesCount: 0,
          rulesComplete: true,
          failedRuleReadCount: 0,
          failedRuleIds: [],
          rules: [],
          hasPasskeySigner: false,
          hasPqRecoverySigner: false,
          hasAgentSessionRule: false,
          hasActiveAgentSessionRule: false,
          agentPolicyStatus: "none",
        }),
    readYieldPositionFromRouter(
      config.defiRouterId,
      "primary",
      contractId,
      config.usdcSac
    ),
    hasDistinctParityRouter
      ? readYieldPositionFromRouter(
          config.defiRouterParityId,
          "parity",
          contractId,
          config.usdcSac
        )
      : Promise.resolve(null),
    fetchLiveXoxnoAssets(),
    fetchRecentAccountTransfers(contractId, network),
  ]);

  const xoxnoUsdcEntry = xoxnoRes.assets.find(
    (a) => a.sac === config.usdcSac || a.symbol === "USDC"
  );
  const xoxnoUsdcMarket = formatXoxnoMarket(xoxnoUsdcEntry);

  const activePositions = [primaryYield, parityYield].filter(
    (p) => p && p.active
  );
  const totalCollateralRaw = activePositions.reduce(
    (acc, p) => acc + BigInt(p.currentCollateral?.raw ?? "0"),
    0n
  );

  return {
    ledger: network.sequence,
    data: {
      address: contractId,
      addressType: isContract ? "contract" : "account",
      explorerUrl: accountExplorerUrl(contractId),
      balances: {
        USDC: usdcBal,
        EURC: eurcBal,
        XLM: xlmBal,
      },
      smartAccount,
      yield: {
        primary: primaryYield,
        parity: parityYield,
        activePosition: activePositions[0] ?? primaryYield,
        totalCollateralUsdc: {
          raw: totalCollateralRaw.toString(),
          formatted: formatUnits(totalCollateralRaw, 7),
          amount: Number(totalCollateralRaw) / 1e7,
        },
        xoxnoApiAvailable: xoxnoRes.available,
        xoxnoApiError: xoxnoRes.error ?? null,
        xoxnoUsdcMarket,
      },
      recentTransfers,
    },
  };
}

// ============================================================================
// 3. CAP-84 Muxed Invoices & Live SAC `to_muxed_id` Event Reconciliation Scanner
//    (`GET /api/invoices/:owner`)
// ============================================================================

function buildSep7PaymentUri({ muxedAddress, expectedAmountRaw, assetMeta, label }) {
  const parts = [
    `destination=${encodeURIComponent(muxedAddress)}`,
    `amount=${encodeURIComponent(formatSep7Amount(expectedAmountRaw, assetMeta.decimals))}`,
  ];
  if (assetMeta.issuer) {
    parts.push(`asset_code=${encodeURIComponent(assetMeta.symbol)}`);
    parts.push(`asset_issuer=${encodeURIComponent(assetMeta.issuer)}`);
  }
  if (label) {
    parts.push(`msg=${encodeURIComponent(label)}`);
  }
  return `web+stellar:pay?${parts.join("&")}`;
}

async function scanLiveMuxedTransferEvents(owner, network, { startLedger: requestedStartLedger } = {}) {
  const latestLedger = network.sequence;
  const oldestLedger = network.oldestLedger;
  const retentionFloor =
    oldestLedger != null
      ? oldestLedger
      : network.ledgerRetentionWindow != null
        ? Math.max(1, latestLedger - network.ledgerRetentionWindow + 1)
        : 1;
  const defaultStart = Math.max(latestLedger - 10_000, retentionFloor, 1);
  let startLedger = Math.min(
    latestLedger,
    Math.max(
      requestedStartLedger != null ? requestedStartLedger : defaultStart,
      retentionFloor,
      1
    )
  );

  const contractIds = [config.usdcSac, config.eurcSac].filter(Boolean);
  const transferTopicXdr = xdr.ScVal.scvSymbol("transfer").toXdr("base64");
  const ownerTopicXdr = Address.fromString(owner).toScVal().toXdr("base64");

  const baseFilter = [
    {
      type: "contract",
      contractIds,
      topics: [[transferTopicXdr, "*", ownerTopicXdr, "*"]],
    },
  ];

  async function fetchPage(params) {
    try {
      return await rpcServer.getEvents(params);
    } catch (err) {
      const earliest = parseEarliestLedgerFromRpcError(err?.message ?? err);
      if (
        earliest != null &&
        params.startLedger != null &&
        params.startLedger < earliest
      ) {
        startLedger = Math.min(latestLedger, earliest);
        return rpcServer.getEvents({ ...params, startLedger });
      }
      throw err;
    }
  }

  const muxedEvents = [];
  let cursor = undefined;
  let effectiveOldestLedger = oldestLedger;
  let effectiveLatestLedger = latestLedger;
  let scanError = null;
  let pagesFetched = 0;
  let truncated = false;

  try {
    const MAX_PAGES = 20;
    const PAGE_LIMIT = 200;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const req = cursor
        ? { cursor, filters: baseFilter, limit: PAGE_LIMIT }
        : { startLedger, filters: baseFilter, limit: PAGE_LIMIT };

      const res = await fetchPage(req);
      pagesFetched += 1;
      if (res.oldestLedger != null) {
        effectiveOldestLedger = Number(res.oldestLedger);
      }
      if (res.latestLedger != null) {
        effectiveLatestLedger = Number(res.latestLedger);
      }

      const batch = res.events ?? [];
      for (const ev of batch) {
        let topics;
        let value;
        try {
          topics = (ev.topic ?? []).map((t) => scValToNative(t));
          value = scValToNative(ev.value);
        } catch {
          continue;
        }

        if (
          topics[0] !== "transfer" ||
          !value ||
          typeof value !== "object" ||
          value.to_muxed_id === undefined ||
          value.to_muxed_id === null
        ) {
          continue;
        }

        const sacId =
          typeof ev.contractId === "string"
            ? ev.contractId
            : ev.contractId?.contractId?.() ?? String(ev.contractId ?? "");
        const assetMeta = assetMetaFromSac(sacId);
        const amountRaw = BigInt(value.amount ?? 0);
        const muxedId = BigInt(value.to_muxed_id);

        muxedEvents.push({
          eventId: ev.id,
          txHash: ev.txHash,
          explorerUrl: txExplorerUrl(ev.txHash),
          ledger: Number(ev.ledger),
          ledgerClosedAt: ev.ledgerClosedAt ?? null,
          contractId: sacId,
          assetSymbol: assetMeta.symbol,
          from: String(topics[1] ?? ""),
          to: String(topics[2] ?? owner),
          toMuxedId: muxedId.toString(),
          amountRaw: amountRaw.toString(),
          amountFormatted: formatUnits(amountRaw, assetMeta.decimals),
          amount: Number(amountRaw) / 10 ** assetMeta.decimals,
        });
      }

      if (!res.cursor || res.cursor === cursor) {
        break;
      }
      const cursorLedger = decodeEventCursorLedger(res.cursor);
      // Soroban RPC internally chunks getEvents (~10,000 ledgers per call) and returns
      // a cursor advancing toward latestLedger even when a slice has < PAGE_LIMIT events.
      const reachedEndOfWindow =
        batch.length < PAGE_LIMIT &&
        (cursorLedger === null || cursorLedger >= latestLedger);
      if (reachedEndOfWindow) {
        break;
      }
      if (page === MAX_PAGES - 1) {
        truncated = true;
        break;
      }
      cursor = res.cursor;
    }
  } catch (err) {
    scanError = err instanceof Error ? err.message : String(err);
  }

  return {
    muxedEvents,
    scanWindow: {
      startLedger,
      latestLedger: effectiveLatestLedger,
      oldestLedger: effectiveOldestLedger,
      scannedContracts: contractIds,
      scanError,
      pagesFetched,
      truncated,
    },
  };
}

export function computeInvoiceScanStartLedger({
  latestLedger,
  retentionFloor,
  earliestOpenInvoiceCreatedLedger,
  allCreatedLedgers = [],
  defaultWindowLedgers = 10_000,
}) {
  const defaultRecentStart = Math.max(1, latestLedger - defaultWindowLedgers);
  const candidates = [defaultRecentStart];
  if (
    typeof earliestOpenInvoiceCreatedLedger === "number" &&
    earliestOpenInvoiceCreatedLedger > 0
  ) {
    candidates.push(earliestOpenInvoiceCreatedLedger);
  }
  const validAllCreated = allCreatedLedgers.filter(
    (l) => typeof l === "number" && l > 0
  );
  if (validAllCreated.length > 0) {
    candidates.push(Math.min(...validAllCreated));
  }
  const desiredStartLedger = Math.min(...candidates);
  return Math.min(
    latestLedger,
    Math.max(desiredStartLedger, retentionFloor ?? 1, 1)
  );
}

/**
 * Filters and selects CAP-84 muxed transfer events for a single invoice.
 * Enforces strict same-asset matching and post-creation ledger filtering, and
 * anchors `qualifyingMuxedEvent`, `latestMuxedEvent`, and `paymentLedger` to
 * the SAME validated settlement transfer once satisfied.
 */
export function matchInvoiceMuxedEvents(inv, allEventsForMuxedId = []) {
  const expectedAsset = String(inv?.asset ?? "");
  const expectedAmountRaw = BigInt(
    inv?.expectedAmountRaw ?? inv?.expected_amount ?? 0
  );
  const createdLedger = Number(inv?.createdLedger ?? inv?.created_ledger ?? 0);
  const status = normalizeEnumTag(inv?.status);

  const matchingEvents = (
    Array.isArray(allEventsForMuxedId) ? allEventsForMuxedId : []
  ).filter((ev) => {
    if (!ev) return false;
    if (String(ev.contractId ?? "") !== expectedAsset) return false;
    const evLedger = Number(ev.ledger ?? 0);
    if (createdLedger > 0 && (!Number.isFinite(evLedger) || evLedger < createdLedger)) {
      return false;
    }
    return true;
  });

  const matchingSufficientEvent =
    matchingEvents.find((ev) => BigInt(ev.amountRaw ?? 0) >= expectedAmountRaw) ??
    null;

  const qualifyingMuxedEvent = matchingSufficientEvent;
  const latestMuxedEvent =
    qualifyingMuxedEvent ??
    (matchingEvents.length > 0
      ? matchingEvents[matchingEvents.length - 1]
      : null);
  const paymentLedger =
    (qualifyingMuxedEvent ?? latestMuxedEvent)?.ledger ?? null;

  const reconciledOnChain = status === "Paid";
  const detectedOnChain = matchingEvents.length > 0;
  const readyForReconciliation =
    status === "Open" && Boolean(qualifyingMuxedEvent);

  let reconciliationState = "awaiting_payment";
  if (reconciledOnChain) {
    reconciliationState = "reconciled";
  } else if (status === "Cancelled") {
    reconciliationState = "cancelled";
  } else if (readyForReconciliation) {
    reconciliationState = "ready_to_reconcile";
  } else if (detectedOnChain) {
    reconciliationState = "underpaid_detected";
  }

  return {
    matchingEvents,
    matchingSufficientEvent,
    qualifyingMuxedEvent,
    latestMuxedEvent,
    paymentLedger,
    reconciledOnChain,
    detectedOnChain,
    readyForReconciliation,
    reconciliationState,
  };
}

export async function getInvoicesWithLiveMuxedEvents(
  owner,
  {
    getNetworkState = getLatestNetworkState,
    readView = readContractView,
    scanEvents = scanLiveMuxedTransferEvents,
  } = {}
) {
  if (!isValidStellarAddress(owner)) {
    const err = new Error(
      `Invalid invoice owner address "${owner}": expected C... or G...`
    );
    err.statusCode = 400;
    err.code = "INVALID_ADDRESS";
    throw err;
  }

  const network = await getNetworkState();

  // Step 1: Read owner's invoice IDs and full on-chain records first so we know
  // the exact earliest open invoice created_ledger across the full RPC retention window.
  const invoiceIdsRaw = await readView(
    config.invoiceRouterId,
    "list_owner_invoices",
    [Address.fromString(owner).toScVal()]
  );

  const invoiceIds = (Array.isArray(invoiceIdsRaw) ? invoiceIdsRaw : []).map(
    (id) => BigInt(id)
  );

  const invoiceFetchResults = await Promise.all(
    invoiceIds.map(async (invoiceId) => {
      const idStr = invoiceId.toString();
      const idScVal = xdr.ScVal.scvU64(xdr.Uint64.fromString(idStr));

      const [invRes, receiptRes, muxedRes] = await Promise.allSettled([
        readView(config.invoiceRouterId, "get_invoice", [idScVal]),
        readView(config.invoiceRouterId, "get_receipt", [idScVal]),
        readView(config.invoiceRouterId, "get_muxed_strkey", [idScVal]),
      ]);

      const inv = invRes.status === "fulfilled" ? invRes.value : null;
      if (!inv) {
        return { ok: false, invoiceIdStr: idStr };
      }

      return {
        ok: true,
        row: {
          invoiceId,
          inv,
          status: normalizeEnumTag(inv.status),
          createdLedger: Number(inv.created_ledger ?? 0),
          receiptRaw: receiptRes.status === "fulfilled" ? receiptRes.value : null,
          muxedStrkey:
            muxedRes.status === "fulfilled" ? String(muxedRes.value ?? "") : "",
        },
      };
    })
  );

  const failedInvoiceIds = [];
  const rawInvoiceRows = [];
  for (const res of invoiceFetchResults) {
    if (res.ok) {
      rawInvoiceRows.push(res.row);
    } else {
      failedInvoiceIds.push(res.invoiceIdStr);
    }
  }

  const openCreatedLedgers = rawInvoiceRows
    .filter((row) => row.status === "Open" && row.createdLedger > 0)
    .map((row) => row.createdLedger);
  const earliestOpenInvoiceCreatedLedger =
    openCreatedLedgers.length > 0 ? Math.min(...openCreatedLedgers) : null;

  const allCreatedLedgers = rawInvoiceRows
    .filter((row) => row.createdLedger > 0)
    .map((row) => row.createdLedger);
  const retentionFloor =
    network.oldestLedger != null
      ? network.oldestLedger
      : network.ledgerRetentionWindow != null
        ? Math.max(1, network.sequence - network.ledgerRetentionWindow + 1)
        : 1;

  const scanStartLedger = computeInvoiceScanStartLedger({
    latestLedger: network.sequence,
    retentionFloor,
    earliestOpenInvoiceCreatedLedger,
    allCreatedLedgers,
  });

  // Step 2: Scan live SAC CAP-84 muxed transfer events across the full needed window
  const eventScan = await scanEvents(owner, network, {
    startLedger: scanStartLedger,
  });

  // Index detected muxed events by to_muxed_id (= invoice_id)
  const eventsByMuxedId = new Map();
  for (const ev of eventScan.muxedEvents) {
    const list = eventsByMuxedId.get(ev.toMuxedId) ?? [];
    list.push(ev);
    eventsByMuxedId.set(ev.toMuxedId, list);
  }

  const knownInvoiceIdSet = new Set(invoiceIds.map((id) => id.toString()));
  const effectiveScanStart = eventScan.scanWindow.startLedger;

  const validInvoices = rawInvoiceRows.map(
    ({ invoiceId, inv, status, createdLedger, receiptRaw, muxedStrkey }) => {
      const assetMeta = assetMetaFromSac(String(inv.asset));
      const expectedAmountRaw = BigInt(inv.expected_amount ?? 0);
      const paidAmountRaw = BigInt(inv.paid_amount ?? 0);
      const idStr = invoiceId.toString();

      const {
        matchingEvents,
        matchingSufficientEvent,
        qualifyingMuxedEvent,
        latestMuxedEvent,
        paymentLedger,
        reconciledOnChain,
        detectedOnChain,
        readyForReconciliation,
        reconciliationState,
      } = matchInvoiceMuxedEvents(
        {
          asset: inv.asset,
          expectedAmountRaw,
          createdLedger,
          status,
        },
        eventsByMuxedId.get(idStr) ?? []
      );

      const receipt = receiptRaw
        ? {
            invoiceId: BigInt(receiptRaw.invoice_id ?? invoiceId).toString(),
            payer: String(receiptRaw.payer ?? ""),
            recipient: String(receiptRaw.recipient ?? ""),
            asset: String(receiptRaw.asset ?? ""),
            amountRaw: BigInt(receiptRaw.amount ?? 0).toString(),
            amountFormatted: formatUnits(
              BigInt(receiptRaw.amount ?? 0),
              assetMeta.decimals
            ),
            amount: Number(BigInt(receiptRaw.amount ?? 0)) / 10 ** assetMeta.decimals,
            ledger: Number(receiptRaw.ledger ?? 0),
            timestamp: Number(receiptRaw.timestamp ?? 0),
            txRef: receiptRaw.tx_ref ? toHexString(receiptRaw.tx_ref) : null,
            txRefExplorerUrl: receiptRaw.tx_ref
              ? txExplorerUrl(toHexString(receiptRaw.tx_ref))
              : null,
          }
        : null;

      const olderThanScanWindow = Boolean(
        createdLedger > 0 && createdLedger < effectiveScanStart
      );

      return {
        id: idStr,
        owner: String(inv.owner),
        label: String(inv.label ?? ""),
        memoNote: String(inv.memo_note ?? ""),
        asset: String(inv.asset),
        assetSymbol: assetMeta.symbol,
        assetIssuer: assetMeta.issuer,
        expectedAmountRaw: expectedAmountRaw.toString(),
        expectedAmountFormatted: formatUnits(
          expectedAmountRaw,
          assetMeta.decimals
        ),
        expectedAmount: Number(expectedAmountRaw) / 10 ** assetMeta.decimals,
        paidAmountRaw: paidAmountRaw.toString(),
        paidAmountFormatted: formatUnits(paidAmountRaw, assetMeta.decimals),
        paidAmount: Number(paidAmountRaw) / 10 ** assetMeta.decimals,
        status,
        createdLedger,
        createdTs: Number(inv.created_ts ?? 0),
        expiresAt: Number(inv.expires_at ?? 0),
        payer: inv.payer ? String(inv.payer) : null,
        paidLedger: inv.paid_ledger != null ? Number(inv.paid_ledger) : null,
        paymentLedger,
        reconciledLedger:
          receipt?.ledger ??
          (status === "Paid" && inv.paid_ledger != null
            ? Number(inv.paid_ledger)
            : null),
        muxedAddress: muxedStrkey,
        sep7Uri: muxedStrkey
          ? buildSep7PaymentUri({
              muxedAddress: muxedStrkey,
              expectedAmountRaw,
              assetMeta,
              label: String(inv.label ?? ""),
            })
          : null,
        receipt,
        reconciledOnChain,
        detectedOnChain,
        readyForReconciliation,
        reconciliationState,
        olderThanScanWindow,
        detectedMuxedEvents: matchingEvents,
        qualifyingMuxedEvent,
        latestMuxedEvent,
        reconcileSuggestion: readyForReconciliation
          ? {
              contractId: config.invoiceRouterId,
              function: "record_muxed_settlement",
              args: {
                owner: String(inv.owner),
                invoiceId: idStr,
                payer: matchingSufficientEvent.from,
                paidAmountRaw: matchingSufficientEvent.amountRaw,
                txHashRef: matchingSufficientEvent.txHash,
              },
            }
          : null,
      };
    }
  );

  const unmatchedMuxedEvents = eventScan.muxedEvents.filter(
    (ev) => !knownInvoiceIdSet.has(ev.toMuxedId)
  );

  const hasOpenInvoiceOlderThanScanWindow = validInvoices.some(
    (inv) => inv.status === "Open" && inv.olderThanScanWindow
  );
  const coversAllOpenInvoices =
    !eventScan.scanWindow.scanError &&
    !eventScan.scanWindow.truncated &&
    !hasOpenInvoiceOlderThanScanWindow;
  const incompleteReason = eventScan.scanWindow.scanError
    ? "scan_error"
    : eventScan.scanWindow.truncated
      ? "truncated"
      : hasOpenInvoiceOlderThanScanWindow
        ? "older_than_retention"
        : null;

  // Strictly mutually exclusive status buckets that ALWAYS sum to totalInvoices:
  // awaitingPaymentCount + readyToReconcileCount + paidCount + cancelledCount === totalInvoices
  const paidCount = validInvoices.filter((i) => i.status === "Paid").length;
  const readyToReconcileCount = validInvoices.filter(
    (i) => i.status === "Open" && i.readyForReconciliation
  ).length;
  const awaitingPaymentCount = validInvoices.filter(
    (i) => i.status === "Open" && !i.readyForReconciliation
  ).length;
  const cancelledCount = validInvoices.filter(
    (i) => i.status === "Cancelled"
  ).length;

  return {
    ledger: network.sequence,
    data: {
      owner,
      invoiceRouterId: config.invoiceRouterId,
      invoiceRouterExplorerUrl: contractExplorerUrl(config.invoiceRouterId),
      totalInvoices: validInvoices.length,
      totalOnChainInvoiceIds: invoiceIds.length,
      failedInvoiceIds,
      failedInvoiceReadsCount: failedInvoiceIds.length,
      partialInvoiceRead: failedInvoiceIds.length > 0,
      openCount: awaitingPaymentCount,
      awaitingPaymentCount,
      paidCount,
      readyToReconcileCount,
      cancelledCount,
      invoices: validInvoices,
      detectedMuxedEventsCount: eventScan.muxedEvents.length,
      unmatchedMuxedEvents,
      scanWindow: {
        ...eventScan.scanWindow,
        earliestOpenInvoiceCreatedLedger,
        coversAllOpenInvoices,
        incompleteReason,
      },
    },
  };
}

// ============================================================================
// 4. Live 3-Oracle & AMM Pool Inspector (`GET /api/oracles`)
// ============================================================================

async function inspectSingleOracleAsset(symbol, assetSac) {
  const raw = await readContractView(config.oracleGuardId, "inspect_asset", [
    Address.fromString(assetSac).toScVal(),
  ]);

  const decimals = Number(raw.decimals ?? 14);
  const medianRaw = BigInt(raw.median_price ?? 0);
  const failureReasonCode = Number(raw.failure_reason ?? 0);

  const readings = (raw.readings ?? []).map((r) => {
    const sourceKindCode = Number(r.source_kind ?? 0);
    const statusCode = Number(r.status ?? 0);
    const sourceDecimals = Number(r.source_decimals ?? 14);
    const rawPrice = BigInt(r.raw_price ?? 0);
    const normalizedPrice = BigInt(r.normalized_price ?? 0);
    const contract = String(r.contract ?? "");

    return {
      provider: oracleProviderLabel(contract, sourceKindCode),
      sourceKind: SOURCE_KIND_MAP[sourceKindCode] ?? `Unknown(${sourceKindCode})`,
      sourceKindCode,
      contract,
      contractExplorerUrl: contractExplorerUrl(contract),
      rawPrice: rawPrice.toString(),
      sourceDecimals,
      rawPriceFormatted: formatUnits(rawPrice, sourceDecimals),
      normalizedPrice: normalizedPrice.toString(),
      normalizedPriceUsd: Number(normalizedPrice) / 10 ** decimals,
      timestamp: Number(r.timestamp ?? 0),
      ageSecs: Number(r.age_secs ?? 0),
      status: SOURCE_STATUS_MAP[statusCode] ?? `Unknown(${statusCode})`,
      statusCode,
      passed: statusCode === 0,
    };
  });

  return {
    symbol,
    asset: assetSac,
    configured: Boolean(raw.configured),
    healthy: Boolean(raw.healthy),
    failureReason:
      FAILURE_REASON_MAP[failureReasonCode] ?? `Unknown(${failureReasonCode})`,
    failureReasonCode,
    decimals,
    medianPriceRaw: medianRaw.toString(),
    medianPriceUsd: Number(medianRaw) / 10 ** decimals,
    validSources: Number(raw.valid_sources ?? 0),
    minSources: Number(raw.min_sources ?? 0),
    totalSources: Number(raw.total_sources ?? 0),
    spreadBps: Number(raw.spread_bps ?? 0),
    maxDeviationBps: Number(raw.max_deviation_bps ?? 0),
    maxAgeSecs: Number(raw.max_age_secs ?? 0),
    ledgerTimestamp: Number(raw.ledger_timestamp ?? 0),
    readings,
  };
}

function parseDecimalToStroops(rawInput, fieldName = "amountUsdc") {
  const text = String(rawInput ?? "").trim();
  if (!/^\d+(\.\d{1,7})?$/.test(text)) {
    const err = new Error(
      `Invalid ${fieldName} "${text}": expected positive decimal with up to 7 decimal places`
    );
    err.statusCode = 400;
    err.code = "INVALID_AMOUNT";
    throw err;
  }
  const [whole, frac = ""] = text.split(".");
  const stroops = BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
  if (stroops <= 0n || stroops > 1_000_000_000n * 10_000_000n) {
    const err = new Error(
      `Invalid ${fieldName} "${text}": must be > 0 and <= 1000000000`
    );
    err.statusCode = 400;
    err.code = "INVALID_AMOUNT";
    throw err;
  }
  return { stroops, normalized: text };
}

function parseSlippageBps(rawInput, defaultBps = 250) {
  if (rawInput === undefined || rawInput === null || String(rawInput).trim() === "") {
    return defaultBps;
  }
  const text = String(rawInput).trim();
  if (!/^\d+$/.test(text)) {
    const err = new Error(
      `Invalid slippageBps "${text}": expected integer between 1 and 5000`
    );
    err.statusCode = 400;
    err.code = "INVALID_SLIPPAGE_BPS";
    throw err;
  }
  const parsed = Number.parseInt(text, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5000) {
    const err = new Error(
      `Invalid slippageBps "${text}": must be between 1 and 5000 bps`
    );
    err.statusCode = 400;
    err.code = "INVALID_SLIPPAGE_BPS";
    throw err;
  }
  return parsed;
}

export function computeSoroswapV1AmountOut(amountInRaw, reserveInRaw, reserveOutRaw) {
  if (amountInRaw <= 0n || reserveInRaw <= 0n || reserveOutRaw <= 0n) {
    return 0n;
  }
  // Soroswap get_amount_out subtracts ceil(3 * input / 1000) before pricing.
  // For positive amounts the remainder is floor(997 * input / 1000).
  const amountInWithFee = (amountInRaw * 997n) / 1000n;
  const numerator = amountInWithFee * reserveOutRaw;
  const denominator = reserveInRaw + amountInWithFee;
  return denominator > 0n ? numerator / denominator : 0n;
}

export function computeOracleFairAndMinOut(amountInRaw, priceIn, priceOut, slippageBps) {
  if (amountInRaw <= 0n || priceIn <= 0n || priceOut <= 0n) {
    return { fairOut: 0n, minOut: 0n };
  }
  const fairOut = (amountInRaw * priceIn) / priceOut;
  const minOut = (fairOut * BigInt(10_000 - slippageBps)) / 10_000n;
  return { fairOut, minOut };
}

function computeMaxUsdcForSlippage(
  reserveUsdc,
  reserveEurc,
  priceIn,
  priceOut,
  slippageBps
) {
  if (
    reserveUsdc <= 0n ||
    reserveEurc <= 0n ||
    priceIn <= 0n ||
    priceOut <= 0n ||
    slippageBps <= 0 ||
    slippageBps >= 10_000
  ) {
    return 0n;
  }

  const lhsBound =
    (997n * reserveEurc * priceOut * 10_000n) /
    (priceIn * BigInt(10_000 - slippageBps));
  const baseDen = reserveUsdc * 1000n;
  if (lhsBound <= baseDen) {
    return 0n;
  }
  let maxIn = (lhsBound - baseDen) / 997n;
  if (maxIn <= 0n) {
    return 0n;
  }

  const passes = (dx) => {
    if (dx <= 0n) return false;
    const out = computeSoroswapV1AmountOut(dx, reserveUsdc, reserveEurc);
    const { minOut } = computeOracleFairAndMinOut(
      dx,
      priceIn,
      priceOut,
      slippageBps
    );
    return minOut > 0n && out >= minOut;
  };

  let steps = 0;
  while (maxIn > 0n && !passes(maxIn) && steps < 16) {
    maxIn -= 1n;
    steps += 1;
  }
  while (passes(maxIn + 1n) && steps < 32) {
    maxIn += 1n;
    steps += 1;
  }
  return passes(maxIn) ? maxIn : 0n;
}

async function inspectSoroswapPool({
  label,
  role,
  pairId,
  routerId,
  defiRouterId,
  oracleQuote1Usdc,
  oracleQuote001Usdc250,
  oracleQuote001Usdc500,
  requestedAmountRaw,
  requestedSlippageBps,
  explicitAmountRequested,
}) {
  const pathVec = xdr.ScVal.scvVec([
    Address.fromString(config.usdcSac).toScVal(),
    Address.fromString(config.eurcSac).toScVal(),
  ]);

  const [t0, t1, reserves, q1Res, q001Res] = await Promise.all([
    readContractView(pairId, "token_0"),
    readContractView(pairId, "token_1"),
    readContractView(pairId, "get_reserves"),
    readContractView(routerId, "router_get_amounts_out", [
      nativeToScVal(10_000_000n, { type: "i128" }),
      pathVec,
    ]).catch(() => null),
    readContractView(routerId, "router_get_amounts_out", [
      nativeToScVal(100_000n, { type: "i128" }),
      pathVec,
    ]).catch(() => null),
  ]);

  const r0 = BigInt(reserves[0]);
  const r1 = BigInt(reserves[1]);
  const token0 = String(t0);
  const token1 = String(t1);

  const reserveUsdc = token0 === config.usdcSac ? r0 : r1;
  const reserveEurc = token0 === config.eurcSac ? r0 : r1;

  const priceIn = BigInt(oracleQuote1Usdc.price_in);
  const priceOut = BigInt(oracleQuote1Usdc.price_out);

  const spotEurcPerUsdc =
    reserveUsdc > 0n ? Number(reserveEurc) / Number(reserveUsdc) : 0;
  const oracleFairRate = Number(BigInt(oracleQuote1Usdc.fair_out)) / 1e7;
  const oracleMin250Rate =
    Number(BigInt(oracleQuote1Usdc.min_acceptable_out)) / 1e7;

  const spotDeviationBps =
    oracleFairRate > 0
      ? Math.round(
          ((spotEurcPerUsdc - oracleFairRate) / oracleFairRate) * 10_000
        )
      : 0;
  const absSpotDeviationBps = Math.abs(spotDeviationBps);

  const quote1Out = q1Res ? BigInt(q1Res[q1Res.length - 1]) : 0n;
  const quote001Out = q001Res ? BigInt(q001Res[q001Res.length - 1]) : 0n;

  const fairOut001 = BigInt(oracleQuote001Usdc250.fair_out);
  const minOut001At250 = BigInt(oracleQuote001Usdc250.min_acceptable_out);
  const minOut001At500 = BigInt(oracleQuote001Usdc500.min_acceptable_out);

  const quote1Passes250Bps =
    quote1Out >= BigInt(oracleQuote1Usdc.min_acceptable_out);
  const quote001Passes250Bps = quote001Out >= minOut001At250;
  const quote001Passes500Bps = quote001Out >= minOut001At500;
  const spotAlignedAt250Bps = spotEurcPerUsdc >= oracleMin250Rate;
  const effectiveDeviation001Bps =
    fairOut001 > 0n
      ? Number(((quote001Out - fairOut001) * 10_000n) / fairOut001)
      : -10_000;

  // Dynamic exact Soroswap v1 constant-product quote for requestedAmountRaw
  const reqOutRaw = computeSoroswapV1AmountOut(
    requestedAmountRaw,
    reserveUsdc,
    reserveEurc
  );
  const { fairOut: reqFairOut, minOut: reqMinOut } = computeOracleFairAndMinOut(
    requestedAmountRaw,
    priceIn,
    priceOut,
    requestedSlippageBps
  );
  const { minOut: reqMinOut250 } = computeOracleFairAndMinOut(
    requestedAmountRaw,
    priceIn,
    priceOut,
    250
  );
  const { minOut: reqMinOut500 } = computeOracleFairAndMinOut(
    requestedAmountRaw,
    priceIn,
    priceOut,
    500
  );

  const reqAmountInWithFee = (requestedAmountRaw * 997n) / 1000n;
  const reqPriceImpactBps =
    reserveUsdc > 0n
      ? Number(
          (reqAmountInWithFee * 10_000n) /
            (reserveUsdc + reqAmountInWithFee)
        )
      : 10_000;
  const reqEffectiveDeviationBps =
    reqFairOut > 0n
      ? Number(((reqOutRaw - reqFairOut) * 10_000n) / reqFairOut)
      : -10_000;
  const reqEffectiveRate =
    requestedAmountRaw > 0n
      ? Number((reqOutRaw * 10_000_000n) / requestedAmountRaw) / 1e7
      : 0;
  const reqPassesAt250Bps =
    reqOutRaw > 0n && reqMinOut250 > 0n && reqOutRaw >= reqMinOut250;
  const reqPassesAt500Bps =
    reqOutRaw > 0n && reqMinOut500 > 0n && reqOutRaw >= reqMinOut500;
  const reqPassesAtRequestedSlippage =
    reqOutRaw > 0n && reqMinOut > 0n && reqOutRaw >= reqMinOut;

  // Exact live pool capacity limits at 250 bps and 500 bps vs live 3-oracle fair rate
  const maxUsdcAt250Raw = computeMaxUsdcForSlippage(
    reserveUsdc,
    reserveEurc,
    priceIn,
    priceOut,
    250
  );
  const maxUsdcAt500Raw = computeMaxUsdcForSlippage(
    reserveUsdc,
    reserveEurc,
    priceIn,
    priceOut,
    500
  );

  const forRequestedAmount = {
    amountInRaw: requestedAmountRaw.toString(),
    amountInFormatted: formatUnits(requestedAmountRaw, 7),
    amountInUsdc: Number(requestedAmountRaw) / 1e7,
    requestedSlippageBps,
    amountOutRaw: reqOutRaw.toString(),
    amountOutFormatted: formatUnits(reqOutRaw, 7),
    amountOutEurc: Number(reqOutRaw) / 1e7,
    effectiveRateEurcPerUsdc: Number(reqEffectiveRate.toFixed(7)),
    priceImpactBps: reqPriceImpactBps,
    effectiveDeviationBps: reqEffectiveDeviationBps,
    oracleFairOutRaw: reqFairOut.toString(),
    oracleFairOutFormatted: formatUnits(reqFairOut, 7),
    oracleMinOutRaw: reqMinOut.toString(),
    oracleMinOutFormatted: formatUnits(reqMinOut, 7),
    oracleMinOut250BpsRaw: reqMinOut250.toString(),
    oracleMinOut250BpsFormatted: formatUnits(reqMinOut250, 7),
    oracleMinOut500BpsRaw: reqMinOut500.toString(),
    oracleMinOut500BpsFormatted: formatUnits(reqMinOut500, 7),
    passesAt250Bps: reqPassesAt250Bps,
    passesAt500Bps: reqPassesAt500Bps,
    passesAtRequestedSlippage: reqPassesAtRequestedSlippage,
  };

  // Authoritative contract verdict: strictly based on QUOTED OUTPUT (not spot alone!)
  // so UI status and on-chain MeridianDeFiRouter (#7021) NEVER disagree.
  const isSeverelySkewed = absSpotDeviationBps > 5_000;
  const oracleGuardWillApprove = explicitAmountRequested
    ? !isSeverelySkewed && reqPassesAtRequestedSlippage
    : !isSeverelySkewed && (quote001Passes250Bps || quote001Passes500Bps);

  const oracleGuardReason = isSeverelySkewed
    ? `Pool spot rate (${spotEurcPerUsdc.toFixed(6)} EURC/USDC) deviates ${absSpotDeviationBps} bps from live 3-oracle median (${oracleFairRate.toFixed(6)}) — MeridianDeFiRouter refuses fail-closed (#7021 SwapPriceGuardRefused).`
    : explicitAmountRequested
      ? reqPassesAtRequestedSlippage
        ? `Quoted ${formatSep7Amount(requestedAmountRaw, 7)} USDC output (${formatUnits(reqOutRaw, 7)} EURC, ${reqEffectiveDeviationBps} bps vs oracle fair ${formatUnits(reqFairOut, 7)}, price impact ${reqPriceImpactBps} bps) meets the ${requestedSlippageBps} bps OracleGuard floor (${formatUnits(reqMinOut, 7)} EURC).`
        : `Quoted ${formatSep7Amount(requestedAmountRaw, 7)} USDC output (${formatUnits(reqOutRaw, 7)} EURC, ${reqEffectiveDeviationBps} bps including AMM fee & ${reqPriceImpactBps} bps price impact) is below the ${requestedSlippageBps} bps OracleGuard floor (${formatUnits(reqMinOut, 7)} EURC). Live pool capacity: up to ${formatSep7Amount(maxUsdcAt250Raw, 7)} USDC at 250 bps / ${formatSep7Amount(maxUsdcAt500Raw, 7)} USDC at 500 bps — MeridianDeFiRouter will fail closed (#7021).`
      : quote001Passes250Bps
        ? `Quoted 0.01 USDC output (${formatUnits(quote001Out, 7)} EURC, ${effectiveDeviation001Bps} bps vs oracle fair ${formatUnits(fairOut001, 7)}) meets the 250 bps OracleGuard floor (${formatUnits(minOut001At250, 7)} EURC).`
        : quote001Passes500Bps
          ? `Quoted 0.01 USDC output (${formatUnits(quote001Out, 7)} EURC, ${effectiveDeviation001Bps} bps vs oracle fair ${formatUnits(fairOut001, 7)}) meets the 500 bps OracleGuard floor (${formatUnits(minOut001At500, 7)} EURC).`
          : `Quoted 0.01 USDC output (${formatUnits(quote001Out, 7)} EURC, ${effectiveDeviation001Bps} bps including AMM fee & price impact) is below the 500 bps OracleGuard floor (${formatUnits(minOut001At500, 7)} EURC) — MeridianDeFiRouter will fail closed (#7021) until pool liquidity is rebalanced.`;

  return {
    label,
    role,
    pairContractId: pairId,
    pairExplorerUrl: contractExplorerUrl(pairId),
    soroswapRouterId: routerId,
    defiRouterId,
    token0,
    token1,
    reserves: {
      usdcRaw: reserveUsdc.toString(),
      usdcFormatted: formatUnits(reserveUsdc, 7),
      usdc: Number(reserveUsdc) / 1e7,
      eurcRaw: reserveEurc.toString(),
      eurcFormatted: formatUnits(reserveEurc, 7),
      eurc: Number(reserveEurc) / 1e7,
    },
    spotRateEurcPerUsdc: Number(spotEurcPerUsdc.toFixed(7)),
    oracleFairRateEurcPerUsdc: Number(oracleFairRate.toFixed(7)),
    spotDeviationBps,
    absSpotDeviationBps,
    spotAlignedAt250Bps,
    maxUsdcAt250Bps: Number(maxUsdcAt250Raw) / 1e7,
    maxUsdcAt250BpsRaw: maxUsdcAt250Raw.toString(),
    maxUsdcAt250BpsFormatted: formatUnits(maxUsdcAt250Raw, 7),
    maxUsdcAt500Bps: Number(maxUsdcAt500Raw) / 1e7,
    maxUsdcAt500BpsRaw: maxUsdcAt500Raw.toString(),
    maxUsdcAt500BpsFormatted: formatUnits(maxUsdcAt500Raw, 7),
    quotes: {
      for1Usdc: {
        amountInRaw: "10000000",
        amountOutRaw: quote1Out.toString(),
        amountOutFormatted: formatUnits(quote1Out, 7),
        amountOutEurc: Number(quote1Out) / 1e7,
        oracleMinOut250BpsRaw: BigInt(
          oracleQuote1Usdc.min_acceptable_out
        ).toString(),
        passesAt250Bps: quote1Passes250Bps,
      },
      for001Usdc: {
        amountInRaw: "100000",
        amountOutRaw: quote001Out.toString(),
        amountOutFormatted: formatUnits(quote001Out, 7),
        amountOutEurc: Number(quote001Out) / 1e7,
        oracleFairOutFormatted: formatUnits(fairOut001, 7),
        oracleMinOut250BpsRaw: minOut001At250.toString(),
        oracleMinOut250BpsFormatted: formatUnits(minOut001At250, 7),
        oracleMinOut500BpsRaw: minOut001At500.toString(),
        oracleMinOut500BpsFormatted: formatUnits(minOut001At500, 7),
        effectiveDeviationBps: effectiveDeviation001Bps,
        passesAt250Bps: quote001Passes250Bps,
        passesAt500Bps: quote001Passes500Bps,
      },
      forRequestedAmount,
    },
    oracleGuardWillApprove,
    oracleGuardVerdict: oracleGuardWillApprove ? "APPROVED" : "REFUSED",
    oracleGuardReason,
  };
}

export async function getOracleAndPoolState({ amountUsdc, slippageBps } = {}) {
  const explicitAmountRequested =
    amountUsdc !== undefined &&
    amountUsdc !== null &&
    String(amountUsdc).trim() !== "";
  const { stroops: requestedAmountRaw, normalized: requestedAmountStr } =
    parseDecimalToStroops(
      explicitAmountRequested ? amountUsdc : "1.00",
      "amountUsdc"
    );
  const requestedSlippageBps = parseSlippageBps(slippageBps, 250);

  const network = await getLatestNetworkState();

  const [usdc, xlm, eurc, quote1Usdc, quote001Usdc250, quote001Usdc500] =
    await Promise.all([
      inspectSingleOracleAsset("USDC", config.usdcSac),
      inspectSingleOracleAsset("XLM", config.xlmSac),
      inspectSingleOracleAsset("EURC", config.eurcSac),
      readContractView(config.oracleGuardId, "quote_min_out", [
        Address.fromString(config.usdcSac).toScVal(),
        Address.fromString(config.eurcSac).toScVal(),
        nativeToScVal(10_000_000n, { type: "i128" }), // 1.00 USDC
        xdr.ScVal.scvU32(250), // 2.50% max slippage
      ]),
      readContractView(config.oracleGuardId, "quote_min_out", [
        Address.fromString(config.usdcSac).toScVal(),
        Address.fromString(config.eurcSac).toScVal(),
        nativeToScVal(100_000n, { type: "i128" }), // 0.01 USDC
        xdr.ScVal.scvU32(250),
      ]),
      readContractView(config.oracleGuardId, "quote_min_out", [
        Address.fromString(config.usdcSac).toScVal(),
        Address.fromString(config.eurcSac).toScVal(),
        nativeToScVal(100_000n, { type: "i128" }), // 0.01 USDC
        xdr.ScVal.scvU32(500),
      ]),
    ]);

  const [publicSkewedPool, parityPool] = await Promise.all([
    inspectSoroswapPool({
      label: "Public Testnet Soroswap USDC/EURC (Skewed)",
      role: "public_skewed",
      pairId: config.publicUsdcEurcPair,
      routerId: config.soroswapRouter,
      defiRouterId: config.defiRouterId,
      oracleQuote1Usdc: quote1Usdc,
      oracleQuote001Usdc250: quote001Usdc250,
      oracleQuote001Usdc500: quote001Usdc500,
      requestedAmountRaw,
      requestedSlippageBps,
      explicitAmountRequested,
    }),
    inspectSoroswapPool({
      label: "Parity-Seeded Canonical Soroswap USDC/EURC",
      role: "parity_seeded",
      pairId: config.parityUsdcEurcPair,
      routerId: config.paritySoroswapRouter,
      defiRouterId: config.defiRouterParityId,
      oracleQuote1Usdc: quote1Usdc,
      oracleQuote001Usdc250: quote001Usdc250,
      oracleQuote001Usdc500: quote001Usdc500,
      requestedAmountRaw,
      requestedSlippageBps,
      explicitAmountRequested,
    }),
  ]);

  const fairOut1 = BigInt(quote1Usdc.fair_out);
  const minOut1 = BigInt(quote1Usdc.min_acceptable_out);
  const priceIn = BigInt(quote1Usdc.price_in);
  const priceOut = BigInt(quote1Usdc.price_out);

  const { fairOut: reqFairOut, minOut: reqMinOut } = computeOracleFairAndMinOut(
    requestedAmountRaw,
    priceIn,
    priceOut,
    requestedSlippageBps
  );
  const { minOut: reqMinOut250 } = computeOracleFairAndMinOut(
    requestedAmountRaw,
    priceIn,
    priceOut,
    250
  );
  const { minOut: reqMinOut500 } = computeOracleFairAndMinOut(
    requestedAmountRaw,
    priceIn,
    priceOut,
    500
  );

  return {
    ledger: network.sequence,
    data: {
      oracleGuardId: config.oracleGuardId,
      oracleGuardExplorerUrl: contractExplorerUrl(config.oracleGuardId),
      allHealthy: usdc.healthy && xlm.healthy && eurc.healthy,
      assets: {
        USDC: usdc,
        XLM: xlm,
        EURC: eurc,
      },
      swapQuoteUsdcToEurc: {
        amountInRaw: "10000000",
        amountInFormatted: "1.0000000",
        maxSlippageBps: 250,
        fairOutRaw: fairOut1.toString(),
        fairOutFormatted: formatUnits(fairOut1, 7),
        fairOutEurc: Number(fairOut1) / 1e7,
        minAcceptableOutRaw: minOut1.toString(),
        minAcceptableOutFormatted: formatUnits(minOut1, 7),
        minAcceptableOutEurc: Number(minOut1) / 1e7,
        priceInUsd: Number(priceIn) / 1e14,
        priceOutUsd: Number(priceOut) / 1e14,
      },
      requestedQuote: {
        amountUsdc: requestedAmountStr,
        amountInRaw: requestedAmountRaw.toString(),
        slippageBps: requestedSlippageBps,
        fairOutRaw: reqFairOut.toString(),
        fairOutFormatted: formatUnits(reqFairOut, 7),
        fairOutEurc: Number(reqFairOut) / 1e7,
        minAcceptableOutRaw: reqMinOut.toString(),
        minAcceptableOutFormatted: formatUnits(reqMinOut, 7),
        minAcceptableOutEurc: Number(reqMinOut) / 1e7,
        minAcceptableOut250BpsRaw: reqMinOut250.toString(),
        minAcceptableOut250BpsFormatted: formatUnits(reqMinOut250, 7),
        minAcceptableOut500BpsRaw: reqMinOut500.toString(),
        minAcceptableOut500BpsFormatted: formatUnits(reqMinOut500, 7),
      },
      pools: {
        publicSkewed: publicSkewedPool,
        paritySeeded: parityPool,
      },
    },
  };
}

// ============================================================================
// 5. Live Agent Policy & On-Chain Receipts Reader
//    (`GET /api/agents/:smartAccountId/:ruleId`)
// ============================================================================

async function readAgentPolicyLive(
  smartAccountId,
  ruleId,
  currentLedger,
  knownRuleValidUntil = undefined,
  { readView = readContractView } = {}
) {
  const ruleScVal = xdr.ScVal.scvU32(ruleId);
  const saScVal = Address.fromString(smartAccountId).toScVal();

  let policy;
  try {
    policy = await readView(config.agentPolicyId, "get_policy", [
      ruleScVal,
      saScVal,
    ]);
  } catch (err) {
    if (err?.contractErrorCode === 4001) {
      return {
        installed: false,
        smartAccountId,
        ruleId,
        policyContractId: config.agentPolicyId,
        currentLedger,
        errorCode: 4001,
        errorName: "NotInstalled",
      };
    }
    throw err;
  }

  const [spentRawVal, receiptsRawVal, ruleValidUntil] = await Promise.all([
    readView(config.agentPolicyId, "get_spent_in_period", [
      ruleScVal,
      saScVal,
    ]),
    readView(config.agentPolicyId, "get_receipts", [
      ruleScVal,
      saScVal,
    ]),
    knownRuleValidUntil !== undefined
      ? Promise.resolve(knownRuleValidUntil)
      : StrKey.isValidContract(smartAccountId)
        ? readView(smartAccountId, "get_context_rule", [ruleScVal])
            .then((r) => (r?.valid_until != null ? Number(r.valid_until) : null))
            .catch(() => null)
        : Promise.resolve(null),
  ]);

  const assetSac = String(policy.asset);
  const assetMeta = assetMetaFromSac(assetSac);
  const maxPerTxRaw = BigInt(policy.max_per_tx ?? 0);
  const dailyLimitRaw = BigInt(policy.daily_limit ?? 0);
  const spentInPeriodRaw = BigInt(spentRawVal ?? 0);
  const remainingDailyBudgetRaw =
    dailyLimitRaw > spentInPeriodRaw ? dailyLimitRaw - spentInPeriodRaw : 0n;

  const expiryLedger = Number(policy.expiry_ledger ?? 0);
  const periodLedgers = Number(policy.period_ledgers ?? 0);
  const revoked = Boolean(policy.revoked);
  const policyExpired = expiryLedger > 0 && currentLedger > expiryLedger;
  const ruleExpired =
    ruleValidUntil != null && currentLedger > Number(ruleValidUntil);
  const expired = policyExpired || ruleExpired;

  const effectiveExpiryLedger =
    expiryLedger > 0 && ruleValidUntil != null
      ? Math.min(expiryLedger, ruleValidUntil)
      : expiryLedger > 0
        ? expiryLedger
        : ruleValidUntil;

  const ledgersUntilExpiry =
    effectiveExpiryLedger != null && effectiveExpiryLedger > 0
      ? Math.max(effectiveExpiryLedger - currentLedger, 0)
      : null;

  const receipts = (Array.isArray(receiptsRawVal) ? receiptsRawVal : []).map(
    (rcp) => {
      const amtRaw = BigInt(rcp.amount ?? 0);
      return {
        seq: Number(rcp.seq ?? 0),
        recipient: String(rcp.recipient ?? ""),
        recipientExplorerUrl: accountExplorerUrl(String(rcp.recipient ?? "")),
        amountRaw: amtRaw.toString(),
        amountFormatted: formatUnits(amtRaw, assetMeta.decimals),
        amount: Number(amtRaw) / 10 ** assetMeta.decimals,
        ledger: Number(rcp.ledger ?? 0),
        timestamp: Number(rcp.timestamp ?? 0),
      };
    }
  );

  return {
    installed: true,
    smartAccountId,
    ruleId,
    policyContractId: config.agentPolicyId,
    policyExplorerUrl: contractExplorerUrl(config.agentPolicyId),
    asset: assetSac,
    assetSymbol: assetMeta.symbol,
    decimals: assetMeta.decimals,
    maxPerTxRaw: maxPerTxRaw.toString(),
    maxPerTxFormatted: formatUnits(maxPerTxRaw, assetMeta.decimals),
    maxPerTx: Number(maxPerTxRaw) / 10 ** assetMeta.decimals,
    dailyLimitRaw: dailyLimitRaw.toString(),
    dailyLimitFormatted: formatUnits(dailyLimitRaw, assetMeta.decimals),
    dailyLimit: Number(dailyLimitRaw) / 10 ** assetMeta.decimals,
    spentInPeriodRaw: spentInPeriodRaw.toString(),
    spentInPeriodFormatted: formatUnits(spentInPeriodRaw, assetMeta.decimals),
    spentInPeriod: Number(spentInPeriodRaw) / 10 ** assetMeta.decimals,
    remainingDailyBudgetRaw: remainingDailyBudgetRaw.toString(),
    remainingDailyBudgetFormatted: formatUnits(
      remainingDailyBudgetRaw,
      assetMeta.decimals
    ),
    remainingDailyBudget:
      Number(remainingDailyBudgetRaw) / 10 ** assetMeta.decimals,
    periodLedgers,
    allowedMerchants: (policy.allowed_merchants ?? []).map(String),
    expiryLedger,
    ruleValidUntil,
    effectiveExpiryLedger,
    currentLedger,
    ledgersUntilExpiry,
    policyExpired,
    ruleExpired,
    expired,
    revoked,
    active: !revoked && !expired,
    receiptCount: Number(policy.receipt_count ?? receipts.length),
    receipts,
  };
}

export async function getAgentPolicyState(
  smartAccountId,
  ruleIdInput,
  { readView = readContractView, getNetworkState = getLatestNetworkState } = {}
) {
  if (!isValidStellarAddress(smartAccountId)) {
    const err = new Error(
      `Invalid smartAccountId "${smartAccountId}": expected C... or G...`
    );
    err.statusCode = 400;
    err.code = "INVALID_ADDRESS";
    throw err;
  }

  const ruleId = parseRuleIdInput(ruleIdInput);

  const network = await getNetworkState();
  const data = await readAgentPolicyLive(
    smartAccountId,
    ruleId,
    network.sequence,
    undefined,
    { readView }
  );

  return {
    ledger: network.sequence,
    data,
  };
}

// ============================================================================
// 6. Live Proof & Deployment Manifest (`GET /api/proof`)
// ============================================================================

async function readOnChainWasmHashes(contractIds) {
  const result = new Map();
  const validIds = contractIds.filter((id) => isValidContractId(id));
  if (validIds.length === 0) return result;

  try {
    const keys = validIds.map((contractId) =>
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(contractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        })
      )
    );
    const res = await rpcServer.getLedgerEntries(...keys);
    for (const entry of res.entries ?? []) {
      const cd = entry?.val?.contractData;
      const scAddr = cd?.contract;
      const exec = cd?.val?.instance?.executable;
      if (
        scAddr &&
        exec?.type === "contractExecutableWasm" &&
        exec.wasmHash
      ) {
        const cid = Address.fromScAddress(scAddr).toString();
        const hex = Buffer.from(exec.wasmHash.toBytes()).toString("hex");
        result.set(cid, hex);
      }
    }
  } catch {
    // Graceful fallback to local WASM SHA-256 if RPC getLedgerEntries fails
  }
  return result;
}

function readLocalWasmStats(wasmFileName) {
  const fullPath = path.join(WASM_RELEASE_DIR, wasmFileName);
  try {
    if (!fs.existsSync(fullPath)) return null;
    const bytes = fs.readFileSync(fullPath);
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    return {
      wasmFile: wasmFileName,
      wasmBytes: bytes.length,
      localWasmSha256: sha256,
    };
  } catch {
    return null;
  }
}

function loadOptionalExternalProofManifest() {
  const manifestPath = path.join(ROOT_DIR, "proof-manifest.json");
  try {
    if (!fs.existsSync(manifestPath)) return null;
    return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
}

export function evaluateWasmVerification({
  onChainWasmSha256,
  localWasmSha256,
  publishedWasmSha256,
}) {
  const localBuildPresent = Boolean(localWasmSha256);
  const wasmVerifiedOnChain = Boolean(
    onChainWasmSha256 &&
      localWasmSha256 &&
      onChainWasmSha256 === localWasmSha256
  );
  const manifestMatched = Boolean(
    onChainWasmSha256 &&
      publishedWasmSha256 &&
      onChainWasmSha256 === publishedWasmSha256
  );

  let verificationStatus;
  if (!onChainWasmSha256) {
    verificationStatus = "missing_on_chain";
  } else if (localBuildPresent) {
    verificationStatus =
      onChainWasmSha256 === localWasmSha256 ? "matched_local" : "mismatch";
  } else if (publishedWasmSha256) {
    verificationStatus =
      onChainWasmSha256 === publishedWasmSha256 ? "matched_manifest" : "mismatch";
  } else {
    verificationStatus = "not_compared";
  }

  return {
    localBuildPresent,
    publishedWasmSha256: publishedWasmSha256 ?? null,
    manifestMatched,
    wasmVerifiedOnChain,
    verificationStatus,
  };
}

export const PROOF_CACHE_TTL_MS = 15_000;

/**
 * In-memory TTL cache with single-flight coalescing and `?fresh=1` bypass
 * for `/api/proof` snapshots.
 */
export function createProofCache({
  ttlMs = PROOF_CACHE_TTL_MS,
  now = () => Date.now(),
  loader,
}) {
  if (typeof loader !== "function") {
    throw new TypeError("createProofCache requires a loader function");
  }

  let cachedValue = null;
  let cachedAtMs = 0;
  let inFlight = null;

  return {
    async get({ fresh = false } = {}) {
      const currentMs = now();
      if (
        !fresh &&
        cachedValue !== null &&
        currentMs - cachedAtMs < ttlMs
      ) {
        return { value: cachedValue, cacheStatus: "HIT" };
      }

      if (!fresh && inFlight) {
        const value = await inFlight;
        return { value, cacheStatus: "HIT" };
      }

      const fetchPromise = Promise.resolve().then(() => loader());
      if (!fresh) {
        inFlight = fetchPromise;
      }

      try {
        const value = await fetchPromise;
        cachedValue = value;
        cachedAtMs = now();
        return { value, cacheStatus: fresh ? "BYPASS" : "MISS" };
      } finally {
        if (inFlight === fetchPromise) {
          inFlight = null;
        }
      }
    },
    clear() {
      cachedValue = null;
      cachedAtMs = 0;
      inFlight = null;
    },
    stats() {
      return {
        hasValue: cachedValue !== null,
        cachedAtMs,
        ttlMs,
      };
    },
  };
}

async function fetchLiveProofManifest() {
  const network = await getLatestNetworkState();

  const contractSpecs = [
    {
      key: "mldsaVerifier",
      name: "MeridianMlDsaVerifier",
      contractId: config.mldsaVerifierId,
      registryName: "unverified/meridian-mldsa-verifier",
      wasmFile: "meridian_mldsa_verifier.wasm",
      role: "Protocol 30 CAP-87 ML-DSA-65 Post-Quantum Recovery Verifier (OZ v0.8.0 Verifier ABI)",
    },
    {
      key: "agentPolicy",
      name: "MeridianAgentPolicy",
      contractId: config.agentPolicyId,
      registryName: "unverified/meridian-agent-policy",
      wasmFile: "meridian_agent_policy.wasm",
      role: "x402-Compatible Zero-Event Agent Spending & Merchant Policy (OZ v0.8.0 Policy ABI)",
    },
    {
      key: "invoiceRouter",
      name: "InvoiceRouter",
      contractId: config.invoiceRouterId,
      registryName: "unverified/meridian-invoice-router",
      wasmFile: "meridian_invoice_router.wasm",
      role: "Protocol 30 CAP-84 W... Muxed Invoice Registry & Atomic/Reconciled Payment Router",
    },
    {
      key: "oracleGuard",
      name: "OracleGuard",
      contractId: config.oracleGuardId,
      registryName: "unverified/meridian-oracle-guard",
      wasmFile: "meridian_oracle_guard.wasm",
      role: "Fail-Closed 3-Oracle Median & Spread Guard (Reflector CEX/FX + RedStone + Chainlink)",
    },
    {
      key: "defiRouter",
      name: "MeridianDeFiRouter",
      contractId: config.defiRouterId,
      registryName: "unverified/meridian-defi-router",
      wasmFile: "meridian_defi_router.wasm",
      role: "Zero-Admin XOXNO Circle-USDC Yield Buffer & Oracle-Guarded Soroswap Swap-and-Pay Router",
    },
  ];

  const allContractIdsToVerify = [
    ...contractSpecs.map((s) => s.contractId),
    ...(config.defiRouterParityId ? [config.defiRouterParityId] : []),
  ];
  const onChainHashes = await readOnChainWasmHashes(allContractIdsToVerify);

  const externalManifest = loadOptionalExternalProofManifest();
  const baseProofs = externalManifest?.verifiedProofs ?? VERIFIED_PHASE_PROOFS;

  const contracts = contractSpecs.map((spec) => {
    const local = readLocalWasmStats(spec.wasmFile);
    const onChainWasmSha256 = onChainHashes.get(spec.contractId) ?? null;
    const localWasmSha256 = local?.localWasmSha256 ?? null;
    const publishedWasmSha256 =
      externalManifest?.publishedWasmSha256?.[spec.key] ??
      PUBLISHED_RELEASE_WASM_SHA256[spec.key] ??
      null;
    const wasmSha256 = onChainWasmSha256 ?? localWasmSha256 ?? null;
    const verification = evaluateWasmVerification({
      onChainWasmSha256,
      localWasmSha256,
      publishedWasmSha256,
    });

    return {
      ...spec,
      explorerUrl: contractExplorerUrl(spec.contractId),
      registryContractId: STELLAR_REGISTRY_TESTNET,
      wasmBytes: local?.wasmBytes ?? null,
      wasmSha256,
      onChainWasmSha256,
      localWasmSha256,
      ...verification,
    };
  });

  const parityOnChainWasmHash = config.defiRouterParityId
    ? onChainHashes.get(config.defiRouterParityId) ?? null
    : null;
  const parityLocal = config.defiRouterParityId
    ? readLocalWasmStats("meridian_defi_router.wasm")
    : null;
  const parityVerification = config.defiRouterParityId
    ? evaluateWasmVerification({
        onChainWasmSha256: parityOnChainWasmHash,
        localWasmSha256: parityLocal?.localWasmSha256 ?? null,
        publishedWasmSha256:
          externalManifest?.publishedWasmSha256?.parityDeFiRouter ??
          PUBLISHED_RELEASE_WASM_SHA256.parityDeFiRouter ??
          null,
      })
    : null;

  const enrichProofGroup = (group) => ({
    ...group,
    smartAccountExplorerUrl: group.smartAccountId
      ? contractExplorerUrl(group.smartAccountId)
      : null,
    transactions: (group.transactions ?? []).map((t) => ({
      ...t,
      explorerUrl: txExplorerUrl(t.txHash),
    })),
  });

  const verifiedProofs = Object.fromEntries(
    Object.entries(baseProofs).map(([phaseKey, group]) => [
      phaseKey,
      enrichProofGroup(group),
    ])
  );

  return {
    ledger: network.sequence,
    data: {
      network: {
        name: config.network,
        passphrase: config.networkPassphrase,
        sorobanRpcUrl: config.sorobanRpcUrl,
        horizonUrl: config.horizonUrl,
        latestLedger: network.sequence,
        oldestLedger: network.oldestLedger,
        protocolVersion: network.protocolVersion,
        closeTime: network.closeTime,
      },
      sep58: externalManifest?.sep58 ?? SEP58_ARCHIVE_INFO,
      stellarRegistry: {
        contractId: STELLAR_REGISTRY_TESTNET,
        explorerUrl: contractExplorerUrl(STELLAR_REGISTRY_TESTNET),
        namespace: "unverified",
      },
      contracts,
      parityDeFiRouter: config.defiRouterParityId
        ? {
            name: "MeridianDeFiRouter (Parity Pool Instance)",
            contractId: config.defiRouterParityId,
            explorerUrl: contractExplorerUrl(config.defiRouterParityId),
            onChainWasmSha256: parityOnChainWasmHash,
            localWasmSha256: parityLocal?.localWasmSha256 ?? null,
            ...parityVerification,
            soroswapRouterId: config.paritySoroswapRouter,
            usdcEurcPairId: config.parityUsdcEurcPair,
          }
        : null,
      openZeppelin: {
        version: "0.8.0",
        smartAccountWasmHash: config.ozSmartAccountWasmHash,
        webauthnVerifier: {
          contractId: config.ozWebauthnVerifier,
          explorerUrl: contractExplorerUrl(config.ozWebauthnVerifier),
        },
        ed25519Verifier: {
          contractId: config.ozEd25519Verifier,
          explorerUrl: contractExplorerUrl(config.ozEd25519Verifier),
        },
      },
      externalProtocols: {
        assets: {
          USDC: {
            sac: config.usdcSac,
            issuer: config.usdcIssuer,
            explorerUrl: contractExplorerUrl(config.usdcSac),
          },
          EURC: {
            sac: config.eurcSac,
            issuer: config.eurcIssuer,
            explorerUrl: contractExplorerUrl(config.eurcSac),
          },
          XLM: {
            sac: config.xlmSac,
            explorerUrl: contractExplorerUrl(config.xlmSac),
          },
        },
        oracles: {
          reflectorCex: {
            contractId: config.reflectorCexOracle,
            explorerUrl: contractExplorerUrl(config.reflectorCexOracle),
          },
          reflectorFx: {
            contractId: config.reflectorFxOracle,
            explorerUrl: contractExplorerUrl(config.reflectorFxOracle),
          },
          redStone: {
            contractId: config.redstoneOracle,
            explorerUrl: contractExplorerUrl(config.redstoneOracle),
          },
          chainlinkProxy: {
            contractId: config.chainlinkProxy,
            explorerUrl: contractExplorerUrl(config.chainlinkProxy),
          },
        },
        defi: {
          xoxnoController: {
            contractId: config.xoxnoController,
            explorerUrl: contractExplorerUrl(config.xoxnoController),
          },
          xoxnoPositionNft: {
            contractId: config.xoxnoPositionNft,
            explorerUrl: contractExplorerUrl(config.xoxnoPositionNft),
          },
          soroswapRouter: {
            contractId: config.soroswapRouter,
            explorerUrl: contractExplorerUrl(config.soroswapRouter),
          },
          publicUsdcEurcPair: {
            contractId: config.publicUsdcEurcPair,
            explorerUrl: contractExplorerUrl(config.publicUsdcEurcPair),
          },
          paritySoroswapRouter: {
            contractId: config.paritySoroswapRouter,
            explorerUrl: contractExplorerUrl(config.paritySoroswapRouter),
          },
          parityUsdcEurcPair: {
            contractId: config.parityUsdcEurcPair,
            explorerUrl: contractExplorerUrl(config.parityUsdcEurcPair),
          },
        },
      },
      verifiedProofs,
    },
  };
}

const proofSnapshotCache = createProofCache({
  ttlMs: PROOF_CACHE_TTL_MS,
  loader: fetchLiveProofManifest,
});

export function clearProofCache() {
  proofSnapshotCache.clear();
}

export async function getProofManifest({ fresh = false } = {}) {
  const { value, cacheStatus } = await proofSnapshotCache.get({ fresh });
  return {
    ...value,
    cacheStatus,
  };
}

export const getProofSnapshot = getProofManifest;
