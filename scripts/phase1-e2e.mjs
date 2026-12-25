#!/usr/bin/env node
/**
 * Meridian Phase 1 — Live Stellar Testnet End-to-End Verification Script
 *
 * STRICT ZERO-MOCK PROOF ON LIVE STELLAR TESTNET (Protocol 30):
 * 1. Deploys a REAL OpenZeppelin v0.8.0 Smart Account using canonical WASM
 *    `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
 *    and canonical Ed25519 verifier `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4`.
 * 2. Funds a fresh client G-account via Friendbot, adds official Circle Testnet
 *    USDC trustline (`USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`),
 *    swaps real XLM -> real official Circle Testnet USDC on live Horizon Testnet SDEX,
 *    and transfers real Circle USDC (`CBIELTK6...`) into the Smart Account.
 * 3. PROOF A — Protocol 30 ML-DSA-65 Post-Quantum Recovery:
 *    - Generates a real ML-DSA-65 keypair with `@noble/post-quantum/ml-dsa.js`.
 *    - Registers `Signer::External(MLDSA_VERIFIER_ID, sha256(pk))` via `add_context_rule`.
 *    - Verifies our client-side `AuthDigestPreimage` digest matches on-chain `auth_digest()`.
 *    - Executes a REAL on-chain Circle USDC transfer authorized ONLY by ML-DSA-65
 *      (`context: "meridian-mldsa-v1"`).
 *    - Proves via live Testnet enforcing simulation that a 1-byte tampered ML-DSA
 *      signature FAILS authorization on-chain.
 * 4. PROOF B — x402-Compatible `MeridianAgentPolicy`:
 *    - Creates allowlisted merchant & non-allowlisted G-accounts (Friendbot + USDC trustline).
 *    - Installs an expiring External Ed25519 agent session key + `ContextRule::CallContract(USDC_SAC)`
 *      with deployed `MeridianAgentPolicy` (`max_per_tx = 2 USDC`, `daily_limit = 5 USDC`,
 *      `allowed_merchants = [merchant]`).
 *    - Executes a REAL `USDC_SAC.transfer(smartAccount, merchant, 1 USDC)` signed ONLY by
 *      the agent session key.
 *    - CRITICAL X402 CHECK: Inspects BOTH enforcing simulation diagnostic events AND
 *      confirmed on-chain `resultMetaXdr` contract events to PROVE **EXACTLY 1** contract
 *      event (`transfer` on `CBIELTK6...`) was emitted — ZERO policy events!
 *    - Proves via live Testnet simulation:
 *        (i)   3 USDC transfer (> 2 USDC per-tx cap) FAILS with `Error(Contract, #4019)` (`PerTxCapExceeded`)
 *        (ii)  1 USDC transfer to non-allowlisted address FAILS with `Error(Contract, #4017)` (`MerchantNotAllowed`)
 *        (iii) Owner executes REAL on-chain `MeridianAgentPolicy.revoke(...)` tx
 *        (iv)  Next 1 USDC transfer to allowlisted merchant FAILS with `Error(Contract, #4009)` (`PolicyRevoked`)
 */

import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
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
const MLDSA_CONTEXT = new TextEncoder().encode("meridian-mldsa-v1");

function requireEnv(name) {
  const v = process.env[name]?.trim();
  if (!v) {
    throw new Error(`Missing required environment variable ${name} in .env — run deploy-phase1.mjs first.`);
  }
  return v;
}

const CONFIG = {
  networkPassphrase: requireEnv("STELLAR_NETWORK_PASSPHRASE"),
  rpcUrl: requireEnv("SOROBAN_RPC_URL"),
  horizonUrl: requireEnv("HORIZON_URL"),
  usdcIssuer: requireEnv("USDC_ISSUER"),
  usdcSac: requireEnv("USDC_SAC"),
  ozSmartAccountWasmHash: requireEnv("OZ_SMART_ACCOUNT_WASM_HASH"),
  ozEd25519Verifier: requireEnv("OZ_ED25519_VERIFIER"),
  deployerSecret: requireEnv("TESTNET_DEPLOYER_SECRET"),
  mldsaVerifierId: requireEnv("MLDSA_VERIFIER_ID"),
  agentPolicyId: requireEnv("AGENT_POLICY_ID"),
};

const rpcServer = new rpc.Server(CONFIG.rpcUrl);
const horizonServer = new Horizon.Server(CONFIG.horizonUrl);
const deployerKp = Keypair.fromSecret(CONFIG.deployerSecret);
const USDC_ASSET = new Asset("USDC", CONFIG.usdcIssuer);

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
// ScVal & OpenZeppelin v0.8.0 Smart Account Encoding Helpers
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

function contextRuleTypeDefaultScVal() {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Default")]);
}

function contextRuleTypeCallContractScVal(contractId) {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("CallContract"),
    Address.fromString(contractId).toScVal(),
  ]);
}

