#!/usr/bin/env node
/**
 * Meridian Phase 2 — Live Stellar Testnet End-to-End Verification Script
 *
 * STRICT ZERO-MOCK PROOFS ON LIVE STELLAR TESTNET (Protocol 30):
 * - Deploys a REAL OpenZeppelin v0.8.0 Smart Account (`C...`) funded with REAL
 *   Circle Testnet USDC (`CBIELTK6...`) acquired from live Horizon Testnet SDEX.
 * - PROOF C (CAP-84 Muxed Invoice Router):
 *     * Creates two real invoices on `InvoiceRouter` from the Smart Account (`C...`).
 *     * Derives the real Protocol 30 `W...` muxed contract address via `StrKey.encodeMuxedContract`
 *       and verifies byte-for-byte match against on-chain `InvoiceRouter::get_muxed_strkey` + SEP-7 URI.
 *     * Rail 1: Sends REAL Circle Testnet USDC directly to `W...`, queries Stellar RPC `getEvents`
 *       to prove `to_muxed_id == invoice_id`, reconciles on-chain via `record_muxed_settlement`,
 *       and proves replay fails with `#5010` (`TxAlreadySettled`).
 *     * Rail 2: Executes atomic `InvoiceRouter::pay_invoice`, queries Stellar RPC `getEvents`
 *       to prove SAC `transfer` carries `to_muxed_id == invoice_id`, and proves double-pay fails
 *       with `#5006` (`InvoiceNotOpen`).
 * - PROOF D (Live 3-Oracle Fail-Closed Guard):
 *     * Calls `OracleGuard::inspect_asset` and `assert_price` LIVE on Testnet against real
 *       Reflector CEX/FX + RedStone MultiFeed + Chainlink Data Feeds Proxy for `USDC`, `XLM`, and `EURC`.
 * - PROOF E (Live XOXNO Circle-USDC Yield):
 *     * From the OpenZeppelin v0.8.0 Smart Account (`C...`), calls `MeridianDeFiRouter::set_buffer`
 *       and `supply_excess` (guarded by live `OracleGuard::assert_price`), supplying real Circle USDC
 *       into LIVE XOXNO Lending Testnet (`CCXRWJ...`, Hub 1 Core).
 *     * Verifies real on-chain XOXNO position > 0, then executes `withdraw_yield` (full exit) and
 *       proves real Circle USDC returns directly to the Smart Account!
 * - PROOF F (Live Oracle-Guarded AMM Swap-and-Pay `USDC -> EURC`):
 *     * Fail-Closed Proof: Simulates `MeridianDeFiRouter::swap_and_pay` on the skewed public
 *       Soroswap Testnet `USDC/EURC` pool (`CDA3ZNR4...`) -> proves on-chain refusal with `#7021`
 *       (`SwapPriceGuardRefused`)!
 *     * Passing Parity Swap-and-Pay Proof: Acquires REAL official Circle Testnet EURC (`CCUUDM43...`)
 *       on-chain from live public Soroswap, seeds a fresh unmodified canonical Soroswap v1 Factory+Router
 *       `USDC/EURC` pool with REAL Circle USDC + REAL Circle EURC at exact live 3-oracle parity
 *       (~0.934 EURC/USDC), and executes `MeridianDeFiRouter::swap_and_pay` LIVE from the Smart Account
 *       delivering REAL official Circle Testnet EURC directly to a supplier account!
 */

import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  Address,
  Asset,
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(ROOT_DIR, ".env") });

const EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx";
const EXPLORER_CONTRACT = "https://stellar.expert/explorer/testnet/contract";
const FRIENDBOT_URL = "https://friendbot.stellar.org";

// Official Soroswap v1 canonical Testnet WASM hashes (verified live on Testnet & soroswap/core)
const SOROSWAP_CANONICAL_WASMS = {
  factory: "86285a9234d3f0d687eaf88efe8d5d72172b38c9a86624c9934c0cbf2aff2993",
  pair: "8447525edd62f72ffaf52136358034657ea0511a8fec1cd0ebde649f86cca464",
  router: "4b95bbf9caec2c6e00c786f53c5f392c2fcdb8435ac0a862ab5e0645eb65824c",
};

const MAX_I128 = (1n << 127n) - 1n;

function requireEnv(name) {
  const v = process.env[name]?.trim();
  if (!v) {
    throw new Error(`Missing required environment variable ${name} in .env — run deploy-phase2.mjs first.`);
  }
  return v;
}

const CONFIG = {
  networkPassphrase: requireEnv("STELLAR_NETWORK_PASSPHRASE"),
  rpcUrl: requireEnv("SOROBAN_RPC_URL"),
  horizonUrl: requireEnv("HORIZON_URL"),
  usdcIssuer: requireEnv("USDC_ISSUER"),
  usdcSac: requireEnv("USDC_SAC"),
  eurcIssuer: requireEnv("EURC_ISSUER"),
  eurcSac: requireEnv("EURC_SAC"),
  xlmSac: requireEnv("XLM_SAC"),
  ozSmartAccountWasmHash: requireEnv("OZ_SMART_ACCOUNT_WASM_HASH"),
  ozEd25519Verifier: requireEnv("OZ_ED25519_VERIFIER"),
  deployerSecret: requireEnv("TESTNET_DEPLOYER_SECRET"),
  xoxnoController: requireEnv("XOXNO_CONTROLLER"),
  xoxnoPositionNft: requireEnv("XOXNO_POSITION_NFT"),
  soroswapRouter: requireEnv("SOROSWAP_ROUTER"),
  invoiceRouterId: requireEnv("INVOICE_ROUTER_ID"),
  oracleGuardId: requireEnv("ORACLE_GUARD_ID"),
  defiRouterId: requireEnv("DEFI_ROUTER_ID"),
};

const rpcServer = new rpc.Server(CONFIG.rpcUrl);
const horizonServer = new Horizon.Server(CONFIG.horizonUrl);
const deployerKp = Keypair.fromSecret(CONFIG.deployerSecret);
const USDC_ASSET = new Asset("USDC", CONFIG.usdcIssuer);
const EURC_ASSET = new Asset("EURC", CONFIG.eurcIssuer);

