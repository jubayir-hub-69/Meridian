#!/usr/bin/env node
/**
 * Meridian Phase 3 — Live Stellar Testnet End-to-End Verification Suite
 *
 * STRICT ZERO-MOCK PROOF AGAINST LIVE `server/index.mjs` + LIVE STELLAR TESTNET (Protocol 30):
 * - Boots the real Meridian Phase 3 Express server (`startServer(0)`)
 * - Test 1: `/api/health`, `/api/x402/info`, `/api/relayer/status`, `/api/proof`
 *           (verifies Protocol 30, all 5 contracts on-chain, live OZ Channels x402 facilitator, zero secret leaks)
 * - Test 2: Gasless Relayer Proxy (`POST /api/relayer`) + Real Testnet Faucet (`POST /api/faucet/fund-account`)
 *           - Deploys a fresh canonical OZ v0.8.0 Smart Account (0 XLM!) via `POST /api/relayer` (`{ func, auth }`)
 *           - Funds it with REAL Circle Testnet USDC via `POST /api/faucet/fund-account` (Friendbot -> Horizon SDEX -> SAC)
 *           - Proves Relayer rejects unallowlisted contract call with HTTP 403 `UNAUTHORIZED`!
 * - Test 3 (CROWN JEWEL): Live x402 Paid API Settled From Smart Account Under `MeridianAgentPolicy`
 *           - Installs expiring External Ed25519 agent session key + `MeridianAgentPolicy`
 *             (`max_per_tx = 0.015 USDC = 150_000`, `daily_limit = 0.05 USDC = 500_000`, `allowed_merchants = [x402PayTo]`)
 *             via our gasless relayer!
 *           - 3a (Passing x402 Payment): `POST /api/x402/agent/pay` -> `GET /api/x402/paid/fx-brief` ($0.01 = 100_000 USDC)
 *             -> real 402 -> Smart Account AuthPayload signed ONLY by agent session key -> LIVE Testnet x402 Facilitator
 *             settles on Stellar Testnet -> 200 OK + live 3-oracle FX data + REAL Stellar Expert Tx Hash!
 *           - 3b (On-Chain Policy Receipt Check): `GET /api/agents/:smartAccount/:ruleId` -> proves live on-chain
 *             `spentInPeriodRaw === "100000"` and `receipts.length === 1`!
 *           - 3c (Over Per-Tx Cap Refusal): `POST /api/x402/agent/pay` -> `GET /api/x402/paid/yield-brief` ($0.02 > $0.015 cap)
 *             -> REFUSED ON-CHAIN (`#4019 PerTxCapExceeded`) AND protected data NEVER served!
 *             Also proves remote facilitator rejects if `bypassClientSimCheck: true`!
 *           - 3d (Instant Revoke + Post-Revoke Refusal): Owner calls `MeridianAgentPolicy.revoke()` via gasless relayer
 *             (real Tx Hash!) -> agent retries `fx-brief` ($0.01) -> REFUSED ON-CHAIN (`#4009 PolicyRevoked`) AND protected data NEVER served!
 * - Test 4: Live RPC Indexer & CAP-84 `to_muxed_id` Scanner
 *           - Creates an invoice on `InvoiceRouter` via gasless relayer
 *           - Calls `POST /api/faucet/pay-invoice` to send REAL Circle Testnet USDC from a real remote client G-account
 *             directly to the invoice's `W...` CAP-84 address!
 *           - Calls `GET /api/invoices/:owner` and proves live RPC `getEvents` detects `to_muxed_id === invoiceId`
 *             with the EXACT real Tx Hash!
 *           - Calls `GET /api/account/:smartAccount/summary` and `GET /api/oracles` and verifies live balances,
 *             Smart Account rules, all 3 live oracles (`USDC`, `XLM`, `EURC`), and skewed vs parity Soroswap pools!
 * - Secret Leak Audit: scans EVERY HTTP response payload collected during the suite for `TESTNET_DEPLOYER_SECRET`
 *   and `OZ_API_KEY` (0 leaks required).
 */