function buildAuthDigestPreimageScVal(smartAccountId, signaturePayload, contextRuleIds) {
  // Alphabetical ScMap key order: account, context_rule_ids, signature_payload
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

function buildAgentPolicyInstallParamsScVal({
  asset,
  maxPerTx,
  dailyLimit,
  periodLedgers,
  allowedMerchants,
  expiryLedger,
}) {
  // Strictly lexicographical key order required by Soroban ScMap host invariant:
  // 1. allowed_merchants, 2. asset, 3. daily_limit, 4. expiry_ledger, 5. max_per_tx, 6. period_ledgers
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("allowed_merchants"),
      val: xdr.ScVal.scvVec(allowedMerchants.map((addr) => Address.fromString(addr).toScVal())),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("asset"),
      val: Address.fromString(asset).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("daily_limit"),
      val: nativeToScVal(dailyLimit, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("expiry_ledger"),
      val: xdr.ScVal.scvU32(expiryLedger),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_per_tx"),
      val: nativeToScVal(maxPerTx, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("period_ledgers"),
      val: xdr.ScVal.scvU32(periodLedgers),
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
// Network & Transaction Execution Helpers
// ============================================================================

async function fundViaFriendbot(keypair, label) {
  const pub = keypair.publicKey();
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(pub)}`);
  if (!res.ok) {
    throw new Error(`Friendbot funding failed for ${label} (${pub}): ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  console.log(`  [Friendbot] Funded ${label}: ${pub} (tx=${data.hash})`);
  return data.hash;
}

async function addUsdcTrustline(accountKp, label) {
  const acct = await horizonServer.loadAccount(accountKp.publicKey());
  const tx = new TransactionBuilder(acct, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset: USDC_ASSET }))
    .setTimeout(120)
    .build();
  tx.sign(accountKp);
  const res = await horizonServer.submitTransaction(tx);
  recordTx(`Add Circle USDC trustline (${label})`, res.hash, `account=${accountKp.publicKey()}`);
  return res.hash;
}

async function readContractView(contractId, fnName, args = []) {
  const source = await rpcServer.getAccount(deployerKp.publicKey());
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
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
    throw new Error(`Read simulation ${contractId}.${fnName} failed: ${sim.error}`);
  }
  return sim.result.retval;
}

async function getUsdcBalance(address) {
  const retval = await readContractView(CONFIG.usdcSac, "balance", [
    Address.fromString(address).toScVal(),
  ]);
  return scValToNative(retval);
}

async function submitSignedSorobanTx(tx, signers, label) {
  for (const kp of signers) {
    tx.sign(kp);
  }
  const sendRes = await rpcServer.sendTransaction(tx);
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

/**
 * Full OpenZeppelin v0.8.0 Smart Account 4-step authorization pipeline:
 * 1. Recording simulation -> obtains auth entries (V2 address credentials)
 * 2. Signs smartAccountId's auth entry with custom OZ v0.8.0 AuthPayload
 *    (`AuthDigestPreimage` -> `sha256` -> External verifier signer(s))
 * 3. Enforcing simulation (`authMode = "enforce"`) -> executes `__check_auth`
 *    + verifier + policies and meters real CPU/mem resources
 * 4. If `submit === true`, assembles tx with enforced resources, signs envelope
 *    with `feePayer`, submits live to Testnet, and returns tx hash + meta + events.
 */
async function invokeWithSmartAccountAuth({
  contractId,
  fnName,
  args,
  smartAccountId,
  ruleId,
  signDigestFn, // async (authDigest32Bytes, preimageScVal) => Array<{ signerScVal, sigBytes }>
  feePayer = deployerKp,
  submit = true,
  verifyDigestOnChain = false,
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

  // Step 1: Recording simulation
  const recTx = await buildTx();
  const recorded = await rpcServer.simulateTransaction(recTx);
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    throw new Error(`[${label}] Recording simulation failed: ${recorded.error}`);
  }

  const rawAuthEntries = recorded.result?.auth ?? [];
  const { sequence: latestLedger } = await rpcServer.getLatestLedger();
  const validUntil = latestLedger + 100;

  let signedCount = 0;
  // Step 2: Sign smart account auth entries using OZ v0.8.0 AuthDigestPreimage + AuthPayload
  const signedAuth = await Promise.all(
    rawAuthEntries.map(async (entry) => {
      const info = inspectAuthEntry(entry);
      if (info.address !== smartAccountId) {
        return entry;
      }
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
          const localDigest = hash(preimageScVal.toXdr());

          if (verifyDigestOnChain) {
            const onChainDigestVal = await readContractView(smartAccountId, "auth_digest", [
              preimageScVal,
            ]);
            const onChainDigest = Buffer.from(scValToNative(onChainDigestVal));
            if (!Buffer.from(localDigest).equals(onChainDigest)) {
              throw new Error(
                `On-chain auth_digest mismatch! local=${Buffer.from(localDigest).toString(
                  "hex"
                )} vs onChain=${onChainDigest.toString("hex")}`
              );
            }
            console.log(
              `  [Verified] Local AuthDigestPreimage SHA-256 matches on-chain smartAccount.auth_digest(): ${Buffer.from(
                localDigest
              ).toString("hex")}`
            );
          }

          const signerEntries = await signDigestFn(localDigest, preimageScVal);
          const signatureScVal = buildAuthPayloadScVal(contextRuleIds, signerEntries);
          return { signatureScVal };
        },
        validUntil,
        CONFIG.networkPassphrase
      );
    })
  );

  if (signedCount === 0) {
    throw new Error(`[${label}] Expected at least 1 auth entry for smart account ${smartAccountId}, got 0`);
  }

  // Step 3: Enforcing simulation (actually runs __check_auth, verifiers, and policies!)
  const signedTx = await buildTx(signedAuth);
  const enforced = await rpcServer.simulateTransaction(signedTx, undefined, "enforce");

  if (!submit) {
    return { enforced, signedTx };
  }

  if (!rpc.Api.isSimulationSuccess(enforced)) {
    throw new Error(`[${label}] Enforcing simulation failed: ${enforced.error}`);
  }

  // Step 4: Assemble with enforced resources, sign envelope with fee payer, submit
  const assembled = rpc.assembleTransaction(signedTx, enforced).build();
  const { hash: txHash, txRes } = await submitSignedSorobanTx(assembled, [feePayer], label);
  return { hash: txHash, txRes, enforced };
}