const txLog = [];
function recordTx(step, txHash, details = "") {
  const url = `${EXPLORER_TX}/${txHash}`;
  txLog.push({ step, txHash, url, details });
  console.log(`  [TX] ${step}`);
  console.log(`       Hash:     ${txHash}`);
  console.log(`       Explorer: ${url}`);
  if (details) console.log(`       Info:     ${details}`);
}

// ============================================================================
// ScVal & OpenZeppelin v0.8.0 Smart Account Auth Helpers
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

function deriveMuxedContractAddress(contractId, muxedId) {
  const rawC = StrKey.decodeContract(contractId);
  const idBuf = Buffer.alloc(8);
  idBuf.writeBigUInt64BE(BigInt(muxedId));
  return StrKey.encodeMuxedContract(Buffer.concat([rawC, idBuf]));
}

function deriveContractId(deployerPublicKey, salt) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(CONFIG.networkPassphrase, "utf8")),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployerPublicKey).toScAddress(),
          salt,
        })
      ),
    })
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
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

function formatDiagnosticErrors(sim) {
  const lines = [];
  if (sim.error) lines.push(sim.error);
  for (const diag of sim.events ?? []) {
    const t = diag.event.type?.name ?? diag.event.type;
    if (t === "diagnostic") {
      const topics = (diag.event.body.v0.topics ?? []).map(scValSummary);
      const data = scValSummary(diag.event.body.v0.data);
      lines.push(`diag([${topics.join(", ")}]): ${data}`);
    }
  }
  return lines.join(" | ");
}

// ============================================================================
// Network & Transaction Execution Helpers
// ============================================================================

async function fundViaFriendbot(keypair, label) {
  const pub = keypair.publicKey();
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(pub)}`);
  if (!res.ok) {
    throw new Error(`Friendbot failed for ${label} (${pub}): ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  console.log(`  [Friendbot] Funded ${label}: ${pub} (tx=${data.hash})`);
  return data.hash;
}

async function addTrustlines(accountKp, assets, label) {
  const acct = await horizonServer.loadAccount(accountKp.publicKey());
  const builder = new TransactionBuilder(acct, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  });
  for (const asset of assets) {
    builder.addOperation(Operation.changeTrust({ asset }));
  }
  const tx = builder.setTimeout(120).build();
  tx.sign(accountKp);
  const res = await horizonServer.submitTransaction(tx);
  recordTx(
    `Add trustlines (${assets.map((a) => a.code).join("+")}) for ${label}`,
    res.hash,
    `account=${accountKp.publicKey()}`
  );
  return res.hash;
}

async function acquireCircleUsdcViaSdex(accountKp, destUsdcAmountStr, label) {
  const pathUrl =
    `${CONFIG.horizonUrl}/paths/strict-receive` +
    `?source_assets=native` +
    `&destination_asset_type=credit_alphanum4` +
    `&destination_asset_code=USDC` +
    `&destination_asset_issuer=${CONFIG.usdcIssuer}` +
    `&destination_amount=${destUsdcAmountStr}`;
  const pathRes = await fetch(pathUrl);
  if (!pathRes.ok) throw new Error(`Horizon path lookup failed: ${pathRes.status}`);
  const pathJson = await pathRes.json();
  const bestPath = pathJson._embedded?.records?.[0];
  if (!bestPath) throw new Error(`No Horizon Testnet SDEX path for ${destUsdcAmountStr} USDC`);

  const sdexPath = (bestPath.path ?? []).map((p) =>
    p.asset_type === "native" ? Asset.native() : new Asset(p.asset_code, p.asset_issuer)
  );
  const sendMaxXlm = Math.min(9500, Math.ceil(Number(bestPath.source_amount) * 1.5 + 20)).toString();
  console.log(
    `  [SDEX] Quote (${label}): ${bestPath.source_amount} XLM -> ${destUsdcAmountStr} REAL Circle USDC`
  );

  const acct = await horizonServer.loadAccount(accountKp.publicKey());
  const tx = new TransactionBuilder(acct, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: sendMaxXlm,
        destination: accountKp.publicKey(),
        destAsset: USDC_ASSET,
        destAmount: destUsdcAmountStr,
        path: sdexPath,
      })
    )
    .setTimeout(120)
    .build();
  tx.sign(accountKp);
  const res = await horizonServer.submitTransaction(tx);
  recordTx(
    `Horizon SDEX Swap (XLM -> ${destUsdcAmountStr} REAL Circle USDC) [${label}]`,
    res.hash,
    `account=${accountKp.publicKey()}`
  );
  return res.hash;
}

