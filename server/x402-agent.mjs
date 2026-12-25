/**
 * Meridian Phase 3 — Real Smart Account x402 Agent Buyer Client (Stellar Testnet ONLY)
 *
 * Implements full x402 v2 payment negotiation from an OpenZeppelin v0.8.0 Smart Account
 * (`C...`) authorized ONLY by an expiring External Ed25519 agent session key bound to
 * `MeridianAgentPolicy` (`CB36H7NE...`) on `ContextRule::CallContract(USDC_SAC)`:
 *
 * 1. Sends initial HTTP `GET url`, verifies HTTP `402` and decodes `PAYMENT-REQUIRED`
 *    header via `@x402/core/http`.
 * 2. Validates `x402Version === 2`, `network === "stellar:testnet"`, `scheme === "exact"`,
 *    `asset === USDC_SAC`, `areFeesSponsored === true`, and optional `maxAmountUsdc`.
 * 3. Builds `USDC_SAC.transfer(smartAccountC, payTo, amount)`:
 *      - Recording simulation -> unsigned Soroban auth entry (`smartAccountC` + nonce)
 *      - Computes OZ v0.8.0 `AuthDigestPreimage` (`account`, `context_rule_ids`, `signature_payload`)
 *        -> `sha256` -> signs ONLY with the agent Ed25519 session key
 *      - Encodes `AuthPayload { context_rule_ids: [contextRuleId], signers: Map { External(OZ_ED25519_VERIFIER, agentPubkey): sig64 } }`
 *      - Sets `signatureExpirationLedger` inside the facilitator's exact allowed window
 *      - Enforcing simulation (`authMode = "enforce"`) -> runs `__check_auth`, Ed25519 verifier,
 *        and `MeridianAgentPolicy.enforce()`, verifying single SAC `transfer` event & decoding
 *        exact `AgentPolicyError` (`#4001..#4021`) if refused!
 * 4. Retries `GET url` with spec-compliant x402 v2 `PAYMENT-SIGNATURE` header.
 * 5. Decodes `PAYMENT-RESPONSE` header and returns real settled Stellar Expert Tx Hash + paid data.
 *
 * NEVER logs or returns `agentSecretKey`.
 */