// ============================================================================
// Event Inspection Helpers (x402 Facilitator Compatibility Audit)
// ============================================================================

function isContractEventType(evType, expectedName) {
  return evType === expectedName || evType?.name === expectedName;
}

function decodeContractEvent(ev) {
  const contractId = ev.contractId
    ? StrKey.encodeContract(ev.contractId.toBytes())
    : null;
  const v0 = ev.body.v0;
  const topics = (v0.topics ?? []).map((t) => {
    try {
      return scValToNative(t);
    } catch {
      return t.type;
    }
  });
  let data;
  try {
    data = scValToNative(v0.data);
  } catch {
    data = v0.data.type;
  }
  return { contractId, type: ev.type?.name ?? ev.type, topics, data };
}

function extractSimContractEvents(enforcedSim) {
  const diagEvents = enforcedSim.events ?? [];
  const contractEvents = [];
  for (const diag of diagEvents) {
    if (!diag.inSuccessfulContractCall) continue;
    if (isContractEventType(diag.event.type, "contract")) {
      contractEvents.push(decodeContractEvent(diag.event));
    }
  }
  return contractEvents;
}

function extractTxMetaContractEvents(resultMetaXdr) {
  const contractEvents = [];
  const meta = resultMetaXdr;
  if (meta.type === "v3" && meta.v3?.sorobanMeta) {
    for (const ev of meta.v3.sorobanMeta.events ?? []) {
      if (isContractEventType(ev.type, "contract")) {
        contractEvents.push(decodeContractEvent(ev));
      }
    }
  } else if (meta.type === "v4" && meta.v4) {
    // In Protocol 23+/30 TransactionMetaV4, operation contract events live in
    // `v4.operations[i].events` (whereas `v4.events` holds CAP-67 XLM fee events).
    for (const op of meta.v4.operations ?? []) {
      for (const ev of op.events ?? []) {
        if (isContractEventType(ev.type, "contract")) {
          contractEvents.push(decodeContractEvent(ev));
        }
      }
    }
  }
  return contractEvents;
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
    if (isContractEventType(diag.event.type, "diagnostic")) {
      const topics = (diag.event.body.v0.topics ?? []).map(scValSummary);
      const data = scValSummary(diag.event.body.v0.data);
      lines.push(`diag([${topics.join(", ")}]): ${data}`);
    }
  }
  return lines.join(" | ");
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

// ============================================================================
// Main Live Testnet E2E Verification Pipeline
// ============================================================================

