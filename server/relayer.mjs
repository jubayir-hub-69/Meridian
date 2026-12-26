import crypto from "node:crypto";
import {
  Account,
  Address,
  FeeBumpTransaction,
  Horizon,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import config, { getRelayerAllowedContracts } from "./config.mjs";

const EXPLORER_TX_BASE = "https://stellar.expert/explorer/testnet/tx";
const DUMMY_SIM_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DEFI_CPU_LEEWAY = 2_000_000;
const BASE_INCLUSION_FEE = "1000"; // 0.0001 XLM inclusion fee for reliable Testnet landing
const MAX_FEE_BUMP_PER_OP_STROOPS = 50_000_000; // 5 XLM safety cap per op
const DEFAULT_OZ_CHANNELS_TIMEOUT_MS = 15_000;
const CONFIRM_MAX_ATTEMPTS = 20;
const CONFIRM_POLL_INTERVAL_MS = 1_000;

export { DEFAULT_OZ_CHANNELS_TIMEOUT_MS };

export function getOzChannelsTimeoutMs(raw = process.env.OZ_CHANNELS_TIMEOUT_MS) {
  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    const parsed = Number.parseInt(String(raw).trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_OZ_CHANNELS_TIMEOUT_MS;
}

export const OZ_CHANNELS_TIMEOUT_MS = getOzChannelsTimeoutMs();

export function isTransientUpstreamStatus(status) {
  return (
    status === 408 ||
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (typeof status === "number" && status >= 500)
  );
}

export function isTransientRpcError(err) {
  if (!err) return false;
  const status = err?.response?.status ?? err?.status;
  if (isTransientUpstreamStatus(status)) {
    return true;
  }
  const name = String(err?.name ?? "");
  if (name === "AbortError" || name === "TimeoutError") {
    return true;
  }
  const msg = String(err?.message || err || "");
  return /fetch failed|network|timeout|timed out|aborted|socket hang up|econnreset|etimedout|enotfound|econnrefused|temporarily unavailable|bad gateway|gateway timeout|service unavailable|try_again_later|\b(408|429|502|503|504)\b/i.test(
    msg
  );
}

export function shouldFallbackFromOzChannels(ozResult) {
  return Boolean(ozResult && !ozResult.ok);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function retryRpcOperation(fn, { attempts = 2, baseDelayMs = 350 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < attempts && isTransientRpcError(err)) {
        await sleep(baseDelayMs * attempt);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function isTxBadSeqResult(sendRes) {
  try {
    const codeName = sendRes?.errorResult?.result?.()?.switch?.()?.name;
    if (codeName === "txBadSeq") return true;
  } catch {
    // Ignore decode errors
  }
  return false;
}

export const RelayerErrorCodes = Object.freeze({
  INVALID_PARAMS: "INVALID_PARAMS",
  INVALID_XDR: "INVALID_XDR",
  POOL_CAPACITY: "POOL_CAPACITY",
  SIMULATION_FAILED: "SIMULATION_FAILED",
  ONCHAIN_FAILED: "ONCHAIN_FAILED",
  INVALID_TIME_BOUNDS: "INVALID_TIME_BOUNDS",
  FEE_LIMIT_EXCEEDED: "FEE_LIMIT_EXCEEDED",
  UNAUTHORIZED: "UNAUTHORIZED",
  RATE_LIMITED: "RATE_LIMITED",
  SPONSOR_UNAVAILABLE: "SPONSOR_UNAVAILABLE",
});

export class RelayerHttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(redactSecrets(message));
    this.name = "RelayerHttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const rpcServer = new rpc.Server(config.sorobanRpcUrl);
const horizonServer = new Horizon.Server(config.horizonUrl);

const STATIC_ALLOWLIST = getRelayerAllowedContracts();
const DEFI_LEEWAY_CONTRACTS = new Set(
  [
    config.defiRouterId,
    config.defiRouterParityId,
    config.xoxnoController,
    config.xoxnoPositionNft,
    config.soroswapRouter,
    config.paritySoroswapRouter,
  ].filter(Boolean)
);

// Cache of on-chain verified canonical OpenZeppelin v0.8.0 Smart Account C... IDs
const verifiedSmartAccounts = new Set();

// Serialize server-sponsor submissions to avoid sequence-number collisions on the sponsor G-account
let sponsorMutex = Promise.resolve();
export function withSponsorLock(fn) {
  const next = sponsorMutex.then(fn, fn);
  sponsorMutex = next.catch(() => {});
  return next;
}

let cachedSponsorKeypair = null;
function getSponsorKeypair() {
  if (!config.deployerSecret) {
    return null;
  }
  if (!cachedSponsorKeypair) {
    cachedSponsorKeypair = Keypair.fromSecret(config.deployerSecret);
  }
  return cachedSponsorKeypair;
}

export function getSponsorPublicKey() {
  const kp = getSponsorKeypair();
  return kp ? kp.publicKey() : null;
}

/**
 * Scrub any configured secret values from error text before logging or returning to callers.
 */
export function redactSecrets(input) {
  let text = typeof input === "string" ? input : String(input ?? "");
  if (config.deployerSecret && text.includes(config.deployerSecret)) {
    text = text.split(config.deployerSecret).join("[REDACTED_SECRET]");
  }
  if (config.ozApiKey && text.includes(config.ozApiKey)) {
    text = text.split(config.ozApiKey).join("[REDACTED_API_KEY]");
  }
  return text;
}

function getCanonicalSmartAccountWasmHex() {
  return (config.ozSmartAccountWasmHash || "").trim().toLowerCase();
}

function scAddressToString(scAddress) {
  return Address.fromScAddress(scAddress).toString();
}

function deriveContractIdFromPreimage(preimage) {
  if (!preimage || preimage.type !== "contractIdPreimageFromAddress") {
    return null;
  }
  const hashPreimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(config.networkPassphrase, "utf8")),
      contractIdPreimage: preimage,
    })
  );
  return StrKey.encodeContract(hash(hashPreimage.toXdr()));
}

/**
 * Verify whether a contractId is on Meridian's static allowlist OR is an on-chain
 * deployed canonical OpenZeppelin v0.8.0 Smart Account matching OZ_SMART_ACCOUNT_WASM_HASH.
 */
async function isAllowedContract(contractId) {
  if (!contractId || !StrKey.isValidContract(contractId)) {
    return { allowed: false, kind: "invalid" };
  }
  if (STATIC_ALLOWLIST.has(contractId)) {
    return { allowed: true, kind: "static" };
  }
  if (verifiedSmartAccounts.has(contractId)) {
    return { allowed: true, kind: "smart-account" };
  }

  const expectedWasm = getCanonicalSmartAccountWasmHex();
  if (!expectedWasm) {
    return { allowed: false, kind: "unallowlisted" };
  }

  try {
    const instance = await retryRpcOperation(
      () => rpcServer.getContractInstance(contractId),
      { attempts: 2, baseDelayMs: 300 }
    );
    if (
      instance?.executable?.type === "contractExecutableWasm" &&
      instance.executable.wasmHash
    ) {
      const wasmHex = Buffer.from(instance.executable.wasmHash.toBytes())
        .toString("hex")
        .toLowerCase();
      if (wasmHex === expectedWasm) {
        verifiedSmartAccounts.add(contractId);
        return { allowed: true, kind: "smart-account" };
      }
    }
  } catch {
    // Non-existent or unreadable contract instance -> treat as unallowlisted
  }

  return { allowed: false, kind: "unallowlisted" };
}

function assertAllowedCreateExecutable(executable, contextLabel) {
  const expectedWasm = getCanonicalSmartAccountWasmHex();
  if (!executable || executable.type !== "contractExecutableWasm" || !executable.wasmHash) {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      `${contextLabel}: only canonical OpenZeppelin Smart Account WASM deployments are allowed`,
      { executableType: executable?.type ?? "unknown" }
    );
  }
  const wasmHex = Buffer.from(executable.wasmHash.toBytes()).toString("hex").toLowerCase();
  if (wasmHex !== expectedWasm) {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      `${contextLabel}: WASM hash ${wasmHex} is not on Meridian's allowlist`,
      { wasmHash: wasmHex, expectedWasmHash: expectedWasm }
    );
  }
}