async function readContractView(contractId, fnName, args = []) {
  const source = await rpcServer.getAccount(deployerKp.publicKey());
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: fnName, args }))
    .setTimeout(60)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Read view ${contractId}.${fnName} failed: ${sim.error}`);
  }
  return scValToNative(sim.result.retval);
}

async function getTokenBalance(tokenSac, address) {
  return BigInt(await readContractView(tokenSac, "balance", [Address.fromString(address).toScVal()]));
}

async function submitSorobanOp(signerKp, operation, label) {
  const account = await rpcServer.getAccount(signerKp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const prepared = await rpcServer.prepareTransaction(tx);
  prepared.sign(signerKp);
  const sendRes = await rpcServer.sendTransaction(prepared);
  if (sendRes.status !== "PENDING") {
    throw new Error(
      `[${label}] sendTransaction failed (${sendRes.status}): ${JSON.stringify(
        sendRes.errorResult?.toXdr?.("base64") ?? sendRes
      )}`
    );
  }
  const txRes = await rpcServer.pollTransaction(sendRes.hash, { attempts: 30 });
  if (txRes.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`[${label}] On-chain tx failed (${txRes.status}) hash=${sendRes.hash}`);
  }
  return { hash: sendRes.hash, txRes };
}

async function invokeContractAsAccount(signerKp, contractId, fnName, args, label) {
  return submitSorobanOp(
    signerKp,
    Operation.invokeContractFunction({ contract: contractId, function: fnName, args }),
    label
  );
}

async function simulateContractAsAccount(signerKp, contractId, fnName, args) {
  const account = await rpcServer.getAccount(signerKp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: fnName, args }))
    .setTimeout(60)
    .build();
  return rpcServer.simulateTransaction(tx);
}

async function deployContractFromWasmHash(signerKp, wasmHashHex, constructorArgs, label) {
  const salt = crypto.randomBytes(32);
  const expectedId = deriveContractId(signerKp.publicKey(), salt);
  const res = await submitSorobanOp(
    signerKp,
    Operation.createCustomContract({
      address: new Address(signerKp.publicKey()),
      wasmHash: Buffer.from(wasmHashHex, "hex"),
      salt,
      constructorArgs,
    }),
    label
  );
  const contractId = res.txRes.returnValue
    ? Address.fromScVal(res.txRes.returnValue).toString()
    : expectedId;
  return { contractId, hash: res.hash, txRes: res.txRes };
}

/**
 * Full OpenZeppelin v0.8.0 Smart Account 4-step authorization pipeline.
 * Supports multi-context invocation trees automatically (e.g., DeFiRouter -> USDC SAC transfer).
 */
async function invokeWithSmartAccountAuth({
  contractId,
  fnName,
  args,
  smartAccountId,
  ruleId,
  ownerSignerScVal,
  ownerKp,
  feePayer = deployerKp,
  submit = true,
  label = fnName,
}) {
  const call = { contract: contractId, function: fnName, args };
  const buildTx = async (authEntries) => {
    const account = await rpcServer.getAccount(feePayer.publicKey());
    return new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: CONFIG.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction(authEntries ? { ...call, auth: authEntries } : call)
      )
      .setTimeout(120)
      .build();
  };

  // 1. Recording simulation
  const recorded = await rpcServer.simulateTransaction(await buildTx());
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    if (!submit) return { recorded, failedDuringRecording: true };
    throw new Error(`[${label}] Recording simulation failed: ${recorded.error}`);
  }

  const rawAuthEntries = recorded.result?.auth ?? [];
  const { sequence: latestLedger } = await rpcServer.getLatestLedger();
  const validUntil = latestLedger + 100;

  let signedCount = 0;
  // 2. Sign smartAccountId auth entry with OZ v0.8.0 AuthPayload
  const signedAuth = await Promise.all(
    rawAuthEntries.map(async (entry) => {
      const info = inspectAuthEntry(entry);
      if (info.address !== smartAccountId) return entry;
      signedCount += 1;
      const numContexts = countInvocationContexts(entry.rootInvocation);
      const contextRuleIds = Array(numContexts).fill(ruleId);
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
            { signerScVal: ownerSignerScVal, sigBytes: ownerKp.sign(authDigest) },
          ]);
          return { signatureScVal };
        },
        validUntil,
        CONFIG.networkPassphrase
      );
    })
  );

  if (signedCount === 0) {
    throw new Error(`[${label}] Expected auth entry for Smart Account ${smartAccountId}, got 0`);
  }

  // 3. Enforcing simulation (include 2M CPU instruction leeway for time-dependent
  //    interest accrual between simulation and ledger inclusion on XOXNO/Soroswap)
  const signedTx = await buildTx(signedAuth);
  const enforced = await rpcServer.simulateTransaction(
    signedTx,
    { cpuInstructions: 2_000_000 },
    "enforce"
  );
  if (!submit) return { enforced, failedDuringRecording: false };
  if (!rpc.Api.isSimulationSuccess(enforced)) {
    throw new Error(`[${label}] Enforcing simulation failed: ${enforced.error}`);
  }

  // 4. Assemble + sign fee payer + submit
  const assembled = rpc.assembleTransaction(signedTx, enforced).build();
  assembled.sign(feePayer);
  const sendRes = await rpcServer.sendTransaction(assembled);
  if (sendRes.status !== "PENDING") {
    throw new Error(`[${label}] sendTransaction failed (${sendRes.status})`);
  }
  const txRes = await rpcServer.pollTransaction(sendRes.hash, { attempts: 30 });
  if (txRes.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`[${label}] On-chain tx failed (${txRes.status}) hash=${sendRes.hash}`);
  }
  return { hash: sendRes.hash, txRes, enforced };
}

async function findSacMuxedTransferEventViaRpc(startLedger, endLedger, txHash, expectedMuxedId) {
  // Query Stellar RPC getEvents across [startLedger, endLedger] for Circle USDC SAC
  const evRes = await rpcServer.getEvents({
    startLedger,
    endLedger: endLedger + 1,
    filters: [
      {
        type: "contract",
        contractIds: [CONFIG.usdcSac],
        topics: [[xdr.ScVal.scvSymbol("transfer").toXdr("base64"), "*", "*", "*"]],
      },
    ],
    limit: 100,
  });

  for (const ev of evRes.events ?? []) {
    if (ev.txHash !== txHash) continue;
    const topics = (ev.topic ?? []).map((t) => scValToNative(t));
    const data = scValToNative(ev.value);
    if (
      topics[0] === "transfer" &&
      data &&
      typeof data === "object" &&
      BigInt(data.to_muxed_id) === BigInt(expectedMuxedId)
    ) {
      return { ev, topics, data };
    }
  }
  return null;
}

// ============================================================================
// MAIN PHASE 2 LIVE TESTNET E2E VERIFICATION PIPELINE
// ============================================================================

async function main() {
  console.log("=======================================================================");
  console.log("  MERIDIAN PHASE 2 — LIVE STELLAR TESTNET END-TO-END PROOF (ZERO MOCKS)");
  console.log("=======================================================================");

  const latest = await rpcServer.getLatestLedger();
  console.log(`[Network]   RPC=${CONFIG.rpcUrl} | Ledger=${latest.sequence} | Protocol=${latest.protocolVersion}`);
  console.log(`[Contracts] InvoiceRouter:       ${CONFIG.invoiceRouterId}`);
  console.log(`[Contracts] OracleGuard:         ${CONFIG.oracleGuardId}`);
  console.log(`[Contracts] MeridianDeFiRouter:  ${CONFIG.defiRouterId}`);
  console.log(`[Contracts] XOXNO Controller:    ${CONFIG.xoxnoController}`);
  console.log(`[Contracts] Soroswap Router:     ${CONFIG.soroswapRouter}`);

  // --------------------------------------------------------------------------
  // SETUP: Deploy Real OpenZeppelin v0.8.0 Smart Account & Fund with REAL Circle USDC
  // --------------------------------------------------------------------------
  console.log("\n--- [SETUP] Deploy OZ v0.8.0 Smart Account & Acquire REAL Circle USDC ---");
  const ownerKp = Keypair.random();
  const ownerSignerScVal = externalSignerScVal(CONFIG.ozEd25519Verifier, ownerKp.rawPublicKey());
  const saDeploy = await deployContractFromWasmHash(
    deployerKp,
    CONFIG.ozSmartAccountWasmHash,
    [xdr.ScVal.scvVec([ownerSignerScVal]), xdr.ScVal.scvMap([])],
    "deploy-oz-smart-account-p2"
  );
  const smartAccountId = saDeploy.contractId;
  recordTx(
    "Deploy OpenZeppelin v0.8.0 Smart Account (Phase 2)",
    saDeploy.hash,
    `smartAccount=${smartAccountId} (${EXPLORER_CONTRACT}/${smartAccountId})`
  );

  // Fund client G-account via Friendbot + acquire 25 real Circle Testnet USDC via Horizon SDEX
  const clientKp = Keypair.random();
  await fundViaFriendbot(clientKp, "Client/Payer Account");
  await addTrustlines(clientKp, [USDC_ASSET], "Client/Payer Account");
  await acquireCircleUsdcViaSdex(clientKp, "25", "Client/Payer");

  // Transfer 15 real Circle USDC to Smart Account
  const fundSaRes = await invokeContractAsAccount(
    clientKp,
    CONFIG.usdcSac,
    "transfer",
    [
      Address.fromString(clientKp.publicKey()).toScVal(),
      Address.fromString(smartAccountId).toScVal(),
      nativeToScVal(150_000_000n, { type: "i128" }),
    ],
    "fund-sa-15-usdc"
  );
  recordTx("Fund Smart Account with 15 REAL Circle USDC", fundSaRes.hash, `to=${smartAccountId}`);

  // --------------------------------------------------------------------------
  // PROOF C: Protocol 30 CAP-84 Muxed Invoice Router
  // --------------------------------------------------------------------------
  console.log("\n--- [PROOF C] Protocol 30 CAP-84 Muxed Invoice Router ---");

  // C.1 Create Invoice #1 (for direct W... SAC transfer + reconciliation)
  const inv1Amount = 2_000_000n; // 0.20 Circle USDC
  const createInv1Res = await invokeWithSmartAccountAuth({
    contractId: CONFIG.invoiceRouterId,
    fnName: "create_invoice",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      xdr.ScVal.scvString("Meridian GPU Node #1"),
      Address.fromString(CONFIG.usdcSac).toScVal(),
      nativeToScVal(inv1Amount, { type: "i128" }),
      xdr.ScVal.scvString("Direct CAP-84 W... payment"),
      xdr.ScVal.scvU64(xdr.Uint64.fromString("0")),
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    label: "create-invoice-1",
  });
  const invoiceId1 = BigInt(scValToNative(createInv1Res.txRes.returnValue));
  recordTx(
    `PROOF C: Create Invoice #${invoiceId1} (Smart Account C...)`,
    createInv1Res.hash,
    `invoiceId=${invoiceId1}, expected=0.20 USDC`
  );

  // C.2 Derive Protocol 30 W... muxed contract address locally AND verify against on-chain view
  const localW1 = deriveMuxedContractAddress(smartAccountId, invoiceId1);
  const onChainW1 = await readContractView(CONFIG.invoiceRouterId, "get_muxed_strkey", [
    xdr.ScVal.scvU64(xdr.Uint64.fromString(invoiceId1.toString())),
  ]);
  if (localW1 !== onChainW1 || !localW1.startsWith("W") || !StrKey.isValidMuxedContract(localW1)) {
    throw new Error(`CAP-84 W... mismatch! local=${localW1} vs onChain=${onChainW1}`);
  }
  const sep7Uri = `web+stellar:pay?destination=${localW1}&amount=0.20&asset_code=USDC&asset_issuer=${CONFIG.usdcIssuer}`;
  console.log(`  [Verified CAP-84] W... Address: ${localW1} (matches on-chain get_muxed_strkey!)`);
  console.log(`  [Verified SEP-7]  Payment URI:  ${sep7Uri}`);

  // C.3 Rail 1: Direct SAC transfer of REAL Circle USDC straight to W... muxed contract address!
  const saBalBeforeW = await getTokenBalance(CONFIG.usdcSac, smartAccountId);
  const directWRes = await invokeContractAsAccount(
    clientKp,
    CONFIG.usdcSac,
    "transfer",
    [
      Address.fromString(clientKp.publicKey()).toScVal(),
      Address.fromString(localW1).toScVal(), // Protocol 30 CAP-84 W... recipient!
      nativeToScVal(inv1Amount, { type: "i128" }),
    ],
    "direct-cap84-w-transfer"
  );
  recordTx(
    `PROOF C (Rail 1): Direct Circle USDC Transfer to CAP-84 W... Address`,
    directWRes.hash,
    `to=${localW1}, amount=0.20 USDC`
  );

  const saBalAfterW = await getTokenBalance(CONFIG.usdcSac, smartAccountId);
  if (saBalAfterW - saBalBeforeW !== inv1Amount) {
    throw new Error(`Direct W... transfer did not credit underlying C... Smart Account balance!`);
  }
  const directEv = await findSacMuxedTransferEventViaRpc(
    directWRes.txRes.ledger,
    directWRes.txRes.ledger,
    directWRes.hash,
    invoiceId1
  );
  if (!directEv) {
    throw new Error(`RPC getEvents did not find SAC transfer event with to_muxed_id=${invoiceId1}!`);
  }
  console.log(
    `  [Verified RPC getEvents] Direct W... SAC transfer event carries to_muxed_id=${directEv.data.to_muxed_id} ` +
      `(amount=${directEv.data.amount}) -> credited C... balance +0.20 USDC!`
  );

  // Reconcile direct W... transfer on-chain via InvoiceRouter::record_muxed_settlement
  const reconcileRes = await invokeWithSmartAccountAuth({
    contractId: CONFIG.invoiceRouterId,
    fnName: "record_muxed_settlement",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(invoiceId1.toString())),
      Address.fromString(clientKp.publicKey()).toScVal(),
      nativeToScVal(inv1Amount, { type: "i128" }),
      xdr.ScVal.scvBytes(Buffer.from(directWRes.hash, "hex")),
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    label: "reconcile-muxed-settlement",
  });
  recordTx(
    `PROOF C: Reconcile Direct W... Settlement on InvoiceRouter (Invoice #${invoiceId1})`,
    reconcileRes.hash,
    `tx_hash_ref=${directWRes.hash}`
  );

  // C.4 Rail 2: Create Invoice #2 and pay atomically via InvoiceRouter::pay_invoice
  const inv2Amount = 2_500_000n; // 0.25 Circle USDC
  const createInv2Res = await invokeWithSmartAccountAuth({
    contractId: CONFIG.invoiceRouterId,
    fnName: "create_invoice",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      xdr.ScVal.scvString("Meridian API Quota #2"),
      Address.fromString(CONFIG.usdcSac).toScVal(),
      nativeToScVal(inv2Amount, { type: "i128" }),
      xdr.ScVal.scvString("Atomic pay_invoice CAP-84"),
      xdr.ScVal.scvU64(xdr.Uint64.fromString("0")),
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    label: "create-invoice-2",
  });
  const invoiceId2 = BigInt(scValToNative(createInv2Res.txRes.returnValue));
  recordTx(
    `PROOF C: Create Invoice #${invoiceId2} for Atomic pay_invoice`,
    createInv2Res.hash,
    `invoiceId=${invoiceId2}, expected=0.25 USDC`
  );

  // Prove replay of directWRes.hash fails with #5010 (TxAlreadySettled) on open invoiceId2
  const replayTxRefSim = await invokeWithSmartAccountAuth({
    contractId: CONFIG.invoiceRouterId,
    fnName: "record_muxed_settlement",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(invoiceId2.toString())),
      Address.fromString(clientKp.publicKey()).toScVal(),
      nativeToScVal(inv2Amount, { type: "i128" }),
      xdr.ScVal.scvBytes(Buffer.from(directWRes.hash, "hex")),
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    submit: false,
    label: "replay-tx-ref-check",
  });
  const replayTxRefErr = formatDiagnosticErrors(replayTxRefSim.recorded ?? replayTxRefSim.enforced);
  if (!replayTxRefErr.includes("5010")) {
    throw new Error(`Expected TxAlreadySettled (#5010) on tx_hash_ref replay, got: ${replayTxRefErr}`);
  }
  console.log(`  [PROOF C-NEG PASSED] Replaying tx_hash_ref rejected on-chain with #5010 (TxAlreadySettled)`);

  // Execute atomic InvoiceRouter::pay_invoice
  const saBalBeforeAtomic = await getTokenBalance(CONFIG.usdcSac, smartAccountId);
  const payInv2Res = await invokeContractAsAccount(
    clientKp,
    CONFIG.invoiceRouterId,
    "pay_invoice",
    [
      Address.fromString(clientKp.publicKey()).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(invoiceId2.toString())),
      nativeToScVal(inv2Amount, { type: "i128" }),
    ],
    "atomic-pay-invoice-2"
  );
  recordTx(
    `PROOF C (Rail 2): Atomic InvoiceRouter::pay_invoice (#${invoiceId2})`,
    payInv2Res.hash,
    `payer=${clientKp.publicKey()}, amount=0.25 USDC`
  );

  const saBalAfterAtomic = await getTokenBalance(CONFIG.usdcSac, smartAccountId);
  if (saBalAfterAtomic - saBalBeforeAtomic !== inv2Amount) {
    throw new Error("Atomic pay_invoice did not credit Smart Account balance!");
  }
  const atomicEv = await findSacMuxedTransferEventViaRpc(
    payInv2Res.txRes.ledger,
    payInv2Res.txRes.ledger,
    payInv2Res.hash,
    invoiceId2
  );
  if (!atomicEv) {
    throw new Error(`RPC getEvents did not find SAC transfer event with to_muxed_id=${invoiceId2}!`);
  }
  console.log(
    `  [Verified RPC getEvents] Atomic pay_invoice emitted SAC transfer with to_muxed_id=${atomicEv.data.to_muxed_id} ` +
      `(amount=${atomicEv.data.amount})!`
  );

  // Prove double-pay replay fails with #5006 (InvoiceNotOpen)
  const doublePaySim = await simulateContractAsAccount(
    clientKp,
    CONFIG.invoiceRouterId,
    "pay_invoice",
    [
      Address.fromString(clientKp.publicKey()).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(invoiceId2.toString())),
      nativeToScVal(inv2Amount, { type: "i128" }),
    ]
  );
  const doublePayErr = formatDiagnosticErrors(doublePaySim);
  if (!rpc.Api.isSimulationError(doublePaySim) || !doublePayErr.includes("5006")) {
    throw new Error(`Expected InvoiceNotOpen (#5006) on double-pay, got: ${doublePayErr}`);
  }
  console.log(`  [PROOF C-NEG PASSED] Double-pay replay rejected on-chain with #5006 (InvoiceNotOpen)`);

  // --------------------------------------------------------------------------
  // PROOF D: Live 3-Oracle Fail-Closed Guard (Reflector + RedStone + Chainlink)
  // --------------------------------------------------------------------------
  console.log("\n--- [PROOF D] Live 3-Oracle Fail-Closed Guard (USDC, XLM, EURC) ---");
  const oracleSummary = {};
  for (const [sym, assetId] of [
    ["USDC", CONFIG.usdcSac],
    ["XLM", CONFIG.xlmSac],
    ["EURC", CONFIG.eurcSac],
  ]) {
    const inspection = await readContractView(CONFIG.oracleGuardId, "inspect_asset", [
      Address.fromString(assetId).toScVal(),
    ]);
    const guarded = await readContractView(CONFIG.oracleGuardId, "assert_price", [
      Address.fromString(assetId).toScVal(),
    ]);
    if (!inspection.healthy || Number(guarded.valid_sources) < 3) {
      throw new Error(`OracleGuard not healthy for ${sym}: ${JSON.stringify(inspection)}`);
    }
    const readings = inspection.readings.map((r) => ({
      kind: r.source_kind,
      contract: r.contract,
      priceUsd: Number(r.normalized_price) / 1e14,
      timestamp: Number(r.timestamp),
      ageSecs: Number(r.age_secs),
      status: r.status,
    }));
    oracleSummary[sym] = {
      medianUsd: Number(guarded.price) / 1e14,
      rawMedian14d: guarded.price.toString(),
      validSources: Number(guarded.valid_sources),
      totalSources: Number(guarded.total_sources),
      spreadBps: Number(guarded.spread_bps),
      readings,
    };
    console.log(
      `  [LIVE 3-ORACLE] ${sym}: median=$${oracleSummary[sym].medianUsd.toFixed(6)} ` +
        `(${guarded.valid_sources}/${guarded.total_sources} fresh, spread=${guarded.spread_bps} bps)`
    );
    for (const r of readings) {
      console.log(
        `     - source=${r.contract.slice(0, 10)}... price=$${r.priceUsd.toFixed(6)} ts=${r.timestamp} age=${r.ageSecs}s`
      );
    }
  }

  const usdcToEurcQuote = await readContractView(CONFIG.oracleGuardId, "quote_min_out", [
    Address.fromString(CONFIG.usdcSac).toScVal(),
    Address.fromString(CONFIG.eurcSac).toScVal(),
    nativeToScVal(10_000_000n, { type: "i128" }), // 1.00 USDC
    xdr.ScVal.scvU32(200), // 2% slippage
  ]);
  const liveEurcPerUsdc = Number(usdcToEurcQuote.fair_out) / 1e7;
  console.log(
    `  [LIVE ORACLE QUOTE] 1.0000000 USDC -> fair=${liveEurcPerUsdc.toFixed(7)} EURC ` +
      `(min@200bps=${Number(usdcToEurcQuote.min_acceptable_out) / 1e7} EURC)`
  );

  // --------------------------------------------------------------------------
  // PROOF E: Live XOXNO Circle-USDC Yield from Real OZ v0.8.0 Smart Account
  // --------------------------------------------------------------------------
  console.log("\n--- [PROOF E] Live XOXNO Circle-USDC Yield (Hub 1 Core) from Smart Account ---");
  const bufferAmount = 100_000_000n; // 10.0000000 USDC liquid operating buffer
  const setBufRes = await invokeWithSmartAccountAuth({
    contractId: CONFIG.defiRouterId,
    fnName: "set_buffer",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(CONFIG.usdcSac).toScVal(),
      nativeToScVal(bufferAmount, { type: "i128" }),
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    label: "set-buffer-10usdc",
  });
  recordTx("PROOF E: Set Smart Account USDC Buffer = 10.00 USDC", setBufRes.hash, `buffer=10 USDC`);

  const saBalBeforeSupply = await getTokenBalance(CONFIG.usdcSac, smartAccountId);
  const expectedExcess = saBalBeforeSupply - bufferAmount;
  console.log(
    `  [Yield] Smart Account USDC balance=${Number(saBalBeforeSupply) / 1e7} USDC, buffer=10.00 USDC -> expected excess=${Number(expectedExcess) / 1e7} USDC`
  );

  const supplyRes = await invokeWithSmartAccountAuth({
    contractId: CONFIG.defiRouterId,
    fnName: "supply_excess",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(CONFIG.usdcSac).toScVal(),
      xdr.ScVal.scvU32(1), // Hub 1 Core
      xdr.ScVal.scvU32(1), // Spoke 1 Core
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    label: "xoxno-supply-excess",
  });
  const supplyAction = scValToNative(supplyRes.txRes.returnValue);
  recordTx(
    "PROOF E: Supply Excess Circle USDC into LIVE XOXNO Lending (OracleGuard Protected)",
    supplyRes.hash,
    `xoxno_account_id=${supplyAction.xoxno_account_id}, supplied=${Number(supplyAction.amount) / 1e7} USDC, collateral=${Number(supplyAction.current_collateral) / 1e7} USDC`
  );

  const saBalAfterSupply = await getTokenBalance(CONFIG.usdcSac, smartAccountId);
  const posView = await readContractView(CONFIG.defiRouterId, "get_yield_position", [
    Address.fromString(smartAccountId).toScVal(),
    Address.fromString(CONFIG.usdcSac).toScVal(),
  ]);
  console.log(
    `  [Verified XOXNO Position] saBalance=${Number(saBalAfterSupply) / 1e7} USDC | ` +
      `xoxno_account_id=${posView.xoxno_account_id} | current_collateral=${Number(posView.current_collateral) / 1e7} USDC | ` +
      `supply_index(RAY)=${posView.supply_index}`
  );
  if (
    saBalAfterSupply !== bufferAmount ||
    BigInt(posView.xoxno_account_id) <= 0n ||
    BigInt(posView.current_collateral) <= 0n
  ) {
    throw new Error(`XOXNO supply position check failed: ${JSON.stringify(posView)}`);
  }

  // Withdraw full yield position back to Smart Account directly from XOXNO Pool
  const withdrawRes = await invokeWithSmartAccountAuth({
    contractId: CONFIG.defiRouterId,
    fnName: "withdraw_yield",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(CONFIG.usdcSac).toScVal(),
      xdr.ScVal.scvU32(1), // Hub 1 Core
      nativeToScVal(MAX_I128, { type: "i128" }), // XOXNO full-exit sentinel (burns NFT, zero dust)
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    label: "xoxno-withdraw-yield",
  });
  const withdrawAction = scValToNative(withdrawRes.txRes.returnValue);
  recordTx(
    "PROOF E: Withdraw Circle USDC Yield Position from LIVE XOXNO Lending -> Smart Account",
    withdrawRes.hash,
    `withdrawn=${Number(withdrawAction.amount) / 1e7} USDC, account_closed=${withdrawAction.account_closed}`
  );

  const saBalAfterWithdraw = await getTokenBalance(CONFIG.usdcSac, smartAccountId);
  console.log(
    `  [Verified Yield Return] Smart Account USDC balance restored to ${Number(saBalAfterWithdraw) / 1e7} USDC (account_closed=${withdrawAction.account_closed})`
  );
  if (saBalAfterWithdraw < saBalBeforeSupply - 10n || !withdrawAction.account_closed) {
    throw new Error(
      `Expected Smart Account USDC restored (~${saBalBeforeSupply}) and account_closed=true, got bal=${saBalAfterWithdraw}, closed=${withdrawAction.account_closed}`
    );
  }

  // --------------------------------------------------------------------------
  // PROOF F: Live Oracle-Guarded AMM Swap-and-Pay (USDC -> EURC)
  // --------------------------------------------------------------------------
  console.log("\n--- [PROOF F] Live Oracle-Guarded AMM Swap-and-Pay (USDC -> EURC) ---");
  const supplierKp = Keypair.random();
  await fundViaFriendbot(supplierKp, "European EURC Supplier");
  await addTrustlines(supplierKp, [EURC_ASSET], "European EURC Supplier");

  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);

  // F(i) FAIL-CLOSED PROOF: Public Soroswap Testnet USDC/EURC pool (CDA3ZNR4...) is skewed (~0.0006 EURC/USDC)!
  const skewedSim = await invokeWithSmartAccountAuth({
    contractId: CONFIG.defiRouterId,
    fnName: "swap_and_pay",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(supplierKp.publicKey()).toScVal(),
      Address.fromString(CONFIG.usdcSac).toScVal(),
      Address.fromString(CONFIG.eurcSac).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }), // 1.00 USDC
      xdr.ScVal.scvU32(200), // 2.00% max slippage
      xdr.ScVal.scvVec([
        Address.fromString(CONFIG.usdcSac).toScVal(),
        Address.fromString(CONFIG.eurcSac).toScVal(),
      ]),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(deadline.toString())),
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    submit: false,
    label: "skewed-pool-fail-closed",
  });
  const skewedDiag = formatDiagnosticErrors(skewedSim.recorded ?? skewedSim.enforced);
  if (!skewedDiag.includes("7021")) {
    throw new Error(`Expected SwapPriceGuardRefused (#7021) on skewed public pool, got: ${skewedDiag}`);
  }
  console.log(
    `  [PROOF F(i) FAIL-CLOSED PASSED] Skewed public Soroswap USDC/EURC pool REFUSED on-chain with #7021 (SwapPriceGuardRefused)!`
  );

  // F(ii) PASSING SWAP-AND-PAY PROOF AT REAL LIVE ORACLE PARITY (~0.934 EURC/USDC)
  // Step 1: Acquire REAL official Circle Testnet EURC on-chain (Friendbot XLM -> SDEX USDC -> Public Soroswap EURC)
  console.log("\n  [PROOF F(ii)] Acquiring REAL Official Circle Testnet EURC & Seeding Canonical Soroswap Parity Pool...");
  const lpKp = Keypair.random();
  await fundViaFriendbot(lpKp, "Parity Pool LP");
  await addTrustlines(lpKp, [USDC_ASSET, EURC_ASSET], "Parity Pool LP");
  await acquireCircleUsdcViaSdex(lpKp, "2200", "Parity Pool LP");

  const buyEurcRes = await invokeContractAsAccount(
    lpKp,
    CONFIG.soroswapRouter,
    "swap_exact_tokens_for_tokens",
    [
      nativeToScVal(20_000_000_000n, { type: "i128" }), // 2,000 REAL Circle USDC
      nativeToScVal(1n, { type: "i128" }),
      xdr.ScVal.scvVec([
        Address.fromString(CONFIG.usdcSac).toScVal(),
        Address.fromString(CONFIG.eurcSac).toScVal(),
      ]),
      Address.fromString(lpKp.publicKey()).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(deadline.toString())),
    ],
    "acquire-real-circle-eurc-soroswap"
  );
  const acquiredEurcBal = await getTokenBalance(CONFIG.eurcSac, lpKp.publicKey());
  recordTx(
    "Acquire REAL Official Circle Testnet EURC via Live Public Soroswap",
    buyEurcRes.hash,
    `acquired=${Number(acquiredEurcBal) / 1e7} REAL Circle EURC`
  );
  if (acquiredEurcBal < 5_000_000n) {
    throw new Error(`Expected >= 0.50 REAL Circle EURC acquired, got ${acquiredEurcBal}`);
  }

  // Step 2: Deploy unmodified canonical Soroswap v1 Factory & Router (using exact live Testnet WASM hashes)
  //         and seed USDC/EURC pool at exact live 3-oracle parity using REAL Circle USDC + REAL Circle EURC!
  const parityFactory = await deployContractFromWasmHash(
    deployerKp,
    SOROSWAP_CANONICAL_WASMS.factory,
    [],
    "deploy-canonical-soroswap-parity-factory"
  );
  await invokeContractAsAccount(
    deployerKp,
    parityFactory.contractId,
    "initialize",
    [
      Address.fromString(deployerKp.publicKey()).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(SOROSWAP_CANONICAL_WASMS.pair, "hex")),
    ],
    "init-parity-factory"
  );

  const parityRouter = await deployContractFromWasmHash(
    deployerKp,
    SOROSWAP_CANONICAL_WASMS.router,
    [],
    "deploy-canonical-soroswap-parity-router"
  );
  await invokeContractAsAccount(
    deployerKp,
    parityRouter.contractId,
    "initialize",
    [Address.fromString(parityFactory.contractId).toScVal()],
    "init-parity-router"
  );

  // Compute exact parity seed amounts from live OracleGuard quote:
  // seedEurc = 90% of acquired real Circle EURC (e.g. ~0.83 EURC),
  // seedUsdc = seedEurc * price_eurc / price_usdc (exact oracle parity!)
  const seedEurc = (acquiredEurcBal * 95n) / 100n;
  const seedUsdc =
    (seedEurc * BigInt(usdcToEurcQuote.price_out)) / BigInt(usdcToEurcQuote.price_in);

  const addLiqRes = await invokeContractAsAccount(
    lpKp,
    parityRouter.contractId,
    "add_liquidity",
    [
      Address.fromString(CONFIG.usdcSac).toScVal(),
      Address.fromString(CONFIG.eurcSac).toScVal(),
      nativeToScVal(seedUsdc, { type: "i128" }),
      nativeToScVal(seedEurc, { type: "i128" }),
      nativeToScVal(1n, { type: "i128" }),
      nativeToScVal(1n, { type: "i128" }),
      Address.fromString(lpKp.publicKey()).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(deadline.toString())),
    ],
    "seed-parity-usdc-eurc-pool"
  );
  const parityPairId = await readContractView(parityRouter.contractId, "router_pair_for", [
    Address.fromString(CONFIG.usdcSac).toScVal(),
    Address.fromString(CONFIG.eurcSac).toScVal(),
  ]);
  recordTx(
    "Seed Canonical Soroswap USDC/EURC Pool at Live 3-Oracle Parity (REAL Circle USDC+EURC)",
    addLiqRes.hash,
    `router=${parityRouter.contractId}, pair=${parityPairId}, seed=${Number(seedUsdc) / 1e7} USDC / ${Number(seedEurc) / 1e7} EURC`
  );

  // Step 3: Deploy MeridianDeFiRouter (same audited WASM) wired to live OracleGuard + parity Soroswap Router
  const defiRouterWasmHash = "73a0d61897c39f6141fd4aa0cd33b69298d5e7c726bbbafdc50260f0d4803d9f";
  const parityDefiRouter = await deployContractFromWasmHash(
    deployerKp,
    defiRouterWasmHash,
    [
      Address.fromString(CONFIG.oracleGuardId).toScVal(),
      Address.fromString(CONFIG.xoxnoController).toScVal(),
      Address.fromString(CONFIG.xoxnoPositionNft).toScVal(),
      Address.fromString(parityRouter.contractId).toScVal(),
    ],
    "deploy-parity-defi-router"
  );
  recordTx(
    "Deploy MeridianDeFiRouter Wired to Live OracleGuard + Parity Soroswap Pool",
    parityDefiRouter.hash,
    `parityDefiRouter=${parityDefiRouter.contractId}`
  );

  // Step 4: Execute REAL Oracle-Guarded swap_and_pay (0.01 REAL Circle USDC -> REAL Circle EURC)
  //         from our OpenZeppelin v0.8.0 Smart Account straight to European Supplier!
  const swapInUsdc = 100_000n; // 0.0100000 Circle USDC (~1.1% pool depth -> passes tight 2.5% slippage guard!)
  const supplierEurcBefore = await getTokenBalance(CONFIG.eurcSac, supplierKp.publicKey());

  const swapPayRes = await invokeWithSmartAccountAuth({
    contractId: parityDefiRouter.contractId,
    fnName: "swap_and_pay",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(supplierKp.publicKey()).toScVal(),
      Address.fromString(CONFIG.usdcSac).toScVal(),
      Address.fromString(CONFIG.eurcSac).toScVal(),
      nativeToScVal(swapInUsdc, { type: "i128" }),
      xdr.ScVal.scvU32(250), // 2.50% max slippage vs live 3-oracle median!
      xdr.ScVal.scvVec([
        Address.fromString(CONFIG.usdcSac).toScVal(),
        Address.fromString(CONFIG.eurcSac).toScVal(),
      ]),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(deadline.toString())),
    ],
    smartAccountId,
    ruleId: 0,
    ownerSignerScVal,
    ownerKp,
    label: "oracle-guarded-swap-and-pay-usdc-eurc",
  });
  const swapResult = scValToNative(swapPayRes.txRes.returnValue);
  const supplierEurcAfter = await getTokenBalance(CONFIG.eurcSac, supplierKp.publicKey());
  const eurcDelivered = supplierEurcAfter - supplierEurcBefore;

  if (eurcDelivered <= 0n || eurcDelivered !== BigInt(swapResult.amount_out)) {
    throw new Error(
      `Supplier EURC delivery mismatch: balanceDelta=${eurcDelivered} vs result=${swapResult.amount_out}`
    );
  }
  recordTx(
    "PROOF F(ii): Oracle-Guarded Swap-and-Pay (REAL Circle USDC -> REAL Circle EURC -> Supplier)",
    swapPayRes.hash,
    `in=0.0100000 USDC, out=${Number(eurcDelivered) / 1e7} REAL Circle EURC, fair=${Number(swapResult.fair_out) / 1e7}, min=${Number(swapResult.min_acceptable_out) / 1e7}, supplier=${supplierKp.publicKey()}`
  );

  // --------------------------------------------------------------------------
  // FINAL SUMMARY
  // --------------------------------------------------------------------------
  console.log("\n=======================================================================");
  console.log("  ALL PHASE 2 LIVE STELLAR TESTNET E2E PROOFS PASSED (100% REAL!)");
  console.log("=======================================================================");
  console.log(
    JSON.stringify(
      {
        smartAccountId,
        smartAccountExplorer: `${EXPLORER_CONTRACT}/${smartAccountId}`,
        contracts: {
          invoiceRouter: CONFIG.invoiceRouterId,
          oracleGuard: CONFIG.oracleGuardId,
          defiRouterPrimary: CONFIG.defiRouterId,
          defiRouterParity: parityDefiRouter.contractId,
          paritySoroswapRouter: parityRouter.contractId,
          paritySoroswapPair: parityPairId,
        },
        proofC: {
          invoiceId1: invoiceId1.toString(),
          muxedWAddress: localW1,
          sep7Uri,
          directMuxedEventId: directEv.data.to_muxed_id.toString(),
          invoiceId2: invoiceId2.toString(),
          atomicMuxedEventId: atomicEv.data.to_muxed_id.toString(),
          replayTxRefError: "#5010 (TxAlreadySettled)",
          doublePayError: "#5006 (InvoiceNotOpen)",
        },
        proofD: oracleSummary,
        proofE: {
          xoxnoAccountId: supplyAction.xoxno_account_id.toString(),
          suppliedUsdc: Number(supplyAction.amount) / 1e7,
          withdrawnUsdc: Number(withdrawAction.amount) / 1e7,
          accountClosed: withdrawAction.account_closed,
        },
        proofF: {
          skewedPoolFailClosedError: "#7021 (SwapPriceGuardRefused)",
          passingSwapInUsdc: Number(swapInUsdc) / 1e7,
          passingSwapOutEurc: Number(eurcDelivered) / 1e7,
          oracleFairOutEurc: Number(swapResult.fair_out) / 1e7,
          oracleMinOutEurc: Number(swapResult.min_acceptable_out) / 1e7,
          supplierAccount: supplierKp.publicKey(),
        },
        transactions: txLog,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("\n[FATAL] Phase 2 E2E verification failed:", err);
  process.exit(1);
});