async function main() {
  console.log("=======================================================================");
  console.log("  MERIDIAN PHASE 1 — LIVE STELLAR TESTNET END-TO-END PROOF (ZERO MOCKS)");
  console.log("=======================================================================");

  const latest = await rpcServer.getLatestLedger();
  console.log(`[Network]   Testnet RPC: ${CONFIG.rpcUrl}`);
  console.log(`[Network]   Ledger: ${latest.sequence} | Protocol Version: ${latest.protocolVersion}`);
  console.log(`[Contracts] OZ SmartAccount WASM: ${CONFIG.ozSmartAccountWasmHash}`);
  console.log(`[Contracts] OZ Ed25519 Verifier:  ${CONFIG.ozEd25519Verifier}`);
  console.log(`[Contracts] Circle USDC SAC:      ${CONFIG.usdcSac}`);
  console.log(`[Contracts] MeridianMlDsaVerifier:${CONFIG.mldsaVerifierId}`);
  console.log(`[Contracts] MeridianAgentPolicy:  ${CONFIG.agentPolicyId}`);

  // --------------------------------------------------------------------------
  // STEP 1: Deploy REAL OpenZeppelin v0.8.0 Smart Account on Stellar Testnet
  // --------------------------------------------------------------------------
  console.log("\n--- [STEP 1] Deploy Canonical OpenZeppelin v0.8.0 Smart Account ---");
  const ownerKp = Keypair.random();
  const ownerSignerScVal = externalSignerScVal(CONFIG.ozEd25519Verifier, ownerKp.rawPublicKey());
  const saSalt = crypto.randomBytes(32);
  const expectedSaId = deriveContractId(deployerKp.publicKey(), saSalt);

  const deploySaAccount = await rpcServer.getAccount(deployerKp.publicKey());
  const deploySaTx = new TransactionBuilder(deploySaAccount, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(
      Operation.createCustomContract({
        address: new Address(deployerKp.publicKey()),
        wasmHash: Buffer.from(CONFIG.ozSmartAccountWasmHash, "hex"),
        salt: saSalt,
        constructorArgs: [
          xdr.ScVal.scvVec([ownerSignerScVal]), // signers: Vec<Signer>
          xdr.ScVal.scvMap([]), // policies: Map<Address, Val>
        ],
      })
    )
    .setTimeout(120)
    .build();

  const preparedDeploySa = await rpcServer.prepareTransaction(deploySaTx);
  const deploySaRes = await submitSignedSorobanTx(
    preparedDeploySa,
    [deployerKp],
    "deploy-oz-smart-account"
  );
  const smartAccountId = deploySaRes.txRes.returnValue
    ? Address.fromScVal(deploySaRes.txRes.returnValue).toString()
    : expectedSaId;
  if (smartAccountId !== expectedSaId) {
    throw new Error(`SmartAccount ID mismatch: ${smartAccountId} vs ${expectedSaId}`);
  }
  recordTx(
    "Deploy OpenZeppelin v0.8.0 Smart Account",
    deploySaRes.hash,
    `smartAccount=${smartAccountId} (${EXPLORER_CONTRACT}/${smartAccountId})`
  );

  const initialRuleCount = scValToNative(
    await readContractView(smartAccountId, "get_context_rules_count")
  );
  console.log(`  [Verified] Smart Account active on-chain | context_rules_count = ${initialRuleCount}`);
  if (Number(initialRuleCount) !== 1) {
    throw new Error(`Expected 1 default rule on fresh Smart Account, got ${initialRuleCount}`);
  }

  // --------------------------------------------------------------------------
  // STEP 2: Real Friendbot + Live Horizon SDEX XLM -> Circle Testnet USDC -> Smart Account
  // --------------------------------------------------------------------------
  console.log("\n--- [STEP 2] Acquire REAL Official Circle Testnet USDC via Live SDEX ---");
  const clientKp = Keypair.random();
  await fundViaFriendbot(clientKp, "Client Funding Account");

  // Query live Horizon strict-receive paths for 25 real Circle Testnet USDC
  const pathUrl =
    `${CONFIG.horizonUrl}/paths/strict-receive` +
    `?source_assets=native` +
    `&destination_asset_type=credit_alphanum4` +
    `&destination_asset_code=USDC` +
    `&destination_asset_issuer=${CONFIG.usdcIssuer}` +
    `&destination_amount=25`;
  const pathRes = await fetch(pathUrl);
  if (!pathRes.ok) {
    throw new Error(`Horizon strict-receive path lookup failed: ${pathRes.status}`);
  }
  const pathJson = await pathRes.json();
  const bestPath = pathJson._embedded?.records?.[0];
  if (!bestPath) {
    throw new Error("No live Horizon Testnet SDEX path found for XLM -> Circle USDC");
  }
  const sdexPathAssets = (bestPath.path ?? []).map((p) =>
    p.asset_type === "native" ? Asset.native() : new Asset(p.asset_code, p.asset_issuer)
  );
  const sendMaxXlm = Math.max(500, Math.ceil(Number(bestPath.source_amount) * 2)).toString();
  console.log(
    `  [SDEX] Live Testnet quote: ${bestPath.source_amount} XLM -> 25.0000000 Circle USDC (hops=${sdexPathAssets.length})`
  );

  const clientHorizonAcct = await horizonServer.loadAccount(clientKp.publicKey());
  const swapTx = new TransactionBuilder(clientHorizonAcct, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset: USDC_ASSET }))
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: sendMaxXlm,
        destination: clientKp.publicKey(),
        destAsset: USDC_ASSET,
        destAmount: "25",
        path: sdexPathAssets,
      })
    )
    .setTimeout(120)
    .build();
  swapTx.sign(clientKp);
  const swapResult = await horizonServer.submitTransaction(swapTx);
  recordTx(
    "Horizon SDEX Swap (XLM -> 25 REAL Circle Testnet USDC)",
    swapResult.hash,
    `client=${clientKp.publicKey()}`
  );

  // Transfer 15 real Circle USDC from clientKp into Smart Account via USDC SAC
  const fundSaAmount = 150_000_000n; // 15.0000000 USDC
  const fundSaAcct = await rpcServer.getAccount(clientKp.publicKey());
  const fundSaTx = new TransactionBuilder(fundSaAcct, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: CONFIG.usdcSac,
        function: "transfer",
        args: [
          Address.fromString(clientKp.publicKey()).toScVal(),
          Address.fromString(smartAccountId).toScVal(),
          nativeToScVal(fundSaAmount, { type: "i128" }),
        ],
      })
    )
    .setTimeout(120)
    .build();
  const preparedFundSa = await rpcServer.prepareTransaction(fundSaTx);
  const fundSaRes = await submitSignedSorobanTx(
    preparedFundSa,
    [clientKp],
    "fund-smart-account-usdc"
  );
  recordTx(
    "Transfer 15 REAL Circle USDC into Smart Account",
    fundSaRes.hash,
    `to=${smartAccountId}, amount=15.0000000 USDC`
  );

  const saUsdcBal = await getUsdcBalance(smartAccountId);
  console.log(`  [Verified] Smart Account Circle USDC balance = ${Number(saUsdcBal) / 1e7} USDC (${saUsdcBal})`);
  if (saUsdcBal !== fundSaAmount) {
    throw new Error(`Expected Smart Account USDC balance ${fundSaAmount}, got ${saUsdcBal}`);
  }

  // --------------------------------------------------------------------------
  // STEP 3: PROOF A — Protocol 30 ML-DSA-65 Post-Quantum Recovery
  // --------------------------------------------------------------------------
  console.log("\n--- [STEP 3 / PROOF A] Protocol 30 ML-DSA-65 Post-Quantum Recovery ---");

  // 3.1 Generate real ML-DSA-65 keypair
  const mldsaSeed = crypto.randomBytes(32);
  const { publicKey: mldsaPk, secretKey: mldsaSk } = ml_dsa65.keygen(mldsaSeed);
  if (mldsaPk.length !== 1952 || mldsaSk.length !== 4032) {
    throw new Error(`Unexpected ML-DSA-65 key sizes: pk=${mldsaPk.length}, sk=${mldsaSk.length}`);
  }
  const mldsaKeyHash = crypto.createHash("sha256").update(mldsaPk).digest();
  console.log(
    `  [ML-DSA-65] Generated FIPS 204 keypair: pk=${mldsaPk.length}B, sk=${mldsaSk.length}B, sha256(pk)=${mldsaKeyHash.toString("hex")}`
  );

  const mldsaSignerScVal = externalSignerScVal(CONFIG.mldsaVerifierId, mldsaKeyHash);

  // 3.2 Owner adds ML-DSA-65 recovery rule (Rule 1, ContextRuleType::Default)
  // NOTE: During this tx, OZ Smart Account invokes MeridianMlDsaVerifier.batch_canonicalize_key on-chain!
  const addPqRuleRes = await invokeWithSmartAccountAuth({
    contractId: smartAccountId,
    fnName: "add_context_rule",
    args: [
      contextRuleTypeDefaultScVal(),
      xdr.ScVal.scvString("pq-recovery"),
      xdr.ScVal.scvVoid(), // valid_until = None
      xdr.ScVal.scvVec([mldsaSignerScVal]),
      xdr.ScVal.scvMap([]),
    ],
    smartAccountId,
    ruleId: 0, // Owner's Default Ed25519 rule
    verifyDigestOnChain: true,
    signDigestFn: async (authDigest) => [
      {
        signerScVal: ownerSignerScVal,
        sigBytes: ownerKp.sign(authDigest),
      },
    ],
    label: "add-mldsa-recovery-rule",
  });
  const pqRule = scValToNative(addPqRuleRes.txRes.returnValue);
  const pqRuleId = Number(pqRule.id);
  recordTx(
    "Register ML-DSA-65 External Signer on Smart Account (add_context_rule)",
    addPqRuleRes.hash,
    `ruleId=${pqRuleId}, verifier=${CONFIG.mldsaVerifierId}`
  );

  // 3.3 Execute REAL Circle USDC transfer authorized ONLY by ML-DSA-65!
  const pqTransferAmount = 10_000_000n; // 1.0000000 Circle USDC
  const clientBalBeforePq = await getUsdcBalance(clientKp.publicKey());

  const pqTransferRes = await invokeWithSmartAccountAuth({
    contractId: CONFIG.usdcSac,
    fnName: "transfer",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(clientKp.publicKey()).toScVal(),
      nativeToScVal(pqTransferAmount, { type: "i128" }),
    ],
    smartAccountId,
    ruleId: pqRuleId,
    verifyDigestOnChain: true,
    signDigestFn: async (authDigest) => {
      const rawSig = ml_dsa65.sign(authDigest, mldsaSk, { context: MLDSA_CONTEXT });
      if (rawSig.length !== 3309) {
        throw new Error(`Expected 3309-byte ML-DSA-65 signature, got ${rawSig.length}`);
      }
      // Local sanity verify before hitting Testnet
      const okLocal = ml_dsa65.verify(rawSig, authDigest, mldsaPk, { context: MLDSA_CONTEXT });
      if (!okLocal) throw new Error("Local ML-DSA-65 signature verification failed!");
      // Wire format: publicKey (1952B) || signature (3309B) = 5261B
      const sigData = Buffer.concat([Buffer.from(mldsaPk), Buffer.from(rawSig)]);
      return [{ signerScVal: mldsaSignerScVal, sigBytes: sigData }];
    },
    label: "mldsa65-usdc-transfer",
  });

  const clientBalAfterPq = await getUsdcBalance(clientKp.publicKey());
  if (clientBalAfterPq - clientBalBeforePq !== pqTransferAmount) {
    throw new Error("ML-DSA-65 transfer balance delta mismatch!");
  }
  recordTx(
    "PROOF A: Circle USDC Transfer Authorized ONLY by Protocol 30 ML-DSA-65",
    pqTransferRes.hash,
    `amount=1.0000000 USDC, context="meridian-mldsa-v1", sigData=5261B, to=${clientKp.publicKey()}`
  );

  // 3.4 Negative Proof A: 1-byte tampered ML-DSA-65 signature MUST FAIL on-chain enforcing simulation!
  const tamperedPqSim = await invokeWithSmartAccountAuth({
    contractId: CONFIG.usdcSac,
    fnName: "transfer",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(clientKp.publicKey()).toScVal(),
      nativeToScVal(pqTransferAmount, { type: "i128" }),
    ],
    smartAccountId,
    ruleId: pqRuleId,
    submit: false,
    signDigestFn: async (authDigest) => {
      const rawSig = ml_dsa65.sign(authDigest, mldsaSk, { context: MLDSA_CONTEXT });
      const sigData = Buffer.concat([Buffer.from(mldsaPk), Buffer.from(rawSig)]);
      // Flip 1 bit inside the 3309-byte signature section
      sigData[1952 + 42] ^= 0x01;
      return [{ signerScVal: mldsaSignerScVal, sigBytes: sigData }];
    },
    label: "mldsa65-tampered-sig-sim",
  });

  if (!rpc.Api.isSimulationError(tamperedPqSim.enforced)) {
    throw new Error("SECURITY FAILURE: 1-byte tampered ML-DSA-65 signature unexpectedly passed simulation!");
  }
  console.log(
    `  [PROOF A-NEG PASSED] 1-byte tampered ML-DSA-65 signature REJECTED on live Testnet:`
  );
  console.log(`       Error: ${tamperedPqSim.enforced.error}`);

  // --------------------------------------------------------------------------
  // STEP 4: PROOF B — x402-Compatible MeridianAgentPolicy
  // --------------------------------------------------------------------------
  console.log("\n--- [STEP 4 / PROOF B] x402-Compatible MeridianAgentPolicy ---");

  // 4.1 Create allowlisted merchant & non-allowlisted G-accounts + USDC trustlines
  const merchantKp = Keypair.random();
  const blockedKp = Keypair.random();
  await fundViaFriendbot(merchantKp, "Allowlisted Merchant");
  await fundViaFriendbot(blockedKp, "Non-Allowlisted Recipient");
  await addUsdcTrustline(merchantKp, "Allowlisted Merchant");
  await addUsdcTrustline(blockedKp, "Non-Allowlisted Recipient");

  // 4.2 Create expiring External Ed25519 agent session key + CallContract(USDC_SAC) rule
  //     with MeridianAgentPolicy (max_per_tx = 2 USDC, daily_limit = 5 USDC, allowed_merchants = [merchant])
  const agentKp = Keypair.random();
  const agentSignerScVal = externalSignerScVal(CONFIG.ozEd25519Verifier, agentKp.rawPublicKey());
  const { sequence: curLedger } = await rpcServer.getLatestLedger();
  const sessionValidUntil = curLedger + 17280; // ~24 hours

  const installParamsScVal = buildAgentPolicyInstallParamsScVal({
    asset: CONFIG.usdcSac,
    maxPerTx: 20_000_000n, // 2.0000000 USDC
    dailyLimit: 50_000_000n, // 5.0000000 USDC
    periodLedgers: 17280,
    allowedMerchants: [merchantKp.publicKey()],
    expiryLedger: 0,
  });

  const addAgentRuleRes = await invokeWithSmartAccountAuth({
    contractId: smartAccountId,
    fnName: "add_context_rule",
    args: [
      contextRuleTypeCallContractScVal(CONFIG.usdcSac),
      xdr.ScVal.scvString("agent-usdc-x402"),
      xdr.ScVal.scvU32(sessionValidUntil), // Some(valid_until)
      xdr.ScVal.scvVec([agentSignerScVal]),
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: Address.fromString(CONFIG.agentPolicyId).toScVal(),
          val: installParamsScVal,
        }),
      ]),
    ],
    smartAccountId,
    ruleId: 0, // Owner's Default rule installs agent session rule & policy
    signDigestFn: async (authDigest) => [
      {
        signerScVal: ownerSignerScVal,
        sigBytes: ownerKp.sign(authDigest),
      },
    ],
    label: "add-agent-policy-rule",
  });
  const agentRule = scValToNative(addAgentRuleRes.txRes.returnValue);
  const agentRuleId = Number(agentRule.id);
  recordTx(
    "Install Agent Session Rule + MeridianAgentPolicy (CallContract USDC)",
    addAgentRuleRes.hash,
    `ruleId=${agentRuleId}, validUntil=${sessionValidUntil}, maxPerTx=2 USDC, dailyLimit=5 USDC, merchant=${merchantKp.publicKey()}`
  );

  // Verify installed policy view on-chain
  const installedPolicy = scValToNative(
    await readContractView(CONFIG.agentPolicyId, "get_policy", [
      xdr.ScVal.scvU32(agentRuleId),
      Address.fromString(smartAccountId).toScVal(),
    ])
  );
  console.log(
    `  [Verified] On-chain get_policy(): asset=${installedPolicy.asset}, max_per_tx=${installedPolicy.max_per_tx}, daily_limit=${installedPolicy.daily_limit}, revoked=${installedPolicy.revoked}`
  );

  // 4.3 Execute REAL 1 USDC transfer signed ONLY by the agent session key!
  const agentTransferAmount = 10_000_000n; // 1.0000000 Circle USDC
  const agentTransferRes = await invokeWithSmartAccountAuth({
    contractId: CONFIG.usdcSac,
    fnName: "transfer",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(merchantKp.publicKey()).toScVal(),
      nativeToScVal(agentTransferAmount, { type: "i128" }),
    ],
    smartAccountId,
    ruleId: agentRuleId,
    signDigestFn: async (authDigest) => [
      {
        signerScVal: agentSignerScVal,
        sigBytes: agentKp.sign(authDigest),
      },
    ],
    label: "agent-1usdc-transfer",
  });

  recordTx(
    "PROOF B: 1 Circle USDC Transfer Signed ONLY by Agent Session Key (MeridianAgentPolicy Enforced)",
    agentTransferRes.hash,
    `merchant=${merchantKp.publicKey()}, amount=1.0000000 USDC`
  );

  const merchantBal = await getUsdcBalance(merchantKp.publicKey());
  if (merchantBal !== agentTransferAmount) {
    throw new Error(`Expected merchant balance ${agentTransferAmount}, got ${merchantBal}`);
  }
  const spentInPeriod = scValToNative(
    await readContractView(CONFIG.agentPolicyId, "get_spent_in_period", [
      xdr.ScVal.scvU32(agentRuleId),
      Address.fromString(smartAccountId).toScVal(),
    ])
  );
  const receipts = scValToNative(
    await readContractView(CONFIG.agentPolicyId, "get_receipts", [
      xdr.ScVal.scvU32(agentRuleId),
      Address.fromString(smartAccountId).toScVal(),
    ])
  );
  console.log(
    `  [Verified] Merchant USDC balance = ${Number(merchantBal) / 1e7} USDC | Policy spent_in_period = ${Number(spentInPeriod) / 1e7} USDC | Silent on-chain receipts = ${receipts.length}`
  );
  if (BigInt(spentInPeriod) !== agentTransferAmount || receipts.length !== 1) {
    throw new Error(`Policy state mismatch: spent=${spentInPeriod}, receipts=${receipts.length}`);
  }

  // 4.4 CRITICAL X402 CHECK: Prove ONLY 1 contract event (`transfer` on USDC_SAC) — ZERO policy events!
  console.log("\n--- [CRITICAL X402 EVENT AUDIT] ---");
  const simContractEvents = extractSimContractEvents(agentTransferRes.enforced);
  const metaContractEvents = extractTxMetaContractEvents(agentTransferRes.txRes.resultMetaXdr);

  console.log(`  [x402 Sim Events]  Contract events count = ${simContractEvents.length}`);
  for (const ev of simContractEvents) {
    console.log(`       contract=${ev.contractId} topics=${JSON.stringify(ev.topics)} data=${String(ev.data)}`);
  }
  console.log(`  [x402 Meta Events] Confirmed on-chain contract events count = ${metaContractEvents.length}`);
  for (const ev of metaContractEvents) {
    console.log(`       contract=${ev.contractId} topics=${JSON.stringify(ev.topics)} data=${String(ev.data)}`);
  }

  const assertSingleTransferEvent = (events, source) => {
    if (events.length !== 1) {
      throw new Error(
        `X402 VIOLATION (${source}): Expected EXACTLY 1 contract event, got ${events.length}: ${JSON.stringify(events)}`
      );
    }
    const ev = events[0];
    if (ev.contractId !== CONFIG.usdcSac) {
      throw new Error(`X402 VIOLATION (${source}): Expected contract ${CONFIG.usdcSac}, got ${ev.contractId}`);
    }
    if (ev.topics[0] !== "transfer") {
      throw new Error(`X402 VIOLATION (${source}): Expected topic[0] === "transfer", got ${ev.topics[0]}`);
    }
    if (ev.contractId === CONFIG.agentPolicyId) {
      throw new Error(`X402 VIOLATION (${source}): Policy contract emitted an event during enforce()!`);
    }
  };

  assertSingleTransferEvent(simContractEvents, "enforcing-simulation");
  assertSingleTransferEvent(metaContractEvents, "confirmed-tx-resultMetaXdr");
  console.log(
    "  [X402 AUDIT PASSED] EXACTLY 1 contract event emitted (SAC transfer on CBIELTK6...) — ZERO policy events!"
  );

  // 4.5 Negative Proof B(i): 3 USDC transfer (over 2 USDC per-tx cap) MUST FAIL with #4019
  const overCapSim = await invokeWithSmartAccountAuth({
    contractId: CONFIG.usdcSac,
    fnName: "transfer",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(merchantKp.publicKey()).toScVal(),
      nativeToScVal(30_000_000n, { type: "i128" }), // 3.0000000 USDC > 2 USDC cap
    ],
    smartAccountId,
    ruleId: agentRuleId,
    submit: false,
    signDigestFn: async (authDigest) => [
      {
        signerScVal: agentSignerScVal,
        sigBytes: agentKp.sign(authDigest),
      },
    ],
    label: "agent-3usdc-over-cap-sim",
  });
  if (!rpc.Api.isSimulationError(overCapSim.enforced)) {
    throw new Error("SECURITY FAILURE: 3 USDC transfer over per-tx cap unexpectedly passed!");
  }
  const overCapDiag = formatDiagnosticErrors(overCapSim.enforced);
  if (!overCapDiag.includes("4019")) {
    throw new Error(`Expected PerTxCapExceeded (#4019), got: ${overCapDiag}`);
  }
  console.log(`  [PROOF B(i) PASSED] 3 USDC transfer (> 2 USDC cap) REJECTED with #4019 (PerTxCapExceeded):`);
  console.log(`       Error: ${overCapSim.enforced.error}`);

  // 4.6 Negative Proof B(ii): Transfer to non-allowlisted address MUST FAIL with #4017
  const blockedMerchantSim = await invokeWithSmartAccountAuth({
    contractId: CONFIG.usdcSac,
    fnName: "transfer",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(blockedKp.publicKey()).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }), // 1 USDC to non-allowlisted address
    ],
    smartAccountId,
    ruleId: agentRuleId,
    submit: false,
    signDigestFn: async (authDigest) => [
      {
        signerScVal: agentSignerScVal,
        sigBytes: agentKp.sign(authDigest),
      },
    ],
    label: "agent-blocked-merchant-sim",
  });
  if (!rpc.Api.isSimulationError(blockedMerchantSim.enforced)) {
    throw new Error("SECURITY FAILURE: Transfer to non-allowlisted address unexpectedly passed!");
  }
  const blockedDiag = formatDiagnosticErrors(blockedMerchantSim.enforced);
  if (!blockedDiag.includes("4017")) {
    throw new Error(`Expected MerchantNotAllowed (#4017), got: ${blockedDiag}`);
  }
  console.log(`  [PROOF B(ii) PASSED] Non-allowlisted recipient REJECTED with #4017 (MerchantNotAllowed):`);
  console.log(`       Error: ${blockedMerchantSim.enforced.error}`);

  // 4.7 Kill-Switch Proof B(iii): Owner calls MeridianAgentPolicy.revoke() LIVE on-chain!
  const revokeRes = await invokeWithSmartAccountAuth({
    contractId: CONFIG.agentPolicyId,
    fnName: "revoke",
    args: [
      xdr.ScVal.scvU32(agentRuleId),
      Address.fromString(smartAccountId).toScVal(),
    ],
    smartAccountId,
    ruleId: 0, // Owner's Default Ed25519 rule
    signDigestFn: async (authDigest) => [
      {
        signerScVal: ownerSignerScVal,
        sigBytes: ownerKp.sign(authDigest),
      },
    ],
    label: "owner-revoke-agent-policy",
  });
  recordTx(
    "PROOF B(iii): Owner Instant Kill-Switch — MeridianAgentPolicy.revoke()",
    revokeRes.hash,
    `ruleId=${agentRuleId}, smartAccount=${smartAccountId}`
  );

  const policyAfterRevoke = scValToNative(
    await readContractView(CONFIG.agentPolicyId, "get_policy", [
      xdr.ScVal.scvU32(agentRuleId),
      Address.fromString(smartAccountId).toScVal(),
    ])
  );
  if (!policyAfterRevoke.revoked) {
    throw new Error("Expected policy.revoked === true after revoke()!");
  }
  console.log(`  [Verified] On-chain get_policy().revoked === ${policyAfterRevoke.revoked}`);

  // 4.8 Negative Proof B(iv): Next 1 USDC transfer to allowlisted merchant MUST FAIL with #4009 (PolicyRevoked)
  const postRevokeSim = await invokeWithSmartAccountAuth({
    contractId: CONFIG.usdcSac,
    fnName: "transfer",
    args: [
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(merchantKp.publicKey()).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }),
    ],
    smartAccountId,
    ruleId: agentRuleId,
    submit: false,
    signDigestFn: async (authDigest) => [
      {
        signerScVal: agentSignerScVal,
        sigBytes: agentKp.sign(authDigest),
      },
    ],
    label: "agent-post-revoke-sim",
  });
  if (!rpc.Api.isSimulationError(postRevokeSim.enforced)) {
    throw new Error("SECURITY FAILURE: Agent transfer after revoke() unexpectedly passed!");
  }
  const postRevokeDiag = formatDiagnosticErrors(postRevokeSim.enforced);
  if (!postRevokeDiag.includes("4009")) {
    throw new Error(`Expected PolicyRevoked (#4009), got: ${postRevokeDiag}`);
  }
  console.log(`  [PROOF B(iv) PASSED] Post-revoke 1 USDC transfer REJECTED with #4009 (PolicyRevoked):`);
  console.log(`       Error: ${postRevokeSim.enforced.error}`);

  // --------------------------------------------------------------------------
  // FINAL VERIFICATION SUMMARY
  // --------------------------------------------------------------------------
  console.log("\n=======================================================================");
  console.log("  ALL PHASE 1 LIVE STELLAR TESTNET E2E PROOFS PASSED (100% REAL!)");
  console.log("=======================================================================");
  console.log(
    JSON.stringify(
      {
        smartAccountId,
        smartAccountExplorer: `${EXPLORER_CONTRACT}/${smartAccountId}`,
        mldsaVerifierId: CONFIG.mldsaVerifierId,
        agentPolicyId: CONFIG.agentPolicyId,
        usdcSac: CONFIG.usdcSac,
        pqRuleId,
        agentRuleId,
        x402ContractEventCount: {
          simulation: simContractEvents.length,
          confirmedMeta: metaContractEvents.length,
        },
        negativeProofs: {
          tamperedMlDsaSig: tamperedPqSim.enforced.error,
          overPerTxCap3Usdc: overCapSim.enforced.error,
          nonAllowlistedMerchant: blockedMerchantSim.enforced.error,
          postRevokeTransfer: postRevokeSim.enforced.error,
        },
        transactions: txLog,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("\n[FATAL] Phase 1 E2E verification failed:", err);
  process.exit(1);
});