async function validateAuthorizedInvocationTree(invocation, invokedContracts, depth = 0) {
  if (depth > 16) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_XDR,
      "Authorization invocation tree exceeds maximum depth"
    );
  }
  const fn = invocation?.function;
  if (!fn) {
    throw new RelayerHttpError(400, RelayerErrorCodes.INVALID_XDR, "Malformed authorization entry");
  }

  if (fn.type === "sorobanAuthorizedFunctionTypeContractFn") {
    const contractId = scAddressToString(fn.contractFn.contractAddress);
    const check = await isAllowedContract(contractId);
    if (!check.allowed) {
      throw new RelayerHttpError(
        403,
        RelayerErrorCodes.UNAUTHORIZED,
        `Auth invocation target contract ${contractId} is not on Meridian's relayer allowlist`,
        { contractId }
      );
    }
    invokedContracts.add(contractId);

    const fnName = fn.contractFn.functionName?.toString?.() ?? "";
    if (check.kind === "smart-account" && fnName === "execute") {
      await validateSmartAccountExecuteTarget(fn.contractFn.args, invokedContracts);
    }
  } else if (fn.type === "sorobanAuthorizedFunctionTypeCreateContractHostFn") {
    assertAllowedCreateExecutable(
      fn.createContractHostFn?.executable,
      "Auth createContractHostFn"
    );
  } else if (fn.type === "sorobanAuthorizedFunctionTypeCreateContractV2HostFn") {
    assertAllowedCreateExecutable(
      fn.createContractV2HostFn?.executable,
      "Auth createContractV2HostFn"
    );
  } else {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      `Unsupported authorized function type: ${fn.type}`
    );
  }

  for (const sub of invocation.subInvocations ?? []) {
    await validateAuthorizedInvocationTree(sub, invokedContracts, depth + 1);
  }
}

async function validateSmartAccountExecuteTarget(args, invokedContracts) {
  const targetArg = args?.[0];
  if (!targetArg || targetArg.type !== "scvAddress") {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      "Smart Account execute() must specify an allowlisted target contract address"
    );
  }
  const targetAddress = scAddressToString(targetArg.address);
  const check = await isAllowedContract(targetAddress);
  if (!check.allowed) {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      `Smart Account execute() target contract ${targetAddress} is not on Meridian's relayer allowlist`,
      { contractId: targetAddress }
    );
  }
  invokedContracts.add(targetAddress);
}

/**
 * Strictly validate a Soroban HostFunction and its authorization entries against
 * Meridian's allowlist before any simulation or fee sponsorship.
 */