import crypto from "node:crypto";
import {
  Account,
  Address,
  BASE_FEE,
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
import config from "../server/config.mjs";
import { startServer } from "../server/index.mjs";

const EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx";
const EXPLORER_CONTRACT = "https://stellar.expert/explorer/testnet/contract";
const DUMMY_SIM_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const SHARED_DEPLOYER_SEED = "openzeppelin-smart-account-kit";

const rpcServer = new rpc.Server(config.sorobanRpcUrl);

const txLog = [];
const allHttpBodiesForLeakScan = [];

function recordTx(step, txHash, details = "") {
  const url = `${EXPLORER_TX}/${txHash}`;
  txLog.push({ step, txHash, url, details });
  console.log(`  [TX] ${step}`);
  console.log(`       Hash:     ${txHash}`);
  console.log(`       Explorer: ${url}`);
  if (details) console.log(`       Info:     ${details}`);
}

function assert(cond, message) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function httpJson(baseUrl, path, { method = "GET", body = undefined, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  allHttpBodiesForLeakScan.push({ path, status: res.status, text });
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

// ============================================================================
// OpenZeppelin v0.8.0 Smart Account Auth Builders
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

function contextRuleTypeCallContractScVal(contractId) {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("CallContract"),
    Address.fromString(contractId).toScVal(),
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

function deriveContractId(deployerPublicKey, salt) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(config.networkPassphrase, "utf8")),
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

/**
 * Signs an unsigned `/api/x402/agent/prepare` payload locally using ONLY the
 * client-side Ed25519 agent keypair — ZERO secret key is ever transmitted over HTTP.
 */
async function signPreparedX402Locally({
  prepared,
  smartAccountId,
  contextRuleId,
  agentKp,
  agentSignerScVal,
}) {
  const authEntry = xdr.SorobanAuthorizationEntry.fromXdr(prepared.authEntryXdr, "base64");
  const numContexts = countInvocationContexts(authEntry.rootInvocation);
  const contextRuleIds = Array(numContexts).fill(contextRuleId);

  const signedAuthEntry = await authorizeEntry(
    authEntry,
    async (_preimage, signaturePayload) => {
      const preimageScVal = buildAuthDigestPreimageScVal(
        smartAccountId,
        signaturePayload,
        contextRuleIds
      );
      const authDigest = hash(preimageScVal.toXdr());
      const signatureScVal = buildAuthPayloadScVal(contextRuleIds, [
        { signerScVal: agentSignerScVal, sigBytes: agentKp.sign(authDigest) },
      ]);
      return { signatureScVal };
    },
    prepared.signatureExpirationLedger,
    prepared.networkPassphrase
  );

  const baseTx = TransactionBuilder.fromXDR(prepared.preparedTxXdr, prepared.networkPassphrase);
  const op = baseTx.operations[0];
  const updatedAuth = (op.auth ?? []).length > 0
    ? op.auth.map((entry) =>
        inspectAuthEntry(entry).address === smartAccountId ? signedAuthEntry : entry
      )
    : [signedAuthEntry];

  const signedTx = new TransactionBuilder(new Account(DUMMY_SIM_SOURCE, "0"), {
    fee: BASE_FEE,
    networkPassphrase: prepared.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: op.func, auth: updatedAuth }))
    .setTimeout(prepared.maxTimeoutSeconds ?? 60)
    .build();

  return signedTx.toXdr();
}

/**
 * Deploy a canonical OpenZeppelin v0.8.0 Smart Account (0 XLM!) via our Gasless Relayer
 * (`POST /api/relayer` with `{ func, auth }`), matching SmartAccountKit's exact relayer flow.
 */
async function deploySmartAccountViaRelayer(baseUrl, ownerSignerScVal) {
  const sharedDeployerKp = Keypair.fromRawEd25519Seed(
    hash(Buffer.from(SHARED_DEPLOYER_SEED, "utf8"))
  );
  const salt = crypto.randomBytes(32);
  const expectedContractId = deriveContractId(sharedDeployerKp.publicKey(), salt);

  const hostFunc = xdr.HostFunction.hostFunctionTypeCreateContractV2(
    new xdr.CreateContractArgsV2({
      executable: xdr.ContractExecutable.contractExecutableWasm(
        Buffer.from(config.ozSmartAccountWasmHash, "hex")
      ),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(sharedDeployerKp.publicKey()).toScAddress(),
          salt,
        })
      ),
      constructorArgs: [xdr.ScVal.scvVec([ownerSignerScVal]), xdr.ScVal.scvMap([])],
    })
  );

  // Recording simulation using inert dummy account -> discovers deployer auth entry
  const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
  const simTx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(60)
    .build();

  const recorded = await rpcServer.simulateTransaction(simTx);
  assert(
    rpc.Api.isSimulationSuccess(recorded),
    `Deploy Smart Account recording simulation failed: ${recorded.error}`
  );
  const rawAuth = recorded.result?.auth ?? [];
  assert(rawAuth.length === 1, `Expected 1 deployer auth entry, got ${rawAuth.length}`);

  const { sequence: latestLedger } = await rpcServer.getLatestLedger();
  const signedAuth = await authorizeEntry(
    rawAuth[0],
    sharedDeployerKp,
    latestLedger + 100,
    config.networkPassphrase
  );

  const relayRes = await httpJson(baseUrl, "/api/relayer", {
    method: "POST",
    body: {
      func: hostFunc.toXdr("base64"),
      auth: [signedAuth.toXdr("base64")],
    },
  });

  assert(
    relayRes.status === 200 && relayRes.json?.success === true,
    `Relayer Smart Account deploy failed (${relayRes.status}): ${relayRes.text}`
  );

  const txHash = relayRes.json.hash;
  const smartAccountId = relayRes.json.smartAccountId || expectedContractId;
  assert(
    smartAccountId === expectedContractId,
    `SmartAccount ID mismatch: ${smartAccountId} vs ${expectedContractId}`
  );

  return {
    smartAccountId,
    txHash,
    ledger: relayRes.json.ledger,
    sponsorMode: relayRes.json.sponsorMode,
  };
}

/**
 * Invoke any allowlisted contract authorized by our 0-XLM OpenZeppelin v0.8.0 Smart Account
 * and sponsored gaslessly through `POST /api/relayer` (`{ func, auth }`).
 */
async function invokeSmartAccountViaRelayer({
  baseUrl,
  contractId,
  fnName,
  args,
  smartAccountId,
  ruleId,
  ownerSignerScVal,
  ownerKp,
  label,
}) {
  const hostFunc = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contractId).toScAddress(),
      functionName: fnName,
      args,
    })
  );

  // 1. Recording simulation using inert dummy source (0 XLM on Smart Account!)
  const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
  const simTx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(60)
    .build();

  const recorded = await rpcServer.simulateTransaction(simTx);
  assert(
    rpc.Api.isSimulationSuccess(recorded),
    `[${label}] Recording simulation failed: ${recorded.error}`
  );

  const rawAuthEntries = recorded.result?.auth ?? [];
  const { sequence: latestLedger } = await rpcServer.getLatestLedger();
  const validUntil = latestLedger + 100;

  let signedCount = 0;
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
        config.networkPassphrase
      );
    })
  );
  assert(signedCount >= 1, `[${label}] Expected Smart Account auth entry, got 0`);

  // 2. Submit gaslessly via Meridian Relayer (`POST /api/relayer`)
  const relayRes = await httpJson(baseUrl, "/api/relayer", {
    method: "POST",
    body: {
      func: hostFunc.toXdr("base64"),
      auth: signedAuth.map((e) => e.toXdr("base64")),
    },
  });
  assert(
    relayRes.status === 200 && relayRes.json?.success === true,
    `[${label}] Relayer call failed (${relayRes.status}): ${relayRes.text}`
  );

  // Fetch returnValue from confirmed on-chain tx for caller convenience
  const txRes = await rpcServer.getTransaction(relayRes.json.hash);
  const returnValue = txRes?.returnValue ? scValToNative(txRes.returnValue) : null;

  return {
    txHash: relayRes.json.hash,
    ledger: relayRes.json.ledger ?? txRes?.ledger,
    sponsorMode: relayRes.json.sponsorMode,
    returnValue,
  };
}

// ============================================================================
// MAIN PHASE 3 LIVE STELLAR TESTNET E2E VERIFICATION PIPELINE
// ============================================================================