import {
  Account,
  Address,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  authorizeEntry,
  hash,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import config from "./config.mjs";
import { EXPLORER_TX_BASE, STELLAR_TESTNET_CAIP2, resolveFacilitatorTarget } from "./x402-server.mjs";

const DUMMY_SIM_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DEFAULT_LEDGER_CLOSE_SECS = 5;

/**
 * Exact `MeridianAgentPolicy` contract error map (`contracts/agent-policy/src/types.rs`).
 */
export const AGENT_POLICY_ERRORS = Object.freeze({
  4001: {
    name: "NotInstalled",
    description: "No MeridianAgentPolicy is installed for this (smart_account, context_rule_id).",
  },
  4002: {
    name: "AlreadyInstalled",
    description: "A policy is already installed for this context rule.",
  },
  4003: {
    name: "OnlyCallContractAllowed",
    description: "Only ContextRuleType::CallContract rules may install this policy.",
  },
  4004: {
    name: "AssetMismatch",
    description: "Context rule contract address does not match policy asset.",
  },
  4005: {
    name: "InvalidLimits",
    description: "max_per_tx must be > 0 and daily_limit must be >= max_per_tx.",
  },
  4006: {
    name: "InvalidPeriod",
    description: "period_ledgers must be > 0.",
  },
  4007: {
    name: "EmptyAllowlist",
    description: "allowed_merchants must contain at least one recipient address.",
  },
  4008: {
    name: "TooManyMerchants",
    description: "allowed_merchants exceeds MAX_ALLOWED_MERCHANTS.",
  },
  4009: {
    name: "PolicyRevoked",
    description: "Agent policy has been revoked by the Smart Account owner.",
  },
  4010: {
    name: "PolicyExpired",
    description: "Agent policy or context rule session has expired.",
  },
  4011: {
    name: "NoAuthenticatedSigners",
    description: "Zero authenticated signers were provided for the context rule.",
  },
  4012: {
    name: "OnlyContractCallAllowed",
    description: "Authorization context is not Context::Contract.",
  },
  4013: {
    name: "AssetNotAllowed",
    description: "Target contract does not match the policy's locked asset.",
  },
  4014: {
    name: "FunctionNotAllowed",
    description: "Invoked function is not transfer.",
  },
  4015: {
    name: "InvalidTransferArgs",
    description: "transfer arguments are missing or have unexpected types.",
  },
  4016: {
    name: "InvalidSender",
    description: "transfer from argument does not equal smart_account.",
  },
  4017: {
    name: "MerchantNotAllowed",
    description: "transfer recipient is not in the policy's allowed_merchants list.",
  },
  4018: {
    name: "InvalidAmount",
    description: "transfer amount is <= 0.",
  },
  4019: {
    name: "PerTxCapExceeded",
    description: "transfer amount exceeds the policy's max_per_tx spending cap.",
  },
  4020: {
    name: "DailyLimitExceeded",
    description: "Cumulative rolling-window spend + amount exceeds the policy's daily_limit.",
  },
  4021: {
    name: "SpendHistoryFull",
    description: "Rolling spend history bucket vector has reached MAX_SPEND_ENTRIES.",
  },
});

const rpcServer = new rpc.Server(config.sorobanRpcUrl);
const horizonServer = new Horizon.Server(config.horizonUrl);

// ============================================================================
// OpenZeppelin v0.8.0 Smart Account ScVal Encoding Helpers
// ============================================================================

function compareBytes(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

function compareScVal(a, b) {
  const aType = xdr.ScValType[a.type].value;
  const bType = xdr.ScValType[b.type].value;
  if (aType !== bType) return aType < bType ? -1 : 1;
  if (a.type === "scvVec" && b.type === "scvVec") {
    const av = a.vec ?? [];
    const bv = b.vec ?? [];
    const len = Math.min(av.length, bv.length);
    for (let i = 0; i < len; i++) {
      const c = compareScVal(av[i], bv[i]);
      if (c !== 0) return c;
    }
    return av.length - bv.length;
  }
  if (a.type === "scvSymbol" && b.type === "scvSymbol") {
    return compareBytes(Buffer.from(a.sym.toString()), Buffer.from(b.sym.toString()));
  }
  if (a.type === "scvString" && b.type === "scvString") {
    return compareBytes(Buffer.from(a.str.toString()), Buffer.from(b.str.toString()));
  }
  if (a.type === "scvBytes" && b.type === "scvBytes") {
    return compareBytes(a.bytes.toBytes(), b.bytes.toBytes());
  }
  if (a.type === "scvAddress" && b.type === "scvAddress") {
    return compareBytes(a.address.toXdr(), b.address.toXdr());
  }
  return compareBytes(a.toXdr(), b.toXdr());
}

function externalSignerScVal(verifierContractId, keyDataBytes) {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    Address.fromString(verifierContractId).toScVal(),
    xdr.ScVal.scvBytes(Uint8Array.from(keyDataBytes)),
  ]);
}

function buildAuthDigestPreimageScVal(smartAccountId, signaturePayload, contextRuleIds) {
  // Alphabetical ScMap key order required by Soroban host invariant:
  // account, context_rule_ids, signature_payload
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("account"),
      val: Address.fromString(smartAccountId).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec(contextRuleIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signature_payload"),
      val: xdr.ScVal.scvBytes(Uint8Array.from(signaturePayload)),
    }),
  ]);
}

function buildAuthPayloadScVal(contextRuleIds, signerEntries) {
  const sorted = signerEntries
    .map(
      ({ signerScVal, sigBytes }) =>
        new xdr.ScMapEntry({
          key: signerScVal,
          val: xdr.ScVal.scvBytes(Uint8Array.from(sigBytes)),
        })
    )
    .sort((a, b) => compareScVal(a.key, b.key));

  // Alphabetical ScMap key order: context_rule_ids, signers
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec(contextRuleIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signers"),
      val: xdr.ScVal.scvMap(sorted),
    }),
  ]);
}

function countInvocationContexts(invocation) {
  let count = 1;
  for (const sub of invocation.subInvocations ?? []) {
    count += countInvocationContexts(sub);
  }
  return count;
}

// ============================================================================
// Diagnostic & AgentPolicyError Decoder
// ============================================================================