export async function validateHostFunctionAndAuth(
  hostFunc,
  authEntries = [],
  { allowSourceAccountAuth = false } = {}
) {
  const invokedContracts = new Set();
  const sponsorPub = getSponsorPublicKey();
  let createdSmartAccountId = null;

  if (!hostFunc || !hostFunc.type) {
    throw new RelayerHttpError(400, RelayerErrorCodes.INVALID_XDR, "Missing or malformed HostFunction");
  }

  if (hostFunc.type === "hostFunctionTypeInvokeContract") {
    const ic = hostFunc.invokeContract;
    const contractId = scAddressToString(ic.contractAddress);
    const fnName = ic.functionName?.toString?.() ?? "";
    const check = await isAllowedContract(contractId);
    if (!check.allowed) {
      throw new RelayerHttpError(
        403,
        RelayerErrorCodes.UNAUTHORIZED,
        `Contract ${contractId} is not on Meridian's relayer allowlist`,
        { contractId, functionName: fnName }
      );
    }
    invokedContracts.add(contractId);

    // Prevent using SmartAccount.execute() as a proxy to call unallowlisted contracts
    if (check.kind === "smart-account" && fnName === "execute") {
      await validateSmartAccountExecuteTarget(ic.args, invokedContracts);
    }

    // Prevent confused-deputy abuse against the server sponsor account on token transfers
    if (
      !allowSourceAccountAuth &&
      sponsorPub &&
      (contractId === config.usdcSac ||
        contractId === config.eurcSac ||
        contractId === config.xlmSac) &&
      (fnName === "transfer" || fnName === "transfer_from" || fnName === "approve" || fnName === "burn")
    ) {
      const fromArg = ic.args?.[0];
      if (fromArg?.type === "scvAddress" && scAddressToString(fromArg.address) === sponsorPub) {
        throw new RelayerHttpError(
          403,
          RelayerErrorCodes.UNAUTHORIZED,
          "Relayer refuses to sponsor asset debits from its own fee-sponsor account"
        );
      }
    }
  } else if (hostFunc.type === "hostFunctionTypeCreateContractV2") {
    const createV2 = hostFunc.createContractV2;
    assertAllowedCreateExecutable(createV2?.executable, "CreateContractV2");
    if (
      !allowSourceAccountAuth &&
      sponsorPub &&
      createV2?.contractIdPreimage?.type === "contractIdPreimageFromAddress"
    ) {
      const deployerAddr = scAddressToString(createV2.contractIdPreimage.fromAddress.address);
      if (deployerAddr === sponsorPub) {
        throw new RelayerHttpError(
          403,
          RelayerErrorCodes.UNAUTHORIZED,
          "CreateContractV2 cannot spoof the server fee-sponsor account as deployer in func+auth mode"
        );
      }
    }
    createdSmartAccountId = deriveContractIdFromPreimage(createV2?.contractIdPreimage);
  } else if (hostFunc.type === "hostFunctionTypeCreateContract") {
    const createV1 = hostFunc.createContract;
    assertAllowedCreateExecutable(createV1?.executable, "CreateContract");
    if (
      !allowSourceAccountAuth &&
      sponsorPub &&
      createV1?.contractIdPreimage?.type === "contractIdPreimageFromAddress"
    ) {
      const deployerAddr = scAddressToString(createV1.contractIdPreimage.fromAddress.address);
      if (deployerAddr === sponsorPub) {
        throw new RelayerHttpError(
          403,
          RelayerErrorCodes.UNAUTHORIZED,
          "CreateContract cannot spoof the server fee-sponsor account as deployer in func+auth mode"
        );
      }
    }
    createdSmartAccountId = deriveContractIdFromPreimage(createV1?.contractIdPreimage);
  } else if (hostFunc.type === "hostFunctionTypeUploadContractWasm") {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      "Uploading arbitrary contract WASM is forbidden on Meridian's fee-sponsoring relayer"
    );
  } else {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      `Host function type ${hostFunc.type} is not allowed`
    );
  }

  for (const entry of authEntries) {
    if (!entry?.credentials || !entry?.rootInvocation) {
      throw new RelayerHttpError(
        400,
        RelayerErrorCodes.INVALID_XDR,
        "Malformed SorobanAuthorizationEntry"
      );
    }
    if (!allowSourceAccountAuth && entry.credentials.type === "sorobanCredentialsSourceAccount") {
      throw new RelayerHttpError(
        403,
        RelayerErrorCodes.UNAUTHORIZED,
        "sorobanCredentialsSourceAccount is forbidden in { func, auth } relayer mode; use Address credentials or signed { xdr }"
      );
    }
    await validateAuthorizedInvocationTree(entry.rootInvocation, invokedContracts);
  }

  const requiresDeFiCpuLeeway = [...invokedContracts].some((id) =>
    DEFI_LEEWAY_CONTRACTS.has(id)
  );

  return {
    invokedContracts: [...invokedContracts],
    requiresDeFiCpuLeeway,
    createdSmartAccountId,
  };
}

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

function formatSimulationError(sim) {
  const parts = [];
  if (sim?.error) parts.push(String(sim.error));
  for (const diag of sim?.events ?? []) {
    const evType = diag?.event?.type?.name ?? diag?.event?.type;
    if (evType === "diagnostic") {
      const topics = (diag.event.body?.v0?.topics ?? []).map(scValSummary);
      const data = scValSummary(diag.event.body?.v0?.data);
      if (data.includes("Error(") || topics.some((t) => t.includes("error"))) {
        parts.push(`diag([${topics.join(", ")}]): ${data}`);
      }
    }
  }
  return redactSecrets(parts.join(" | ") || "Soroban simulation failed");
}