async function main() {
  console.log("=========================================================================");
  console.log("  MERIDIAN PHASE 3 — LIVE STELLAR TESTNET E2E VERIFICATION (ZERO MOCKS)");
  console.log("=========================================================================");

  const srv = await startServer(0, { enableLogging: true, eagerX402Init: true });
  const baseUrl = srv.url;
  console.log(`[Server] Booted live Phase 3 Express server at ${baseUrl} (x402Ready=${srv.x402Ready})`);

  try {
    // ------------------------------------------------------------------------
    // TEST 1: /api/health, /api/x402/info, /api/relayer/status, /api/proof
    // ------------------------------------------------------------------------
    console.log("\n--- [TEST 1] Health, x402 Facilitator Info, Relayer Status & Proof Manifest ---");

    const healthRes = await httpJson(baseUrl, "/api/health");
    assert(healthRes.status === 200 && healthRes.json?.ok === true, `GET /api/health failed: ${healthRes.text}`);
    assert(healthRes.json.data.protocolVersion >= 30, `Expected Protocol >= 30, got ${healthRes.json.data.protocolVersion}`);
    assert(healthRes.json.data.horizon?.healthy === true, "Horizon health check failed");
    console.log(
      `  [PASS] /api/health -> Protocol ${healthRes.json.data.protocolVersion}, ledger=${healthRes.json.data.latestLedger}, Horizon healthy`
    );

    const relayerStatusRes = await httpJson(baseUrl, "/api/relayer/status");
    assert(
      relayerStatusRes.status === 200 && relayerStatusRes.json?.ready === true,
      `GET /api/relayer/status failed: ${relayerStatusRes.text}`
    );
    console.log(
      `  [PASS] /api/relayer/status -> ozChannelsConfigured=${relayerStatusRes.json.ozChannelsConfigured}, ` +
        `serverSponsorConfigured=${relayerStatusRes.json.serverSponsorConfigured}, sponsorXlm=${relayerStatusRes.json.sponsorXlmBalance}, ` +
        `allowlist=${relayerStatusRes.json.allowedContracts.length} contracts`
    );

    const x402InfoRes = await httpJson(baseUrl, "/api/x402/info");
    assert(
      x402InfoRes.status === 200 && x402InfoRes.json?.ok === true && x402InfoRes.json?.data?.ready === true,
      `GET /api/x402/info failed: ${x402InfoRes.text}`
    );
    const x402Info = x402InfoRes.json.data;
    const x402MerchantPayTo = x402Info.payTo;
    assert(StrKey.isValidEd25519PublicKey(x402MerchantPayTo), `Invalid x402 payTo: ${x402MerchantPayTo}`);
    assert(x402Info.facilitator?.areFeesSponsored === true, "Facilitator must sponsor fees");
    console.log(
      `  [PASS] /api/x402/info -> facilitator=${x402Info.facilitator.url} (${x402Info.facilitator.mode}), ` +
        `areFeesSponsored=true, payTo=${x402MerchantPayTo}`
    );

    // Confirm unpaid x402 routes fail closed with HTTP 402 + PAYMENT-REQUIRED
    const unpaidFx = await httpJson(baseUrl, "/api/x402/paid/fx-brief");
    const unpaidYield = await httpJson(baseUrl, "/api/x402/paid/yield-brief");
    assert(
      unpaidFx.status === 402 && Boolean(unpaidFx.headers.get("payment-required")),
      `Unpaid fx-brief did not return 402 + PAYMENT-REQUIRED (got ${unpaidFx.status})`
    );
    assert(
      unpaidYield.status === 402 && Boolean(unpaidYield.headers.get("payment-required")),
      `Unpaid yield-brief did not return 402 + PAYMENT-REQUIRED (got ${unpaidYield.status})`
    );
    console.log("  [PASS] Unpaid /api/x402/paid/fx-brief & /yield-brief strictly return HTTP 402 + PAYMENT-REQUIRED");

    const proofRes = await httpJson(baseUrl, "/api/proof");
    assert(proofRes.status === 200 && proofRes.json?.ok === true, `GET /api/proof failed: ${proofRes.text}`);
    const proofContracts = proofRes.json.data.contracts;
    assert(proofContracts.length === 5, `Expected 5 contracts in /api/proof, got ${proofContracts.length}`);
    for (const c of proofContracts) {
      assert(typeof c.localBuildPresent === "boolean", `Contract ${c.name} missing localBuildPresent`);
      assert(typeof c.manifestMatched === "boolean", `Contract ${c.name} missing manifestMatched`);
      assert(
        typeof c.publishedWasmSha256 === "string" && c.publishedWasmSha256.length === 64,
        `Contract ${c.name} missing publishedWasmSha256`
      );
      if (c.localBuildPresent) {
        assert(
          c.wasmVerifiedOnChain === true && c.verificationStatus === "matched_local",
          `Contract ${c.name} (${c.contractId}) local build did not match on-chain (${c.verificationStatus})`
        );
      } else {
        assert(
          c.wasmVerifiedOnChain === false && c.verificationStatus === "matched_manifest",
          `Contract ${c.name} (${c.contractId}) must not claim wasmVerifiedOnChain=true without local build (${c.verificationStatus})`
        );
      }
    }
    console.log(
      `  [PASS] /api/proof -> 5/5 Meridian contracts honestly verified (${proofContracts[0].verificationStatus}), SEP-58=${proofRes.json.data.sep58.sourceSha256}`
    );

    // ------------------------------------------------------------------------
    // TEST 2: Gasless Relayer Deploy (0 XLM!) + Real USDC Faucet + 403 Allowlist Guard
    // ------------------------------------------------------------------------
    console.log("\n--- [TEST 2] Gasless Relayer Deploy (0 XLM), Real USDC Faucet & 403 Allowlist Guard ---");

    const ownerKp = Keypair.random();
    const ownerSignerScVal = externalSignerScVal(config.ozEd25519Verifier, ownerKp.rawPublicKey());
    const deployedSa = await deploySmartAccountViaRelayer(baseUrl, ownerSignerScVal);
    const smartAccountId = deployedSa.smartAccountId;
    recordTx(
      `TEST 2: Gasless Deploy OZ v0.8.0 Smart Account (${deployedSa.sponsorMode})`,
      deployedSa.txHash,
      `smartAccount=${smartAccountId} (${EXPLORER_CONTRACT}/${smartAccountId}), 0 XLM required`
    );

    // Fund Smart Account with 5 REAL official Circle Testnet USDC via POST /api/faucet/fund-account
    const fundRes = await httpJson(baseUrl, "/api/faucet/fund-account", {
      method: "POST",
      body: { smartAccountId, usdcAmount: "5" },
    });
    assert(
      fundRes.status === 200 && fundRes.json?.success === true,
      `POST /api/faucet/fund-account failed (${fundRes.status}): ${fundRes.text}`
    );
    if (fundRes.json.sdexSwapTx) {
      recordTx(
        "TEST 2: Faucet SDEX Swap (XLM -> 5 REAL Circle Testnet USDC)",
        fundRes.json.sdexSwapTx,
        `fundingAccount=${fundRes.json.fundingAccount}`
      );
    }
    recordTx(
      "TEST 2: Faucet Transfer 5 REAL Circle USDC -> Smart Account",
      fundRes.json.transferTx,
      `smartAccount=${smartAccountId}, balance=${fundRes.json.balanceUsdc} USDC`
    );
    assert(BigInt(fundRes.json.balanceStroops) === 50_000_000n, `Expected 5 USDC balance, got ${fundRes.json.balanceStroops}`);

    // Security check: Relayer MUST reject an unallowlisted contract call with HTTP 403 UNAUTHORIZED!
    const rogueContractId = StrKey.encodeContract(crypto.randomBytes(32));
    const rogueFunc = xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(rogueContractId).toScAddress(),
        functionName: "drain",
        args: [],
      })
    );
    const rogueRes = await httpJson(baseUrl, "/api/relayer", {
      method: "POST",
      body: { func: rogueFunc.toXdr("base64"), auth: [] },
    });
    assert(
      rogueRes.status === 403 && rogueRes.json?.code === "UNAUTHORIZED",
      `SECURITY FAILURE: Unallowlisted contract was NOT rejected with 403 UNAUTHORIZED (got ${rogueRes.status}: ${rogueRes.text})`
    );
    console.log(
      `  [PASS SECURITY] Relayer rejected unallowlisted contract ${rogueContractId} with HTTP 403 UNAUTHORIZED`
    );

    // ------------------------------------------------------------------------
    // TEST 3 (CROWN JEWEL): Live x402 Paid API Settled From 0-XLM Smart Account
    //                       Under MeridianAgentPolicy!
    // ------------------------------------------------------------------------
    console.log("\n--- [TEST 3 / CROWN JEWEL] Live x402 Paid API Settled From Smart Account + MeridianAgentPolicy ---");

    const agentKp = Keypair.random();
    const agentSignerScVal = externalSignerScVal(config.ozEd25519Verifier, agentKp.rawPublicKey());
    const { sequence: curLedger } = await rpcServer.getLatestLedger();
    const sessionValidUntil = curLedger + 17280; // ~24h

    const installParamsScVal = buildAgentPolicyInstallParamsScVal({
      asset: config.usdcSac,
      maxPerTx: 150_000n, // $0.015 USDC (allows $0.01 fx-brief, BLOCKS $0.02 yield-brief!)
      dailyLimit: 500_000n, // $0.050 USDC
      periodLedgers: 17280,
      allowedMerchants: [x402MerchantPayTo],
      expiryLedger: 0,
    });

    const addRuleRes = await invokeSmartAccountViaRelayer({
      baseUrl,
      contractId: smartAccountId,
      fnName: "add_context_rule",
      args: [
        contextRuleTypeCallContractScVal(config.usdcSac),
        xdr.ScVal.scvString("x402-agent-session"),
        xdr.ScVal.scvU32(sessionValidUntil),
        xdr.ScVal.scvVec([agentSignerScVal]),
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: Address.fromString(config.agentPolicyId).toScVal(),
            val: installParamsScVal,
          }),
        ]),
      ],
      smartAccountId,
      ruleId: 0,
      ownerSignerScVal,
      ownerKp,
      label: "install-x402-agent-policy",
    });
    const agentRuleId = Number(addRuleRes.returnValue?.id ?? 1);
    recordTx(
      `TEST 3: Gasless Install Agent Session Rule (#${agentRuleId}) + MeridianAgentPolicy (${addRuleRes.sponsorMode})`,
      addRuleRes.txHash,
      `maxPerTx=0.015 USDC, dailyLimit=0.05 USDC, allowedMerchant=${x402MerchantPayTo}`
    );

    // Security guard: /api/x402/agent/prepare MUST reject if a secret seed is accidentally sent
    const rejectSecretPrep = await httpJson(baseUrl, "/api/x402/agent/prepare", {
      method: "POST",
      body: {
        endpoint: "fx-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        agentSecretKey: agentKp.secret(),
      },
    });
    assert(
      rejectSecretPrep.status === 400 && rejectSecretPrep.json?.error === "secret_not_allowed",
      `SECURITY FAILURE: /prepare did not reject agentSecretKey (got ${rejectSecretPrep.status}: ${rejectSecretPrep.text})`
    );

    // 3a: ZERO-SECRET Passing x402 Payment ($0.01 = 100_000 Circle USDC -> /api/x402/paid/fx-brief)
    //     Step 1: POST /api/x402/agent/prepare (public key only)
    //     Step 2: Sign SorobanAuthorizationEntry locally in client
    //     Step 3: POST /api/x402/agent/pay with signedTxXdr (ZERO agentSecretKey in HTTP!)
    console.log(
      "  [TEST 3a] Zero-secret x402 flow: /agent/prepare -> local Ed25519 sign -> /agent/pay ($0.01 fx-brief)..."
    );
    const prepFxRes = await httpJson(baseUrl, "/api/x402/agent/prepare", {
      method: "POST",
      body: {
        endpoint: "fx-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        agentPublicKey: agentKp.publicKey(),
      },
    });
    assert(
      prepFxRes.status === 200 &&
        prepFxRes.json?.ok === true &&
        Boolean(prepFxRes.json?.preparedTxXdr) &&
        Boolean(prepFxRes.json?.authEntryXdr),
      `TEST 3a /prepare failed (${prepFxRes.status}): ${prepFxRes.text}`
    );

    const signedFxTxXdr = await signPreparedX402Locally({
      prepared: prepFxRes.json,
      smartAccountId,
      contextRuleId: agentRuleId,
      agentKp,
      agentSignerScVal,
    });

    const payFxRes = await httpJson(baseUrl, "/api/x402/agent/pay", {
      method: "POST",
      body: {
        endpoint: "fx-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        signedTxXdr: signedFxTxXdr,
        paymentRequiredHeader: prepFxRes.json.paymentRequiredHeader,
      },
    });
    assert(
      payFxRes.status === 200 && payFxRes.json?.ok === true && payFxRes.json?.txHash,
      `TEST 3a zero-secret x402 payment failed (${payFxRes.status}): ${payFxRes.text}`
    );
    assert(payFxRes.json.paidData?.briefType === "meridian-fx-brief", "Missing live FX brief payload!");
    assert(payFxRes.json.paidData?.assets?.USDC?.healthy === true, "FX brief USDC oracle not healthy!");
    assert(payFxRes.json.paidData?.assets?.EURC?.healthy === true, "FX brief EURC oracle not healthy!");
    assert(payFxRes.json.paidData?.assets?.XLM?.healthy === true, "FX brief XLM oracle not healthy!");
    recordTx(
      `TEST 3a (CROWN JEWEL / ZERO-SECRET): Live x402 $0.01 fx-brief Settled From 0-XLM Smart Account via ${payFxRes.json.facilitatorMode}`,
      payFxRes.json.txHash,
      `payer=${payFxRes.json.payer}, payTo=${payFxRes.json.payTo}, amount=0.01 USDC, USDC=$${payFxRes.json.paidData.assets.USDC.medianPriceUsd.toFixed(6)}, EURC=$${payFxRes.json.paidData.assets.EURC.medianPriceUsd.toFixed(6)}`
    );

    // 3b: On-Chain Policy Receipt Check (`GET /api/agents/:smartAccount/:ruleId`)
    // Poll briefly in case load-balanced public Testnet RPC replicas lag 1 ledger behind tx close
    let agentStateRes = null;
    let agentState = null;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      agentStateRes = await httpJson(baseUrl, `/api/agents/${smartAccountId}/${agentRuleId}`);
      if (
        agentStateRes.status === 200 &&
        agentStateRes.json?.ok === true &&
        agentStateRes.json.data?.spentInPeriodRaw === "100000"
      ) {
        agentState = agentStateRes.json.data;
        break;
      }
      if (attempt < 6) await new Promise((r) => setTimeout(r, 2_000));
    }
    assert(agentStateRes.status === 200 && agentStateRes.json?.ok === true, `GET /api/agents failed: ${agentStateRes.text}`);
    agentState = agentState ?? agentStateRes.json.data;
    assert(agentState.installed === true, "Agent policy should be installed");
    assert(
      agentState.spentInPeriodRaw === "100000",
      `Expected spentInPeriodRaw === "100000", got ${agentState.spentInPeriodRaw}`
    );
    assert(
      agentState.receipts.length === 1 && agentState.receipts[0].amountRaw === "100000",
      `Expected 1 on-chain receipt for 100000 stroops, got ${JSON.stringify(agentState.receipts)}`
    );
    console.log(
      `  [PASS TEST 3b] GET /api/agents/${smartAccountId}/${agentRuleId} -> spentInPeriod=${agentState.spentInPeriodFormatted} USDC, ` +
        `remaining=${agentState.remainingDailyBudgetFormatted} USDC, silentReceipts=${agentState.receipts.length}`
    );

    // 3c: Over Per-Tx Cap Refusal ($0.02 yield-brief > $0.015 cap -> #4019 PerTxCapExceeded, ZERO paidData!)
    // First prove /agent/prepare fails closed BEFORE signing!
    const overCapPrepRes = await httpJson(baseUrl, "/api/x402/agent/prepare", {
      method: "POST",
      body: {
        endpoint: "yield-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        agentPublicKey: agentKp.publicKey(),
      },
    });
    assert(
      overCapPrepRes.status === 402 &&
        overCapPrepRes.json?.ok === false &&
        overCapPrepRes.json?.stage === "on_chain_policy_refused" &&
        overCapPrepRes.json?.errorCode === 4019 &&
        overCapPrepRes.json?.errorName === "PerTxCapExceeded" &&
        !overCapPrepRes.json?.paidData,
      `TEST 3c (/prepare) expected #4019 PerTxCapExceeded refusal, got (${overCapPrepRes.status}): ${overCapPrepRes.text}`
    );
    console.log(
      `  [PASS TEST 3c-prepare] $0.02 yield-brief (> $0.015 cap) REFUSED fail-closed BEFORE signing: #4019 PerTxCapExceeded`
    );

    // Next prove browser-signed /agent/pay ALSO enforces #4019 on-chain AND remote facilitator rejects!
    const overCapBypassPrep = await httpJson(baseUrl, "/api/x402/agent/prepare", {
      method: "POST",
      body: {
        endpoint: "yield-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        agentPublicKey: agentKp.publicKey(),
        bypassClientSimCheck: true,
      },
    });
    assert(
      overCapBypassPrep.status === 200 && overCapBypassPrep.json?.ok === true,
      `TEST 3c bypass prepare failed (${overCapBypassPrep.status}): ${overCapBypassPrep.text}`
    );
    const signedOverCapXdr = await signPreparedX402Locally({
      prepared: overCapBypassPrep.json,
      smartAccountId,
      contextRuleId: agentRuleId,
      agentKp,
      agentSignerScVal,
    });

    const overCapEnforcedRes = await httpJson(baseUrl, "/api/x402/agent/pay", {
      method: "POST",
      body: {
        endpoint: "yield-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        signedTxXdr: signedOverCapXdr,
        paymentRequiredHeader: overCapBypassPrep.json.paymentRequiredHeader,
      },
    });
    assert(
      overCapEnforcedRes.status === 402 &&
        overCapEnforcedRes.json?.ok === false &&
        overCapEnforcedRes.json?.stage === "on_chain_policy_refused" &&
        overCapEnforcedRes.json?.errorCode === 4019 &&
        overCapEnforcedRes.json?.errorName === "PerTxCapExceeded" &&
        !overCapEnforcedRes.json?.paidData,
      `TEST 3c (enforced signedTxXdr) expected #4019 PerTxCapExceeded, got (${overCapEnforcedRes.status}): ${overCapEnforcedRes.text}`
    );
    console.log(
      `  [PASS TEST 3c-enforced] Signed $0.02 yield-brief REFUSED by enforcing simulation: #4019 PerTxCapExceeded (paidData never served)`
    );

    const overCapRemoteRes = await httpJson(baseUrl, "/api/x402/agent/pay", {
      method: "POST",
      body: {
        endpoint: "yield-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        signedTxXdr: signedOverCapXdr,
        paymentRequiredHeader: overCapBypassPrep.json.paymentRequiredHeader,
        bypassClientSimCheck: true,
      },
    });
    assert(
      overCapRemoteRes.status === 402 &&
        overCapRemoteRes.json?.ok === false &&
        overCapRemoteRes.json?.stage === "facilitator_rejected" &&
        !overCapRemoteRes.json?.paidData,
      `TEST 3c (remote facilitator) expected 402 facilitator_rejected, got (${overCapRemoteRes.status}): ${overCapRemoteRes.text}`
    );
    console.log(
      `  [PASS TEST 3c-remote] Bypassed client sim -> LIVE ${x402Info.facilitator.mode} facilitator ALSO rejected signed over-cap payment (402)!`
    );

    // 3d: Instant Revoke via Gasless Relayer + Post-Revoke Refusal (#4009 PolicyRevoked, ZERO paidData!)
    const revokeRes = await invokeSmartAccountViaRelayer({
      baseUrl,
      contractId: config.agentPolicyId,
      fnName: "revoke",
      args: [xdr.ScVal.scvU32(agentRuleId), Address.fromString(smartAccountId).toScVal()],
      smartAccountId,
      ruleId: 0,
      ownerSignerScVal,
      ownerKp,
      label: "owner-revoke-policy-relayed",
    });
    recordTx(
      `TEST 3d: Owner Instant Kill-Switch MeridianAgentPolicy.revoke() (${revokeRes.sponsorMode})`,
      revokeRes.txHash,
      `smartAccount=${smartAccountId}, ruleId=${agentRuleId}`
    );

    // Poll briefly if RPC replica trails revoke by 1 ledger
    let postRevokePrepRes = null;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      postRevokePrepRes = await httpJson(baseUrl, "/api/x402/agent/prepare", {
        method: "POST",
        body: {
          endpoint: "fx-brief",
          smartAccountId,
          contextRuleId: agentRuleId,
          agentPublicKey: agentKp.publicKey(),
        },
      });
      if (postRevokePrepRes.status === 402 && postRevokePrepRes.json?.errorCode === 4009) {
        break;
      }
      if (attempt < 4) await new Promise((r) => setTimeout(r, 1_500));
    }
    assert(
      postRevokePrepRes.status === 402 &&
        postRevokePrepRes.json?.ok === false &&
        postRevokePrepRes.json?.stage === "on_chain_policy_refused" &&
        postRevokePrepRes.json?.errorCode === 4009 &&
        postRevokePrepRes.json?.errorName === "PolicyRevoked" &&
        !postRevokePrepRes.json?.paidData,
      `TEST 3d (/prepare) expected #4009 PolicyRevoked refusal, got (${postRevokePrepRes.status}): ${postRevokePrepRes.text}`
    );
    console.log(
      `  [PASS TEST 3d-prepare] Post-revoke $0.01 fx-brief REFUSED BEFORE signing: #4009 PolicyRevoked (paidData never served)`
    );

    // Security guard: POST /api/x402/agent/pay MUST strictly reject raw agentSecretKey / agentSecret with HTTP 400
    const rejectSecretPay = await httpJson(baseUrl, "/api/x402/agent/pay", {
      method: "POST",
      body: {
        endpoint: "fx-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        agentSecretKey: agentKp.secret(),
      },
    });
    assert(
      rejectSecretPay.status === 400 && rejectSecretPay.json?.error === "secret_not_allowed",
      `SECURITY FAILURE: /api/x402/agent/pay did not reject agentSecretKey with 400 secret_not_allowed (got ${rejectSecretPay.status}: ${rejectSecretPay.text})`
    );
    console.log(
      "  [PASS TEST 3d-security] HTTP /api/x402/agent/pay strictly rejected raw agentSecretKey (HTTP 400 secret_not_allowed)"
    );

    // Also verify zero-secret signedTxXdr path refuses post-revoke #4009 cleanly on /api/x402/agent/pay
    const postRevokeBypassPrep = await httpJson(baseUrl, "/api/x402/agent/prepare", {
      method: "POST",
      body: {
        endpoint: "fx-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        agentPublicKey: agentKp.publicKey(),
        bypassClientSimCheck: true,
      },
    });
    assert(
      postRevokeBypassPrep.status === 200 && postRevokeBypassPrep.json?.ok === true,
      `TEST 3d bypass prepare failed (${postRevokeBypassPrep.status}): ${postRevokeBypassPrep.text}`
    );
    const signedPostRevokeXdr = await signPreparedX402Locally({
      prepared: postRevokeBypassPrep.json,
      smartAccountId,
      contextRuleId: agentRuleId,
      agentKp,
      agentSignerScVal,
    });
    const postRevokeSignedRes = await httpJson(baseUrl, "/api/x402/agent/pay", {
      method: "POST",
      body: {
        endpoint: "fx-brief",
        smartAccountId,
        contextRuleId: agentRuleId,
        signedTxXdr: signedPostRevokeXdr,
        paymentRequiredHeader: postRevokeBypassPrep.json.paymentRequiredHeader,
      },
    });
    assert(
      postRevokeSignedRes.status === 402 &&
        postRevokeSignedRes.json?.ok === false &&
        postRevokeSignedRes.json?.stage === "on_chain_policy_refused" &&
        postRevokeSignedRes.json?.errorCode === 4009 &&
        postRevokeSignedRes.json?.errorName === "PolicyRevoked" &&
        !postRevokeSignedRes.json?.paidData,
      `TEST 3d (signedTxXdr) expected #4009 PolicyRevoked refusal, got (${postRevokeSignedRes.status}): ${postRevokeSignedRes.text}`
    );
    console.log(
      "  [PASS TEST 3d-signed] Zero-secret signedTxXdr post-revoke $0.01 fx-brief ALSO refused on-chain: #4009 PolicyRevoked"
    );

    // ------------------------------------------------------------------------
    // TEST 4: Live RPC Indexer, CAP-84 `to_muxed_id` Scanner, Idempotency & Counts Math
    // ------------------------------------------------------------------------
    console.log("\n--- [TEST 4] Live RPC Indexer, CAP-84 W... Payment, Idempotency & Invoice Counts ---");

    const invAmount = 2_000_000n; // 0.20 Circle USDC
    const createInvRes = await invokeSmartAccountViaRelayer({
      baseUrl,
      contractId: config.invoiceRouterId,
      fnName: "create_invoice",
      args: [
        Address.fromString(smartAccountId).toScVal(),
        xdr.ScVal.scvString("Phase3 CAP-84 E2E"),
        Address.fromString(config.usdcSac).toScVal(),
        nativeToScVal(invAmount, { type: "i128" }),
        xdr.ScVal.scvString("Live RPC getEvents scanner check"),
        xdr.ScVal.scvU64(xdr.Uint64.fromString("0")),
      ],
      smartAccountId,
      ruleId: 0,
      ownerSignerScVal,
      ownerKp,
      label: "create-phase3-invoice",
    });
    const invoiceId = BigInt(createInvRes.returnValue).toString();
    recordTx(
      `TEST 4: Create CAP-84 Invoice #${invoiceId} via Gasless Relayer (${createInvRes.sponsorMode})`,
      createInvRes.txHash,
      `owner=${smartAccountId}, expected=0.20 USDC`
    );

    // Fetch invoice list to obtain the live CAP-84 W... address (poll briefly for replica sync)
    let invBeforeRes = null;
    let targetInvBefore = null;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      invBeforeRes = await httpJson(baseUrl, `/api/invoices/${smartAccountId}`);
      if (invBeforeRes.status === 200 && invBeforeRes.json?.ok === true) {
        targetInvBefore = invBeforeRes.json.data.invoices.find((i) => i.id === invoiceId);
        if (targetInvBefore) break;
      }
      if (attempt < 5) await new Promise((r) => setTimeout(r, 1_500));
    }
    assert(invBeforeRes.status === 200 && invBeforeRes.json?.ok === true, `GET /api/invoices before pay failed: ${invBeforeRes.text}`);
    assert(
      targetInvBefore && targetInvBefore.muxedAddress.startsWith("W") && StrKey.isValidMuxedContract(targetInvBefore.muxedAddress),
      `Missing valid CAP-84 W... address on invoice #${invoiceId}`
    );
    // Assert mutually-exclusive counts before payment
    const beforeData = invBeforeRes.json.data;
    assert(
      beforeData.openCount === 1 &&
        beforeData.awaitingPaymentCount === 1 &&
        beforeData.readyToReconcileCount === 0 &&
        beforeData.paidCount === 0 &&
        beforeData.cancelledCount === 0 &&
        beforeData.openCount + beforeData.readyToReconcileCount + beforeData.paidCount + beforeData.cancelledCount ===
          beforeData.totalInvoices,
      `Invoice counts before payment do not sum cleanly: ${JSON.stringify(beforeData)}`
    );
    assert(
      targetInvBefore.paymentLedger === null && targetInvBefore.reconciledLedger === null,
      `Expected null paymentLedger/reconciledLedger before payment`
    );
    const muxedW = targetInvBefore.muxedAddress;
    console.log(`  [CAP-84] Invoice #${invoiceId} W... address: ${muxedW}`);

    // Have a REAL remote client G-account pay W... via POST /api/faucet/pay-invoice WITH idempotencyKey
    const payIdempotencyKey = `phase3-e2e-inv-${invoiceId}`;
    const payInvRes = await httpJson(baseUrl, "/api/faucet/pay-invoice", {
      method: "POST",
      body: { targetAddress: muxedW, amountUsdc: "0.20", idempotencyKey: payIdempotencyKey },
    });
    assert(
      payInvRes.status === 200 &&
        payInvRes.json?.success === true &&
        payInvRes.json?.isMuxedContract === true &&
        payInvRes.json?.idempotentReplay === false,
      `POST /api/faucet/pay-invoice failed (${payInvRes.status}): ${payInvRes.text}`
    );
    const muxedPayTxHash = payInvRes.json.transferTxHash;
    recordTx(
      `TEST 4: Remote Client Direct Circle USDC Payment to CAP-84 W... (Invoice #${invoiceId})`,
      muxedPayTxHash,
      `client=${payInvRes.json.clientPublicKey}, to=${muxedW}, amount=0.20 USDC`
    );

    // Retry with the SAME idempotencyKey AND retry via fallback (targetAddress, amountUsdc) -> MUST return exact same txHash!
    const replayByKey = await httpJson(baseUrl, "/api/faucet/pay-invoice", {
      method: "POST",
      body: { targetAddress: muxedW, amountUsdc: "0.20", idempotencyKey: payIdempotencyKey },
    });
    assert(
      replayByKey.status === 200 &&
        replayByKey.json?.idempotentReplay === true &&
        replayByKey.json?.transferTxHash === muxedPayTxHash,
      `Idempotency replay by explicit key failed: ${replayByKey.text}`
    );
    const replayByFallback = await httpJson(baseUrl, "/api/faucet/pay-invoice", {
      method: "POST",
      body: { targetAddress: muxedW, amountUsdc: "0.2000000" },
    });
    assert(
      replayByFallback.status === 200 &&
        replayByFallback.json?.idempotentReplay === true &&
        replayByFallback.json?.transferTxHash === muxedPayTxHash,
      `Idempotency replay by (targetAddress, amountUsdc) fallback failed: ${replayByFallback.text}`
    );
    console.log(
      `  [PASS TEST 4-Idempotency] Retries by explicit key & (W..., amount) replayed exact txHash=${muxedPayTxHash} (0 duplicate payments!)`
    );

    // Scan via GET /api/invoices/:owner and assert live RPC getEvents matched to_muxed_id === invoiceId + EXACT txHash!
    // Public soroban-testnet.stellar.org load-balances across RPC replicas that can trail getTransaction by 1 ledger (~2-5s).
    let invAfterRes = null;
    let targetInvAfter = null;
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      invAfterRes = await httpJson(baseUrl, `/api/invoices/${smartAccountId}`);
      if (invAfterRes.status === 200 && invAfterRes.json?.ok === true) {
        const candidate = invAfterRes.json.data.invoices.find((i) => i.id === invoiceId);
        if (
          candidate &&
          candidate.detectedOnChain === true &&
          candidate.readyForReconciliation === true &&
          candidate.latestMuxedEvent?.toMuxedId === invoiceId &&
          candidate.latestMuxedEvent?.txHash === muxedPayTxHash
        ) {
          targetInvAfter = candidate;
          break;
        }
        targetInvAfter = candidate;
      }
      if (attempt < 8) {
        console.log(
          `  [WAIT] Waiting for public Testnet RPC getEvents replica sync (attempt ${attempt}/8, txLedger=${payInvRes.json.ledger}, rpcLatest=${invAfterRes.json?.data?.scanWindow?.latestLedger ?? "?"})...`
        );
        await new Promise((r) => setTimeout(r, 2_500));
      }
    }
    assert(invAfterRes.status === 200 && invAfterRes.json?.ok === true, `GET /api/invoices after pay failed: ${invAfterRes.text}`);
    assert(
      targetInvAfter &&
        targetInvAfter.detectedOnChain === true &&
        targetInvAfter.readyForReconciliation === true &&
        targetInvAfter.latestMuxedEvent?.toMuxedId === invoiceId &&
        targetInvAfter.latestMuxedEvent?.txHash === muxedPayTxHash &&
        targetInvAfter.paymentLedger === targetInvAfter.latestMuxedEvent.ledger &&
        targetInvAfter.reconciledLedger === null,
      `Live RPC getEvents scanner did not match to_muxed_id=${invoiceId} tx=${muxedPayTxHash}: ${JSON.stringify(targetInvAfter)}`
    );
    const afterData = invAfterRes.json.data;
    assert(
      afterData.openCount === 0 &&
        afterData.awaitingPaymentCount === 0 &&
        afterData.readyToReconcileCount === 1 &&
        afterData.paidCount === 0 &&
        afterData.cancelledCount === 0 &&
        afterData.openCount + afterData.readyToReconcileCount + afterData.paidCount + afterData.cancelledCount ===
          afterData.totalInvoices,
      `Invoice counts after payment are not mutually exclusive: ${JSON.stringify(afterData)}`
    );
    console.log(
      `  [PASS TEST 4-Invoices] Live RPC getEvents detected to_muxed_id=${invoiceId} with EXACT txHash=${muxedPayTxHash}, ` +
        `paymentLedger=${targetInvAfter.paymentLedger}, reconciledLedger=null, counts=(open=0, ready=1, paid=0, total=1)`
    );

    // Check GET /api/account/:smartAccount/summary (retry briefly if load-balanced replica lags 1 ledger)
    let summaryRes = null;
    let summary = null;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      summaryRes = await httpJson(baseUrl, `/api/account/${smartAccountId}/summary`);
      if (
        summaryRes.status === 200 &&
        summaryRes.json?.ok === true &&
        summaryRes.json.data?.balances?.USDC?.raw === "51900000"
      ) {
        summary = summaryRes.json.data;
        break;
      }
      if (attempt < 6) await new Promise((r) => setTimeout(r, 2_000));
    }
    assert(summaryRes.status === 200 && summaryRes.json?.ok === true, `GET /api/account/summary failed: ${summaryRes.text}`);
    summary = summary ?? summaryRes.json.data;
    // Expected USDC balance = 5.00 - 0.01 (x402) + 0.20 (CAP-84 invoice) = 5.1900000 USDC = 51_900_000 stroops
    assert(
      summary.balances.USDC.raw === "51900000",
      `Expected Smart Account USDC balance 51900000 (5.19 USDC), got ${summary.balances.USDC.raw}`
    );
    assert(summary.smartAccount.isSmartAccount === true, "Expected isSmartAccount=true");
    assert(summary.smartAccount.contextRulesCount === 2, `Expected 2 context rules, got ${summary.smartAccount.contextRulesCount}`);
    assert(summary.smartAccount.hasAgentSessionRule === true, "Expected hasAgentSessionRule=true");
    assert(Array.isArray(summary.recentTransfers), "Expected summary.recentTransfers array");
    console.log(
      `  [PASS TEST 4-Account] Balance=${summary.balances.USDC.formatted} USDC (5.00 - 0.01 x402 + 0.20 CAP-84), ` +
        `rules=${summary.smartAccount.contextRulesCount}, recentTransfers=${summary.recentTransfers.length}, XOXNO live USDC APY=${summary.yield.xoxnoUsdcMarket?.supplyApyPercent ?? "n/a"}%`
    );

    // Check GET /api/oracles (default + dynamic query params)
    const oraclesRes = await httpJson(baseUrl, "/api/oracles");
    assert(oraclesRes.status === 200 && oraclesRes.json?.ok === true, `GET /api/oracles failed: ${oraclesRes.text}`);
    const oracles = oraclesRes.json.data;
    assert(oracles.allHealthy === true, "Expected allHealthy=true in /api/oracles");
    assert(oracles.assets.USDC.validSources === 3, "Expected 3/3 USDC oracles");
    assert(oracles.assets.XLM.validSources === 3, "Expected 3/3 XLM oracles");
    assert(oracles.assets.EURC.validSources === 3, "Expected 3/3 EURC oracles");
    assert(oracles.pools.publicSkewed.oracleGuardVerdict === "REFUSED", "Public skewed pool must show REFUSED");
    assert(oracles.pools.paritySeeded.oracleGuardVerdict === "APPROVED", "Parity pool must show APPROVED");
    assert(
      typeof oracles.pools.paritySeeded.maxUsdcAt250Bps === "number" &&
        typeof oracles.pools.paritySeeded.maxUsdcAt500Bps === "number" &&
        Boolean(oracles.pools.paritySeeded.quotes.forRequestedAmount),
      "Missing dynamic quote or pool capacity metrics on /api/oracles"
    );
    const dynamicOraclesRes = await httpJson(baseUrl, "/api/oracles?amountUsdc=1.00&slippageBps=500");
    assert(
      dynamicOraclesRes.status === 200 &&
        dynamicOraclesRes.json?.ok === true &&
        dynamicOraclesRes.json.data.requestedQuote?.amountInRaw === "10000000" &&
        dynamicOraclesRes.json.data.requestedQuote?.slippageBps === 500,
      `GET /api/oracles?amountUsdc=1.00&slippageBps=500 failed: ${dynamicOraclesRes.text}`
    );
    console.log(
      `  [PASS TEST 4-Oracles] 3/3 live oracles healthy (USDC=$${oracles.assets.USDC.medianPriceUsd.toFixed(6)}, ` +
        `XLM=$${oracles.assets.XLM.medianPriceUsd.toFixed(6)}, EURC=$${oracles.assets.EURC.medianPriceUsd.toFixed(6)}) | ` +
        `publicSkewed=${oracles.pools.publicSkewed.oracleGuardVerdict} | paritySeeded=${oracles.pools.paritySeeded.oracleGuardVerdict} ` +
        `(cap250=${oracles.pools.paritySeeded.maxUsdcAt250Bps.toFixed(2)} USDC, cap500=${oracles.pools.paritySeeded.maxUsdcAt500Bps.toFixed(2)} USDC)`
    );

    // ------------------------------------------------------------------------
    // SECRET LEAK AUDIT ACROSS ALL HTTP RESPONSES
    // ------------------------------------------------------------------------
    const secretsToScan = [
      { name: "TESTNET_DEPLOYER_SECRET", val: config.deployerSecret },
      { name: "OZ_API_KEY", val: config.ozApiKey },
      { name: "agentSecretKey", val: agentKp.secret() },
      { name: "ownerSecretKey", val: ownerKp.secret() },
    ].filter((s) => s.val && s.val.length > 8);

    for (const resp of allHttpBodiesForLeakScan) {
      for (const secret of secretsToScan) {
        assert(
          !resp.text.includes(secret.val),
          `SECRET LEAK DETECTED: ${secret.name} appeared in response for ${resp.path}!`
        );
      }
    }
    console.log(
      `  [PASS SECRET AUDIT] Scanned ${allHttpBodiesForLeakScan.length} live HTTP responses against ${secretsToScan.length} secrets -> 0 leaks!`
    );

    console.log("\n=========================================================================");
    console.log("  ALL PHASE 3 LIVE STELLAR TESTNET E2E PROOFS PASSED (100% REAL!)");
    console.log("=========================================================================");
    console.log(
      JSON.stringify(
        {
          smartAccountId,
          smartAccountExplorer: `${EXPLORER_CONTRACT}/${smartAccountId}`,
          x402Facilitator: {
            url: x402Info.facilitator.url,
            mode: x402Info.facilitator.mode,
            areFeesSponsored: x402Info.facilitator.areFeesSponsored,
            payTo: x402MerchantPayTo,
          },
          crownJewelX402Settlement: {
            txHash: payFxRes.json.txHash,
            explorerUrl: payFxRes.json.explorerUrl,
            amountUsdc: payFxRes.json.amountUsdc,
            onChainSpentInPeriodRaw: agentState.spentInPeriodRaw,
            onChainReceiptsCount: agentState.receipts.length,
            overCapRefusal: "#4019 PerTxCapExceeded (local + remote facilitator 402)",
            postRevokeRefusal: "#4009 PolicyRevoked",
          },
          cap84LiveScanner: {
            invoiceId,
            muxedWAddress: muxedW,
            paymentTxHash: muxedPayTxHash,
            matchedByRpcGetEvents: true,
          },
          finalSmartAccountUsdcBalance: summary.balances.USDC.formatted,
          secretLeaksDetected: 0,
          transactions: txLog,
        },
        null,
        2
      )
    );
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error("\n[FATAL] Phase 3 E2E verification failed:", err);
  process.exit(1);
});