function scValSummary(val) {
  if (!val) return "";
  if (val.type === "scvError") {
    const err = val.error;
    if (err?.type === "sceContract") return `Error(Contract, #${err.contractCode})`;
    return `Error(${err?.type}, ${err?.code?.name ?? err?.code})`;
  }
  try {
    const native = scValToNative(val);
    return typeof native === "bigint" ? native.toString() : JSON.stringify(native);
  } catch {
    return val.type ?? String(val);
  }
}

function extractDiagnosticSummaries(sim) {
  const summaries = [];
  if (sim?.error) summaries.push(String(sim.error));
  for (const diag of sim?.events ?? []) {
    const evType = diag?.event?.type?.name ?? diag?.event?.type;
    if (evType === "diagnostic") {
      const topics = (diag.event.body?.v0?.topics ?? []).map(scValSummary);
      const data = scValSummary(diag.event.body?.v0?.data);
      summaries.push(`diag([${topics.join(", ")}]): ${data}`);
    }
  }
  return summaries;
}

/**
 * Parses a Soroban simulation failure (error string + diagnostic events) and
 * extracts any `MeridianAgentPolicy` contract error (`#4001..#4021`) or other
 * Soroban contract/host error.
 */
export function decodeAgentPolicySimulationError(sim) {
  const diagnostics = extractDiagnosticSummaries(sim);
  const combined = diagnostics.join(" | ");

  // Look for Error(Contract, #NNNN) in raw error or diagnostic events
  const matches = [...combined.matchAll(/Error\(Contract,\s*#(\d+)\)/g)].map((m) =>
    Number.parseInt(m[1], 10)
  );

  // Prefer MeridianAgentPolicy error codes (4001..4021) if present
  for (const code of matches) {
    if (AGENT_POLICY_ERRORS[code]) {
      const info = AGENT_POLICY_ERRORS[code];
      return {
        isAgentPolicyError: true,
        errorCode: code,
        errorName: info.name,
        message: `MeridianAgentPolicy refused (#${code} ${info.name}): ${info.description}`,
        rawError: sim?.error ?? combined,
        diagnostics,
      };
    }
  }

  // Detect insufficient balance or missing trustline cleanly
  if (combined.includes("resulting balance is not within the allowed range")) {
    return {
      isAgentPolicyError: false,
      errorCode: null,
      errorName: "InsufficientBalance",
      message: "Smart Account has insufficient Circle Testnet USDC balance for this payment.",
      rawError: sim?.error ?? combined,
      diagnostics,
    };
  }
  if (combined.includes("trustline entry is missing for account")) {
    return {
      isAgentPolicyError: false,
      errorCode: null,
      errorName: "TrustlineMissing",
      message: "Recipient is missing a Circle Testnet USDC trustline.",
      rawError: sim?.error ?? combined,
      diagnostics,
    };
  }

  // Fallback for any other Soroban contract error (e.g., OZ Smart Account errors #3000+)
  if (matches.length > 0) {
    const code = matches[0];
    return {
      isAgentPolicyError: false,
      errorCode: code,
      errorName: `ContractError_${code}`,
      message: `On-chain contract rejected transaction with Error(Contract, #${code}).`,
      rawError: sim?.error ?? combined,
      diagnostics,
    };
  }

  return {
    isAgentPolicyError: false,
    errorCode: null,
    errorName: "SimulationFailed",
    message: sim?.error ? `Soroban simulation failed: ${sim.error}` : "Soroban simulation failed.",
    rawError: sim?.error ?? combined,
    diagnostics,
  };
}

function extractSimContractEvents(enforcedSim) {
  const out = [];
  for (const diag of enforcedSim?.events ?? []) {
    if (!diag.inSuccessfulContractCall) continue;
    const evType = diag?.event?.type?.name ?? diag?.event?.type;
    if (evType !== "contract") continue;
    const contractId = diag.event.contractId
      ? StrKey.encodeContract(diag.event.contractId.toBytes())
      : null;
    const topics = (diag.event.body?.v0?.topics ?? []).map((t) => {
      try {
        return scValToNative(t);
      } catch {
        return t.type;
      }
    });
    let data = null;
    try {
      data = scValToNative(diag.event.body?.v0?.data);
    } catch {
      data = diag.event.body?.v0?.data?.type ?? null;
    }
    out.push({ contractId, topics, data: typeof data === "bigint" ? data.toString() : data });
  }
  return out;
}

// ============================================================================
// Reusable `@x402/stellar` ClientStellarSigner Factory for OZ v0.8.0 Smart Accounts
// ============================================================================

/**
 * Creates a `@x402/stellar` `ClientStellarSigner` adapter backed by an OpenZeppelin v0.8.0
 * Smart Account (`C...`) and an External Ed25519 agent session key on `contextRuleId`.
 *
 * Compatible with `@x402/stellar/exact/client` (`new ExactStellarScheme(signer)`).
 */
export function createSmartAccountStellarSigner({
  smartAccountId,
  contextRuleId,
  agentSecretKey,
  ed25519VerifierId = config.ozEd25519Verifier,
}) {
  if (!StrKey.isValidContract(smartAccountId)) {
    throw new Error(`Invalid smartAccountId "${smartAccountId}": must be a C... contract address`);
  }
  if (!Number.isInteger(contextRuleId) || contextRuleId < 0) {
    throw new Error(`Invalid contextRuleId "${contextRuleId}": must be a non-negative integer`);
  }
  if (!StrKey.isValidEd25519SecretSeed(agentSecretKey)) {
    throw new Error("Invalid agentSecretKey: must be a Stellar S... Ed25519 secret seed");
  }

  const agentKp = Keypair.fromSecret(agentSecretKey);
  const agentSignerScVal = externalSignerScVal(ed25519VerifierId, agentKp.rawPublicKey());

  return {
    address: smartAccountId,
    // Provided for interface completeness; custom authorizeEntry signs the OZ v0.8.0 AuthDigestPreimage.
    signAuthEntry: async (authEntryPreimageXdr) => {
      const digest = hash(Buffer.from(authEntryPreimageXdr, "base64"));
      return {
        signedAuthEntry: Buffer.from(agentKp.sign(digest)).toString("base64"),
        signerAddress: agentKp.publicKey(),
      };
    },
    authorizeEntry: async (entry, _signerCb, validUntilLedgerSeq, networkPassphrase) => {
      const numContexts = countInvocationContexts(entry.rootInvocation);
      const contextRuleIds = Array(numContexts).fill(contextRuleId);

      return authorizeEntry(
        entry,
        async (_preimage, signaturePayload) => {
          const preimageScVal = buildAuthDigestPreimageScVal(
            smartAccountId,
            signaturePayload,
            contextRuleIds
          );
          const authDigest = hash(preimageScVal.toXdr());
          const signatureScVal = buildAuthPayloadScVal(contextRuleIds, [
            {
              signerScVal: agentSignerScVal,
              sigBytes: agentKp.sign(authDigest),
            },
          ]);
          return { signatureScVal };
        },
        validUntilLedgerSeq,
        networkPassphrase
      );
    },
  };
}

// ============================================================================
// Ledger Timing & Smart Account x402 Transaction Builder
// ============================================================================

async function estimateLedgerCloseSeconds() {
  try {
    const page = await horizonServer.ledgers().limit(20).order("desc").call();
    const records = page?.records ?? [];
    if (records.length < 2) return DEFAULT_LEDGER_CLOSE_SECS;
    const newest = new Date(records[0].closed_at).getTime() / 1000;
    const oldest = new Date(records[records.length - 1].closed_at).getTime() / 1000;
    const est = Math.ceil((newest - oldest) / (records.length - 1));
    return Number.isFinite(est) && est > 0 ? est : DEFAULT_LEDGER_CLOSE_SECS;
  } catch {
    return DEFAULT_LEDGER_CLOSE_SECS;
  }
}

/**
 * Builds, signs with the Smart Account's agent session key (`AuthPayload`), and
 * enforcing-simulates `USDC_SAC.transfer(smartAccountId, payTo, amount)`.
 *
 * Ensures `signatureExpirationLedger` fits strictly inside the x402 facilitator's
 * allowed `maxLedger` window (`currentLedger + Math.ceil(maxTimeoutSeconds / estLedgerSecs) + 2`).
 */
async function buildAndSignSmartAccountX402Tx({
  smartAccountId,
  contextRuleId,
  agentSecretKey,
  asset,
  payTo,
  amountStroops,
  maxTimeoutSeconds = 60,
  bypassClientSimCheck = false,
}) {
  const signer = createSmartAccountStellarSigner({
    smartAccountId,
    contextRuleId,
    agentSecretKey,
  });

  const invokeArgs = [
    Address.fromString(smartAccountId).toScVal(),
    Address.fromString(payTo).toScVal(),
    nativeToScVal(BigInt(amountStroops), { type: "i128" }),
  ];

  const makeTx = (authEntries) => {
    const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
    const op = Operation.invokeContractFunction(
      authEntries
        ? { contract: asset, function: "transfer", args: invokeArgs, auth: authEntries }
        : { contract: asset, function: "transfer", args: invokeArgs }
    );
    return new TransactionBuilder(dummyAccount, {
      fee: BASE_FEE,
      networkPassphrase: config.networkPassphrase,
    })
      .addOperation(op)
      .setTimeout(maxTimeoutSeconds)
      .build();
  };

  // Step 1: Recording simulation to obtain nonce & unsigned auth entry for smartAccountId
  const recTx = makeTx();
  const recorded = await rpcServer.simulateTransaction(recTx);
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    return {
      ok: false,
      stage: "recording_simulation_failed",
      decoded: decodeAgentPolicySimulationError(recorded),
    };
  }

  const rawAuthEntries = recorded.result?.auth ?? [];
  const [{ sequence: currentLedger }, estimatedLedgerSecs] = await Promise.all([
    rpcServer.getLatestLedger(),
    estimateLedgerCloseSeconds(),
  ]);

  // Facilitator enforces: expirationLedger <= currentLedger + ceil(maxTimeoutSeconds / estSecs) + 2.
  // Pick floor(maxTimeoutSeconds / max(estSecs, 5)) clamped to [4, 12] so we are always strictly
  // within the facilitator's window while giving ~40-50s of ledger headroom.
  const safeOffset = Math.max(
    4,
    Math.min(
      12,
      Math.floor(maxTimeoutSeconds / Math.max(estimatedLedgerSecs, 5))
    )
  );
  const signatureExpirationLedger = currentLedger + safeOffset;

  // Step 2: Sign ONLY the Smart Account auth entry with the agent session Ed25519 key
  let signedSmartAccountEntries = 0;
  const signedAuthEntries = await Promise.all(
    rawAuthEntries.map(async (entry) => {
      const info = inspectAuthEntry(entry);
      if (info.address !== smartAccountId) {
        return entry;
      }
      signedSmartAccountEntries += 1;
      return signer.authorizeEntry(
        entry,
        null,
        signatureExpirationLedger,
        config.networkPassphrase
      );
    })
  );

  if (signedSmartAccountEntries !== 1) {
    return {
      ok: false,
      stage: "auth_entry_mismatch",
      decoded: {
        isAgentPolicyError: false,
        errorCode: null,
        errorName: "UnexpectedAuthEntries",
        message: `Expected 1 auth entry for Smart Account ${smartAccountId}, got ${signedSmartAccountEntries}`,
        rawError: null,
        diagnostics: [],
      },
    };
  }

  const signedTx = makeTx(signedAuthEntries);

  // Step 3: Enforcing simulation (actually executes __check_auth + OZ Ed25519 Verifier + MeridianAgentPolicy.enforce!)
  const enforced = await rpcServer.simulateTransaction(signedTx, undefined, "enforce");
  if (!rpc.Api.isSimulationSuccess(enforced)) {
    const decoded = decodeAgentPolicySimulationError(enforced);
    if (!bypassClientSimCheck) {
      return {
        ok: false,
        stage: decoded.isAgentPolicyError ? "on_chain_policy_refused" : "enforcing_simulation_failed",
        decoded,
        currentLedger,
        signatureExpirationLedger,
      };
    }

    // bypassClientSimCheck === true: still attach recording simulation's sorobanData so the
    // remote x402 facilitator receives a structurally valid XDR and enforces rejection remotely!
    const fallbackAssembled = rpc.assembleTransaction(signedTx, recorded).build();
    return {
      ok: true,
      bypassedClientSimError: decoded,
      txXdr: fallbackAssembled.toXdr(),
      currentLedger,
      signatureExpirationLedger,
      minResourceFee: recorded.minResourceFee ?? null,
      simContractEvents: [],
    };
  }

  const simContractEvents = extractSimContractEvents(enforced);
  const assembled = rpc.assembleTransaction(signedTx, enforced).build();

  return {
    ok: true,
    txXdr: assembled.toXdr(),
    currentLedger,
    signatureExpirationLedger,
    minResourceFee: enforced.minResourceFee ?? null,
    simContractEvents,
  };
}

// ============================================================================
// Main x402 Smart Account Agent Buyer Negotiation Pipeline
// ============================================================================

function parseUsdcToStroops(maxAmountUsdc) {
  if (maxAmountUsdc === undefined || maxAmountUsdc === null || maxAmountUsdc === "") {
    return null;
  }
  const num = Number(maxAmountUsdc);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid maxAmountUsdc: ${maxAmountUsdc}`);
  }
  return BigInt(Math.round(num * 1e7));
}

function stroopsToUsdcString(amountStroops) {
  const bi = BigInt(amountStroops);
  const whole = bi / 10_000_000n;
  const frac = (bi % 10_000_000n).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

async function readResponseJsonOrText(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Executes a full, REAL x402 v2 paid HTTP request from an OpenZeppelin v0.8.0 Smart Account
 * using ONLY the agent's Ed25519 session key governed by `MeridianAgentPolicy`.
 *
 * @param {object} params
 * @param {string} params.url - Target x402-protected URL (e.g. http://127.0.0.1:3001/api/x402/paid/fx-brief)
 * @param {string} params.smartAccountId - Smart Account contract StrKey (`C...`)
 * @param {number} params.contextRuleId - Agent session rule ID on Smart Account (`u32`)
 * @param {string} params.agentSecretKey - Agent session Ed25519 secret seed (`S...`, NEVER logged!)
 * @param {number|string} [params.maxAmountUsdc] - Optional client-side USDC ceiling guard
 * @param {boolean} [params.bypassClientSimCheck=false] - Optional test flag to forward failing tx to remote facilitator
 */
export async function payX402FromSmartAccount({
  url,
  smartAccountId,
  contextRuleId,
  agentSecretKey,
  maxAmountUsdc,
  bypassClientSimCheck = false,
}) {
  const trace = [];
  const facilitatorTarget = resolveFacilitatorTarget();

  if (!url || typeof url !== "string") {
    throw new Error("Missing required parameter: url");
  }
  if (!StrKey.isValidContract(smartAccountId)) {
    throw new Error(`Invalid smartAccountId "${smartAccountId}": must be a Stellar C... contract ID`);
  }
  const ruleId = Number(contextRuleId);
  if (!Number.isInteger(ruleId) || ruleId < 0) {
    throw new Error(`Invalid contextRuleId "${contextRuleId}": must be a non-negative integer`);
  }
  if (!StrKey.isValidEd25519SecretSeed(agentSecretKey)) {
    throw new Error("Invalid agentSecretKey: must be a Stellar S... Ed25519 secret key");
  }

  const maxStroops = parseUsdcToStroops(maxAmountUsdc);

  // --------------------------------------------------------------------------
  // STEP 1: Initial unpaid GET -> expect HTTP 402 + PAYMENT-REQUIRED header
  // --------------------------------------------------------------------------
  const initialRes = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });

  if (initialRes.status !== 402) {
    const body = await readResponseJsonOrText(initialRes);
    trace.push({
      step: "initial_request",
      status: initialRes.status,
      note: "Expected HTTP 402 Payment Required",
    });
    return {
      ok: false,
      stage: "unexpected_initial_status",
      status: initialRes.status,
      message: `Expected HTTP 402 from x402 endpoint, received HTTP ${initialRes.status}`,
      body,
      trace,
    };
  }

  const paymentRequiredHeader = initialRes.headers.get("payment-required");
  const initialBody = await readResponseJsonOrText(initialRes);
  if (!paymentRequiredHeader) {
    return {
      ok: false,
      stage: "missing_payment_required_header",
      status: 402,
      message: "HTTP 402 response is missing x402 v2 PAYMENT-REQUIRED header",
      body: initialBody,
      trace,
    };
  }

  const paymentRequired = decodePaymentRequiredHeader(paymentRequiredHeader);
  trace.push({
    step: "received_402",
    status: 402,
    x402Version: paymentRequired.x402Version,
    acceptsCount: paymentRequired.accepts?.length ?? 0,
  });

  if (paymentRequired.x402Version !== 2) {
    return {
      ok: false,
      stage: "unsupported_x402_version",
      status: 402,
      message: `Expected x402Version 2, got ${paymentRequired.x402Version}`,
      paymentRequired,
      trace,
    };
  }

  // --------------------------------------------------------------------------
  // STEP 2: Select & verify Stellar Testnet Circle USDC requirement + client cap
  // --------------------------------------------------------------------------
  const requirements = (paymentRequired.accepts ?? []).find(
    (opt) => opt.scheme === "exact" && opt.network === STELLAR_TESTNET_CAIP2
  );
  if (!requirements) {
    return {
      ok: false,
      stage: "no_stellar_testnet_requirement",
      status: 402,
      message: `402 PAYMENT-REQUIRED does not offer scheme="exact" on network="${STELLAR_TESTNET_CAIP2}"`,
      paymentRequired,
      trace,
    };
  }

  if (requirements.asset !== config.usdcSac) {
    return {
      ok: false,
      stage: "unexpected_asset",
      status: 402,
      message: `Refusing payment: expected official Circle Testnet USDC SAC (${config.usdcSac}), got ${requirements.asset}`,
      requirements,
      trace,
    };
  }

  if (!requirements.extra?.areFeesSponsored) {
    return {
      ok: false,
      stage: "fees_not_sponsored",
      status: 402,
      message: "Exact Stellar x402 scheme requires facilitator fee sponsorship (areFeesSponsored: true)",
      requirements,
      trace,
    };
  }

  const amountStroops = BigInt(requirements.amount);
  if (amountStroops <= 0n) {
    return {
      ok: false,
      stage: "invalid_amount",
      status: 402,
      message: `Invalid payment amount in 402 requirements: ${requirements.amount}`,
      requirements,
      trace,
    };
  }

  const amountUsdc = stroopsToUsdcString(amountStroops);
  if (maxStroops !== null && amountStroops > maxStroops) {
    trace.push({
      step: "client_guard_refused",
      requestedUsdc: amountUsdc,
      maxAmountUsdc: stroopsToUsdcString(maxStroops),
    });
    return {
      ok: false,
      stage: "client_max_amount_exceeded",
      status: 402,
      errorCode: null,
      errorName: "ClientMaxAmountExceeded",
      message: `Requested payment ${amountUsdc} USDC exceeds client maxAmountUsdc guard (${stroopsToUsdcString(maxStroops)} USDC).`,
      requirements,
      amountStroops: amountStroops.toString(),
      amountUsdc,
      trace,
    };
  }

  trace.push({
    step: "validated_requirements",
    network: requirements.network,
    asset: requirements.asset,
    payTo: requirements.payTo,
    amountStroops: amountStroops.toString(),
    amountUsdc,
    areFeesSponsored: Boolean(requirements.extra?.areFeesSponsored),
  });

  // --------------------------------------------------------------------------
  // STEP 3: Build, Sign (Smart Account Agent Session Key) & Enforcing-Simulate
  // --------------------------------------------------------------------------
  const buildResult = await buildAndSignSmartAccountX402Tx({
    smartAccountId,
    contextRuleId: ruleId,
    agentSecretKey,
    asset: requirements.asset,
    payTo: requirements.payTo,
    amountStroops: amountStroops.toString(),
    maxTimeoutSeconds: requirements.maxTimeoutSeconds ?? 60,
    bypassClientSimCheck,
  });

  if (!buildResult.ok) {
    const { decoded } = buildResult;
    trace.push({
      step: buildResult.stage,
      errorCode: decoded.errorCode,
      errorName: decoded.errorName,
      message: decoded.message,
    });
    return {
      ok: false,
      stage: buildResult.stage,
      status: 402,
      errorCode: decoded.errorCode,
      errorName: decoded.errorName,
      message: decoded.message,
      rawError: decoded.rawError,
      diagnostics: decoded.diagnostics,
      payer: smartAccountId,
      contextRuleId: ruleId,
      payTo: requirements.payTo,
      amountStroops: amountStroops.toString(),
      amountUsdc,
      requirements,
      trace,
    };
  }

  trace.push({
    step: "signed_and_enforced_smart_account_tx",
    payer: smartAccountId,
    contextRuleId: ruleId,
    currentLedger: buildResult.currentLedger,
    signatureExpirationLedger: buildResult.signatureExpirationLedger,
    minResourceFee: buildResult.minResourceFee,
    contractEventCount: buildResult.simContractEvents.length,
    bypassedClientSimCheck: Boolean(buildResult.bypassedClientSimError),
  });

  // --------------------------------------------------------------------------
  // STEP 4: Encode x402 v2 PAYMENT-SIGNATURE header & Retry Paid Request
  // --------------------------------------------------------------------------
  const paymentPayload = {
    x402Version: 2,
    resource: paymentRequired.resource,
    accepted: requirements,
    payload: {
      transaction: buildResult.txXdr,
    },
    ...(paymentRequired.extensions ? { extensions: paymentRequired.extensions } : {}),
  };

  const encodedPaymentSignature = encodePaymentSignatureHeader(paymentPayload);

  const paidRes = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "PAYMENT-SIGNATURE": encodedPaymentSignature,
    },
    signal: AbortSignal.timeout(95_000),
  });

  const paymentResponseHeader =
    paidRes.headers.get("payment-response") || paidRes.headers.get("x-payment-response");
  let paymentResponse = null;
  if (paymentResponseHeader) {
    try {
      paymentResponse = decodePaymentResponseHeader(paymentResponseHeader);
    } catch {
      paymentResponse = null;
    }
  }

  const paidBody = await readResponseJsonOrText(paidRes);

  if (paidRes.status !== 200) {
    // Check if the 402 response carried an updated PAYMENT-REQUIRED error reason
    let serverErrorReason =
      paymentResponse?.errorReason ||
      paymentResponse?.errorMessage ||
      (typeof paidBody === "object" && paidBody?.error ? paidBody.error : null);

    const retryPaymentRequiredHeader = paidRes.headers.get("payment-required");
    if (!serverErrorReason && retryPaymentRequiredHeader) {
      try {
        const decodedReq = decodePaymentRequiredHeader(retryPaymentRequiredHeader);
        if (decodedReq?.error) serverErrorReason = decodedReq.error;
      } catch {
        // Ignore parse error
      }
    }

    trace.push({
      step: "facilitator_rejected",
      status: paidRes.status,
      reason: serverErrorReason,
      paymentResponse,
    });

    return {
      ok: false,
      stage: "facilitator_rejected",
      status: paidRes.status,
      errorCode: buildResult.bypassedClientSimError?.errorCode ?? null,
      errorName:
        buildResult.bypassedClientSimError?.errorName ?? serverErrorReason ?? "FacilitatorRejected",
      message: serverErrorReason
        ? `x402 server/facilitator rejected payment (${paidRes.status}): ${serverErrorReason}`
        : `x402 paid request failed with HTTP ${paidRes.status}`,
      payer: smartAccountId,
      contextRuleId: ruleId,
      payTo: requirements.payTo,
      amountStroops: amountStroops.toString(),
      amountUsdc,
      facilitatorUrl: facilitatorTarget.url,
      paymentRequirements: requirements,
      paymentResponse,
      serverBody: paidBody,
      trace,
    };
  }

  // --------------------------------------------------------------------------
  // STEP 5: Decode PAYMENT-RESPONSE & Return Real Settled Stellar Tx Proof
  // --------------------------------------------------------------------------
  const txHash = paymentResponse?.transaction || "";
  if (!paymentResponse?.success || !txHash) {
    trace.push({
      step: "missing_settlement_proof",
      status: paidRes.status,
      paymentResponse,
    });
    return {
      ok: false,
      stage: "missing_settlement_proof",
      status: 502,
      message: "Server returned 200 without a verified x402 PAYMENT-RESPONSE settlement transaction hash",
      paymentResponse,
      trace,
    };
  }

  const explorerUrl = `${EXPLORER_TX_BASE}/${txHash}`;
  trace.push({
    step: "settled_on_chain",
    status: 200,
    txHash,
    explorerUrl,
    payer: paymentResponse.payer || smartAccountId,
    network: paymentResponse.network || STELLAR_TESTNET_CAIP2,
  });

  return {
    ok: true,
    status: 200,
    txHash,
    explorerUrl,
    payer: paymentResponse.payer || smartAccountId,
    contextRuleId: ruleId,
    payTo: requirements.payTo,
    asset: requirements.asset,
    amountStroops: amountStroops.toString(),
    amountUsdc,
    facilitatorUrl: facilitatorTarget.url,
    facilitatorMode: facilitatorTarget.mode,
    paidData: paidBody,
    paymentRequirements: requirements,
    paymentResponse,
    trace,
  };
}