function buildSuccessResponse({ hash: txHash, transactionId, status = "SUCCESS", ledger, sponsorMode, createdSmartAccountId }) {
  const explorerUrl = `${EXPLORER_TX_BASE}/${txHash}`;
  const payload = {
    transactionId: transactionId || crypto.randomUUID(),
    hash: txHash,
    status,
    ...(ledger !== undefined ? { ledger } : {}),
    explorerUrl,
    sponsorMode,
    ...(createdSmartAccountId ? { smartAccountId: createdSmartAccountId } : {}),
  };
  return {
    success: true,
    ...payload,
    data: payload,
  };
}

async function confirmTransactionLedger(
  txHash,
  maxAttempts = CONFIRM_MAX_ATTEMPTS,
  { intervalMs = CONFIRM_POLL_INTERVAL_MS } = {}
) {
  let lastError = null;
  const attempts = Math.max(1, maxAttempts);

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const info = await rpcServer.getTransaction(txHash);
      if (info.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { status: "SUCCESS", ledger: info.ledger };
      }
      if (info.status === rpc.Api.GetTransactionStatus.FAILED) {
        return {
          status: "FAILED",
          ledger: info.ledger,
          resultXdr: info.resultXdr?.toXdr?.("base64"),
        };
      }
    } catch (err) {
      lastError = err;
    }

    if (attempt < attempts) {
      await sleep(intervalMs);
    }
  }

  return {
    status: "TIMEOUT",
    error: lastError
      ? redactSecrets(lastError?.message || "Soroban RPC confirmation timed out")
      : "Transaction confirmation timed out on Soroban RPC",
  };
}

/**
 * Attempt submission via OpenZeppelin Relayer Channels Testnet REST API.
 * Returns { ok: true, hash, transactionId, status } on success or
 * { ok: false, status, code, error, timedOut, transient, fallback: true } on failure.
 */
export async function submitViaOzChannels(
  body,
  {
    fetchImpl = fetch,
    timeoutMs = getOzChannelsTimeoutMs(),
    ozApiKey = config.ozApiKey,
    ozChannelsUrl = config.ozChannelsUrl,
  } = {}
) {
  if (!ozApiKey || !ozChannelsUrl) {
    return {
      ok: false,
      status: 503,
      code: RelayerErrorCodes.SPONSOR_UNAVAILABLE,
      error: "OZ Channels not configured",
      timedOut: false,
      transient: true,
      fallback: true,
    };
  }

  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : getOzChannelsTimeoutMs();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  try {
    const response = await fetchImpl(ozChannelsUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ozApiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    let json = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }

    if (response.ok && json?.success === true) {
      const data = json.data && typeof json.data === "object" ? json.data : json;
      const txHash = typeof data.hash === "string" ? data.hash.trim() : "";
      if (/^[0-9a-f]{64}$/i.test(txHash)) {
        return {
          ok: true,
          hash: txHash,
          transactionId:
            typeof data.transactionId === "string"
              ? data.transactionId
              : crypto.randomUUID(),
          status: typeof data.status === "string" ? data.status : "SUCCESS",
        };
      }
      return {
        ok: false,
        status: 502,
        code: RelayerErrorCodes.POOL_CAPACITY,
        error: "OZ Channels returned an invalid transaction response",
        timedOut: false,
        transient: true,
        fallback: true,
      };
    }

    const transient = isTransientUpstreamStatus(response.status);
    const code =
      json?.data?.code ||
      json?.code ||
      json?.errorCode ||
      (response.status === 401 || response.status === 403
        ? RelayerErrorCodes.UNAUTHORIZED
        : transient
          ? RelayerErrorCodes.POOL_CAPACITY
          : RelayerErrorCodes.SIMULATION_FAILED);
    const errMsg = redactSecrets(
      json?.message ||
        json?.error ||
        json?.data?.message ||
        `OZ Channels returned HTTP ${response.status}`
    );
    return {
      ok: false,
      status: response.status,
      code,
      error: errMsg,
      timedOut: false,
      transient,
      fallback: true,
    };
  } catch (err) {
    const timedOut =
      controller.signal.aborted ||
      err?.name === "AbortError" ||
      err?.name === "TimeoutError";
    return {
      ok: false,
      status: 504,
      code: RelayerErrorCodes.POOL_CAPACITY,
      error: timedOut
        ? `OZ Channels timed out after ${effectiveTimeoutMs}ms`
        : redactSecrets(err?.message || "OZ Channels request failed"),
      timedOut,
      transient: true,
      fallback: true,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Coordinates OZ Channels primary submission with clean fallback to direct
 * server-sponsored Soroban RPC submission on timeouts, aborts, network errors,
 * HTTP 502/503/504/5xx, or Channels-side rejections.
 */
export async function executeWithOzChannelsFallback({
  tryOzChannels,
  submitOz,
  submitFallback,
  confirmTx = confirmTransactionLedger,
  createdSmartAccountId = null,
  onConfirmedSmartAccount = (id) => {
    if (id) verifiedSmartAccounts.add(id);
  },
  failureContext = "OZ Channels transaction",
}) {
  if (tryOzChannels) {
    const ozResult = await submitOz();
    if (ozResult?.ok) {
      const confirmed = await confirmTx(ozResult.hash, CONFIRM_MAX_ATTEMPTS);
      if (confirmed.status === "SUCCESS") {
        if (createdSmartAccountId) {
          onConfirmedSmartAccount(createdSmartAccountId);
        }
        return buildSuccessResponse({
          hash: ozResult.hash,
          transactionId: ozResult.transactionId,
          status: ozResult.status,
          ledger: confirmed.ledger,
          sponsorMode: "oz-channels",
          createdSmartAccountId,
        });
      }
      if (confirmed.status === "TIMEOUT") {
        throw new RelayerHttpError(
          504,
          RelayerErrorCodes.POOL_CAPACITY,
          `${failureContext} was accepted by OZ Channels but confirmation timed out on Soroban RPC; check explorer or retry`,
          {
            hash: ozResult.hash,
            explorerUrl: `${EXPLORER_TX_BASE}/${ozResult.hash}`,
            ...(confirmed.error ? { rpcError: confirmed.error } : {}),
          }
        );
      }
      // If Channels tx actually failed on-chain, surface it directly rather than double-submitting
      throw new RelayerHttpError(
        400,
        RelayerErrorCodes.ONCHAIN_FAILED,
        `${failureContext} failed on-chain (${confirmed.status})`,
        {
          hash: ozResult.hash,
          explorerUrl: `${EXPLORER_TX_BASE}/${ozResult.hash}`,
          resultXdr: confirmed.resultXdr,
        }
      );
    }

    if (shouldFallbackFromOzChannels(ozResult)) {
      console.warn(
        `[Meridian Relayer] OZ Channels unavailable (status=${ozResult.status}, code=${ozResult.code}, timedOut=${Boolean(ozResult.timedOut)}): ${redactSecrets(ozResult.error || "unknown error")}; falling back to direct server-sponsor`
      );
    }
  }

  return submitFallback();
}

/**
 * Server-side fee-sponsoring submission for `{ func, auth }` using config.deployerSecret.
 *
 * Security:
 * 1. Runs enforcing simulation against DUMMY_SIM_SOURCE first so any hidden
 *    source_account auth attempt targeting the server sponsor key fails immediately.
 * 2. Applies `{ cpuInstructions: 2_000_000 }` leeway for MeridianDeFiRouter / XOXNO / Soroswap calls.
 * 3. Serializes sponsor sequence fetch -> assemble -> sign -> send through `withSponsorLock`.
 */
async function submitFuncAuthViaServerSponsor(hostFunc, authEntries, validation) {
  const sponsorKp = getSponsorKeypair();
  if (!sponsorKp) {
    throw new RelayerHttpError(
      503,
      RelayerErrorCodes.SPONSOR_UNAVAILABLE,
      "Server-side fee sponsor is not configured (missing TESTNET_DEPLOYER_SECRET)"
    );
  }

  const addlResources = validation.requiresDeFiCpuLeeway
    ? { cpuInstructions: DEFI_CPU_LEEWAY }
    : undefined;

  // Step 1: Enforcing simulation with inert dummy source to prevent source_account spoofing
  const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
  const simTx = new TransactionBuilder(dummyAccount, {
    fee: BASE_INCLUSION_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: hostFunc,
        auth: authEntries,
      })
    )
    .setTimeout(120)
    .build();

  let sim;
  try {
    sim = await retryRpcOperation(
      () => rpcServer.simulateTransaction(simTx, addlResources, "enforce"),
      { attempts: 2, baseDelayMs: 400 }
    );
  } catch (err) {
    throw new RelayerHttpError(
      503,
      RelayerErrorCodes.SPONSOR_UNAVAILABLE,
      `Soroban RPC simulation temporarily unavailable: ${redactSecrets(err?.message || "network error")}`
    );
  }

  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.SIMULATION_FAILED,
      formatSimulationError(sim),
      {
        invokedContracts: validation.invokedContracts,
        cpuLeewayApplied: Boolean(addlResources),
      }
    );
  }

  // Step 2: Acquire sponsor mutex, optionally restore archived footprint entries, then submit
  return withSponsorLock(async () => {
    if (sim.restorePreamble?.transactionData) {
      let restoreAccount;
      try {
        restoreAccount = await retryRpcOperation(
          () => rpcServer.getAccount(sponsorKp.publicKey()),
          { attempts: 2, baseDelayMs: 300 }
        );
      } catch (err) {
        throw new RelayerHttpError(
          503,
          RelayerErrorCodes.SPONSOR_UNAVAILABLE,
          `Soroban RPC account lookup failed before restore: ${redactSecrets(err?.message || "network error")}`
        );
      }
      const restoreFee = String(
        BigInt(BASE_INCLUSION_FEE) + BigInt(sim.restorePreamble.minResourceFee || "0")
      );
      const restoreTx = new TransactionBuilder(restoreAccount, {
        fee: restoreFee,
        networkPassphrase: config.networkPassphrase,
      })
        .addOperation(Operation.restoreFootprint({}))
        .setSorobanData(sim.restorePreamble.transactionData)
        .setTimeout(120)
        .build();
      restoreTx.sign(sponsorKp);
      const restoreSend = await retryRpcOperation(
        () => rpcServer.sendTransaction(restoreTx),
        { attempts: 2, baseDelayMs: 400 }
      );
      if (restoreSend.status === "PENDING") {
        await confirmTransactionLedger(restoreSend.hash, 15);
      }
    }

    let sendRes = null;
    for (let submitAttempt = 1; submitAttempt <= 2; submitAttempt += 1) {
      let sponsorAccount;
      try {
        sponsorAccount = await retryRpcOperation(
          () => rpcServer.getAccount(sponsorKp.publicKey()),
          { attempts: 2, baseDelayMs: 300 }
        );
      } catch (err) {
        throw new RelayerHttpError(
          503,
          RelayerErrorCodes.SPONSOR_UNAVAILABLE,
          `Soroban RPC sponsor account lookup failed: ${redactSecrets(err?.message || "network error")}`
        );
      }

      const rawTx = new TransactionBuilder(sponsorAccount, {
        fee: BASE_INCLUSION_FEE,
        networkPassphrase: config.networkPassphrase,
      })
        .addOperation(
          Operation.invokeHostFunction({
            func: hostFunc,
            auth: authEntries,
          })
        )
        .setTimeout(120)
        .build();

      const assembled = rpc.assembleTransaction(rawTx, sim).build();
      assembled.sign(sponsorKp);

      try {
        sendRes = await retryRpcOperation(
          () => rpcServer.sendTransaction(assembled),
          { attempts: 2, baseDelayMs: 400 }
        );
      } catch (err) {
        throw new RelayerHttpError(
          503,
          RelayerErrorCodes.SPONSOR_UNAVAILABLE,
          `Soroban RPC sendTransaction failed: ${redactSecrets(err?.message || "network error")}`
        );
      }

      if (sendRes.status === "TRY_AGAIN_LATER") {
        if (submitAttempt < 2) {
          await sleep(800);
          continue;
        }
        throw new RelayerHttpError(
          503,
          RelayerErrorCodes.POOL_CAPACITY,
          "Soroban RPC is temporarily busy (TRY_AGAIN_LATER); please retry",
          { hash: sendRes.hash }
        );
      }

      if (sendRes.status === "ERROR") {
        if (submitAttempt < 2 && isTxBadSeqResult(sendRes)) {
          await sleep(500);
          continue;
        }
        const errXdr = sendRes.errorResult?.toXdr?.("base64");
        throw new RelayerHttpError(
          400,
          RelayerErrorCodes.ONCHAIN_FAILED,
          `Soroban sendTransaction failed (${sendRes.status})${errXdr ? `: ${errXdr}` : ""}`,
          { hash: sendRes.hash, errorResultXdr: errXdr }
        );
      }

      break;
    }

    const confirmed = await confirmTransactionLedger(sendRes.hash, CONFIRM_MAX_ATTEMPTS);
    if (confirmed.status === "TIMEOUT") {
      throw new RelayerHttpError(
        504,
        RelayerErrorCodes.POOL_CAPACITY,
        "Transaction was submitted to Soroban RPC but confirmation timed out; check explorer or retry",
        {
          hash: sendRes.hash,
          explorerUrl: `${EXPLORER_TX_BASE}/${sendRes.hash}`,
          ...(confirmed.error ? { rpcError: confirmed.error } : {}),
        }
      );
    }
    if (confirmed.status !== "SUCCESS") {
      throw new RelayerHttpError(
        400,
        RelayerErrorCodes.ONCHAIN_FAILED,
        `Transaction failed on-chain (${confirmed.status})`,
        {
          hash: sendRes.hash,
          explorerUrl: `${EXPLORER_TX_BASE}/${sendRes.hash}`,
          resultXdr: confirmed.resultXdr,
        }
      );
    }

    if (validation.createdSmartAccountId) {
      verifiedSmartAccounts.add(validation.createdSmartAccountId);
    }

    return buildSuccessResponse({
      hash: sendRes.hash,
      ledger: confirmed.ledger,
      sponsorMode: "server-sponsor",
      createdSmartAccountId: validation.createdSmartAccountId,
    });
  });
}

/**
 * Server-side fee-bump submission for a signed inner Stellar Transaction XDR.
 */
async function submitSignedXdrViaServerFeeBump(innerTx, validation) {
  const sponsorKp = getSponsorKeypair();
  if (!sponsorKp) {
    throw new RelayerHttpError(
      503,
      RelayerErrorCodes.SPONSOR_UNAVAILABLE,
      "Server-side fee sponsor is not configured (missing TESTNET_DEPLOYER_SECRET)"
    );
  }

  const innerOps = Math.max(1, innerTx.operations.length);
  const innerTotalFee = Number.parseInt(String(innerTx.fee || "100"), 10);
  const perOpFee = Math.max(100_000, Math.ceil(innerTotalFee / innerOps) + 10_000);
  if (perOpFee > MAX_FEE_BUMP_PER_OP_STROOPS) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.FEE_LIMIT_EXCEEDED,
      `Requested inner fee (${innerTotalFee} stroops) exceeds relayer safety cap`
    );
  }

  const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
    sponsorKp.publicKey(),
    String(perOpFee),
    innerTx,
    config.networkPassphrase
  );
  feeBumpTx.sign(sponsorKp);

  let sendRes = null;
  for (let submitAttempt = 1; submitAttempt <= 2; submitAttempt += 1) {
    try {
      sendRes = await retryRpcOperation(
        () => rpcServer.sendTransaction(feeBumpTx),
        { attempts: 2, baseDelayMs: 400 }
      );
    } catch (err) {
      throw new RelayerHttpError(
        503,
        RelayerErrorCodes.SPONSOR_UNAVAILABLE,
        `Soroban RPC fee-bump sendTransaction failed: ${redactSecrets(err?.message || "network error")}`
      );
    }

    if (sendRes.status === "TRY_AGAIN_LATER") {
      if (submitAttempt < 2) {
        await sleep(800);
        continue;
      }
      throw new RelayerHttpError(
        503,
        RelayerErrorCodes.POOL_CAPACITY,
        "Soroban RPC is temporarily busy (TRY_AGAIN_LATER); please retry",
        { hash: sendRes.hash }
      );
    }

    if (sendRes.status === "ERROR") {
      const errXdr = sendRes.errorResult?.toXdr?.("base64");
      throw new RelayerHttpError(
        400,
        RelayerErrorCodes.ONCHAIN_FAILED,
        `Fee-bump sendTransaction failed (${sendRes.status})${errXdr ? `: ${errXdr}` : ""}`,
        { hash: sendRes.hash, errorResultXdr: errXdr }
      );
    }
    break;
  }

  const confirmed = await confirmTransactionLedger(sendRes.hash, CONFIRM_MAX_ATTEMPTS);
  if (confirmed.status === "TIMEOUT") {
    throw new RelayerHttpError(
      504,
      RelayerErrorCodes.POOL_CAPACITY,
      "Fee-bumped transaction was submitted to Soroban RPC but confirmation timed out; check explorer or retry",
      {
        hash: sendRes.hash,
        explorerUrl: `${EXPLORER_TX_BASE}/${sendRes.hash}`,
        ...(confirmed.error ? { rpcError: confirmed.error } : {}),
      }
    );
  }
  if (confirmed.status !== "SUCCESS") {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.ONCHAIN_FAILED,
      `Fee-bumped transaction failed on-chain (${confirmed.status})`,
      {
        hash: sendRes.hash,
        explorerUrl: `${EXPLORER_TX_BASE}/${sendRes.hash}`,
        resultXdr: confirmed.resultXdr,
      }
    );
  }

  if (validation.createdSmartAccountId) {
    verifiedSmartAccounts.add(validation.createdSmartAccountId);
  }

  return buildSuccessResponse({
    hash: sendRes.hash,
    ledger: confirmed.ledger,
    sponsorMode: "server-sponsor",
    createdSmartAccountId: validation.createdSmartAccountId,
  });
}

/**
 * Sponsor a `{ func, auth }` Soroban invocation (matches SmartAccountKit `relayer.send(func, auth)`).
 *
 * Dual-mode strategy:
 * - For `MeridianDeFiRouter` / XOXNO / Soroswap calls that need explicit `cpuInstructions: 2_000_000`
 *   leeway (Phase 2 compound-interest safety), goes directly through `server-sponsor` with 2M leeway.
 * - For all other allowlisted calls (Smart Account deployments, passkey/ML-DSA/agent calls, invoices,
 *   policy revocations, USDC transfers), tries OpenZeppelin Channels Testnet first when `OZ_API_KEY`
 *   is configured, and automatically falls back to `server-sponsor` if Channels fails or is at capacity.
 */
export async function sponsorFuncAndAuth({ func, auth = [] }) {
  if (typeof func !== "string" || func.trim().length === 0) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_PARAMS,
      "`func` must be a non-empty base64-encoded HostFunction XDR string"
    );
  }
  if (!Array.isArray(auth) || auth.some((entry) => typeof entry !== "string" || !entry.trim())) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_PARAMS,
      "`auth` must be an array of base64-encoded SorobanAuthorizationEntry XDR strings"
    );
  }

  let hostFunc;
  let authEntries;
  try {
    hostFunc = xdr.HostFunction.fromXdr(func.trim(), "base64");
    authEntries = auth.map((entry) =>
      xdr.SorobanAuthorizationEntry.fromXdr(entry.trim(), "base64")
    );
  } catch (err) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_XDR,
      `Failed to decode func/auth XDR: ${redactSecrets(err?.message || "invalid base64 XDR")}`
    );
  }

  // Strictly enforce contract allowlist & anti-spoofing BEFORE contacting OZ Channels or RPC
  const validation = await validateHostFunctionAndAuth(hostFunc, authEntries, {
    allowSourceAccountAuth: false,
  });

  // Primary: OpenZeppelin Channels Testnet (unless custom 2M CPU leeway is required for DeFi),
  // with automatic fallback to direct server-sponsor submission on timeout, abort, network error,
  // or upstream HTTP 502/503/504/5xx.
  return executeWithOzChannelsFallback({
    tryOzChannels: Boolean(config.ozApiKey) && !validation.requiresDeFiCpuLeeway,
    submitOz: () =>
      submitViaOzChannels({
        func: func.trim(),
        auth: auth.map((a) => a.trim()),
      }),
    submitFallback: () =>
      submitFuncAuthViaServerSponsor(hostFunc, authEntries, validation),
    createdSmartAccountId: validation.createdSmartAccountId,
    failureContext: "OZ Channels transaction",
  });
}

/**
 * Sponsor a Stellar Soroban Transaction XDR (`{ xdr }`):
 * - If signed inner Transaction: strictly allowlists, then fee-bumps via OZ Channels (if configured)
 *   or server-side `TransactionBuilder.buildFeeBumpTransaction`.
 * - If unsigned Soroban Transaction for a 0-XLM `C...` Smart Account (carrying Address credentials only):
 *   extracts `{ func, auth }` and sponsors via the envelope-builder pipeline!
 */
export async function sponsorTransactionXdr({ xdr: txXdr }) {
  if (typeof txXdr !== "string" || txXdr.trim().length === 0) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_PARAMS,
      "`xdr` must be a non-empty base64-encoded TransactionEnvelope XDR string"
    );
  }

  let parsedTx;
  try {
    parsedTx = TransactionBuilder.fromXdr(txXdr.trim(), config.networkPassphrase);
  } catch (err) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_XDR,
      `Failed to parse transaction XDR: ${redactSecrets(err?.message || "invalid XDR")}`
    );
  }

  if (parsedTx instanceof FeeBumpTransaction) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_XDR,
      "Cannot sponsor an already fee-bumped transaction; submit the inner transaction XDR"
    );
  }

  if (!parsedTx.operations || parsedTx.operations.length !== 1) {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      "Relayer only sponsors single-operation Soroban invokeHostFunction transactions"
    );
  }

  const op = parsedTx.operations[0];
  if (op.type !== "invokeHostFunction") {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      `Operation type "${op.type}" is not allowed on Meridian's Soroban relayer`
    );
  }

  const sponsorPub = getSponsorPublicKey();
  if (sponsorPub && parsedTx.source === sponsorPub) {
    throw new RelayerHttpError(
      403,
      RelayerErrorCodes.UNAUTHORIZED,
      "Transaction source cannot be the server fee-sponsor account"
    );
  }

  const hasSignatures = (parsedTx.signatures?.length ?? 0) > 0;
  const authEntries = op.auth ?? [];
  const hasSourceAccountAuth = authEntries.some(
    (entry) => entry?.credentials?.type === "sorobanCredentialsSourceAccount"
  );

  // Unsigned 0-XLM Smart Account Soroban tx carrying Address auth entries -> extract { func, auth }!
  if (!hasSignatures) {
    if (hasSourceAccountAuth) {
      throw new RelayerHttpError(
        400,
        RelayerErrorCodes.INVALID_XDR,
        "Transaction requires source_account auth and must be signed before fee-bumping"
      );
    }
    return sponsorFuncAndAuth({
      func: op.func.toXdr("base64"),
      auth: authEntries.map((entry) => entry.toXdr("base64")),
    });
  }

  // Signed inner Transaction -> validate allowlist then fee-bump
  const validation = await validateHostFunctionAndAuth(op.func, authEntries, {
    allowSourceAccountAuth: true,
  });

  return executeWithOzChannelsFallback({
    tryOzChannels: Boolean(config.ozApiKey) && !validation.requiresDeFiCpuLeeway,
    submitOz: () => submitViaOzChannels({ xdr: txXdr.trim() }),
    submitFallback: () => submitSignedXdrViaServerFeeBump(parsedTx, validation),
    createdSmartAccountId: validation.createdSmartAccountId,
    failureContext: "OZ Channels fee-bump transaction",
  });
}

/**
 * Unified relayer entrypoint matching SmartAccountKit `relayerUrl` (`{ func, auth }` OR `{ xdr }`).
 */
export async function handleRelayerSubmission(payload) {
  if (!payload || typeof payload !== "object") {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_PARAMS,
      "Request body must be a JSON object with either `{ func, auth }` or `{ xdr }`"
    );
  }

  const hasFunc = payload.func !== undefined;
  const hasXdr = payload.xdr !== undefined;

  if (hasFunc && hasXdr) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_PARAMS,
      "Provide either `{ func, auth }` or `{ xdr }`, never both"
    );
  }
  if (!hasFunc && !hasXdr) {
    throw new RelayerHttpError(
      400,
      RelayerErrorCodes.INVALID_PARAMS,
      "Must provide either `{ func, auth }` or `{ xdr }`"
    );
  }

  if (hasFunc) {
    return sponsorFuncAndAuth({
      func: payload.func,
      auth: payload.auth ?? [],
    });
  }

  return sponsorTransactionXdr({ xdr: payload.xdr });
}

/**
 * Return safe live relayer status (NEVER exposes secrets or API keys!).
 */
export async function getRelayerStatus() {
  const sponsorPublicKey = getSponsorPublicKey();
  let sponsorXlmBalance = null;
  let sponsorFunded = false;
  let latestLedger = null;
  let protocolVersion = null;

  const [ledgerInfo, acctInfo] = await Promise.allSettled([
    rpcServer.getLatestLedger(),
    sponsorPublicKey ? horizonServer.loadAccount(sponsorPublicKey) : Promise.resolve(null),
  ]);

  if (ledgerInfo.status === "fulfilled" && ledgerInfo.value) {
    latestLedger = ledgerInfo.value.sequence;
    protocolVersion = ledgerInfo.value.protocolVersion;
  }

  if (acctInfo.status === "fulfilled" && acctInfo.value) {
    const nativeBal = acctInfo.value.balances.find((b) => b.asset_type === "native");
    sponsorXlmBalance = nativeBal?.balance ?? "0";
    sponsorFunded = Number(sponsorXlmBalance) > 1;
  }

  const ozChannelsConfigured = Boolean(config.ozApiKey && config.ozChannelsUrl);
  const serverSponsorConfigured = Boolean(sponsorPublicKey && sponsorFunded);

  return {
    ready: ozChannelsConfigured || serverSponsorConfigured,
    network: config.network,
    protocolVersion,
    latestLedger,
    ozChannelsConfigured,
    ozChannelsUrl: config.ozChannelsUrl,
    serverSponsorConfigured,
    sponsorPublicKey,
    sponsorXlmBalance,
    defiCpuInstructionLeeway: DEFI_CPU_LEEWAY,
    allowedSmartAccountWasmHash: getCanonicalSmartAccountWasmHex(),
    allowedContracts: [...STATIC_ALLOWLIST],
    verifiedSmartAccountsCached: verifiedSmartAccounts.size,
  };
}
