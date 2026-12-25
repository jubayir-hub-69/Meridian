#!/usr/bin/env node
/**
 * Meridian Phase 1 — Live Stellar Testnet Deployment Script
 *
 * Strictly zero-mock:
 * - Verifies `.gitignore` ignores `.env` before creating/updating `.env`
 * - Uses existing `TESTNET_DEPLOYER_SECRET` from `.env`, or generates a fresh
 *   Stellar Testnet keypair and funds it via real Friendbot
 * - Uploads & deploys optimized `wasm32v1-none` artifacts for:
 *     1. `MeridianMlDsaVerifier` (`meridian_mldsa_verifier.wasm`)
 *     2. `MeridianAgentPolicy` (`meridian_agent_policy.wasm`)
 * - Writes real deployed Contract IDs into local gitignored `.env`
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");
const ENV_EXAMPLE_PATH = path.join(ROOT_DIR, ".env.example");
const GITIGNORE_PATH = path.join(ROOT_DIR, ".gitignore");
const WASM_DIR = path.join(ROOT_DIR, "target", "wasm32v1-none", "release");

const EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx";
const EXPLORER_CONTRACT = "https://stellar.expert/explorer/testnet/contract";
const FRIENDBOT_URL = "https://friendbot.stellar.org";

function assertGitignoreBlocksEnv() {
  if (!fs.existsSync(GITIGNORE_PATH)) {
    throw new Error(".gitignore missing — refusing to write local .env");
  }
  const lines = fs
    .readFileSync(GITIGNORE_PATH, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim());
  if (!lines.includes(".env")) {
    throw new Error(".gitignore does not ignore .env — refusing to write secrets");
  }
}

function loadEnvMap() {
  const baseText = fs.existsSync(ENV_PATH)
    ? fs.readFileSync(ENV_PATH, "utf8")
    : fs.readFileSync(ENV_EXAMPLE_PATH, "utf8");
  return dotenv.parse(baseText);
}

function writeEnvUpdates(updates) {
  assertGitignoreBlocksEnv();
  let content = fs.existsSync(ENV_PATH)
    ? fs.readFileSync(ENV_PATH, "utf8")
    : fs.readFileSync(ENV_EXAMPLE_PATH, "utf8");

  for (const [key, value] of Object.entries(updates)) {
    const regex = new RegExp(`^${key}=.*$`, "m");
    if (regex.test(content)) {
      content = content.replace(regex, `${key}=${value}`);
    } else {
      if (!content.endsWith("\n")) content += "\n";
      content += `${key}=${value}\n`;
    }
  }
  fs.writeFileSync(ENV_PATH, content, "utf8");
}

async function ensureFundedTestnetAccount(horizonUrl, keypair) {
  const pub = keypair.publicKey();
  const check = await fetch(`${horizonUrl}/accounts/${pub}`);
  if (check.ok) {
    const acct = await check.json();
    const xlm = acct.balances.find((b) => b.asset_type === "native")?.balance ?? "0";
    console.log(`[Deployer] Funded on Testnet: ${pub} (XLM balance: ${xlm})`);
    return;
  }

  console.log(`[Deployer] Funding ${pub} via real Friendbot...`);
  const fb = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(pub)}`);
  if (!fb.ok) {
    const body = await fb.text();
    throw new Error(`Friendbot failed (${fb.status}): ${body}`);
  }
  const fbJson = await fb.json();
  console.log(`[Deployer] Friendbot funded! Tx: ${EXPLORER_TX}/${fbJson.hash}`);
}

async function submitSorobanOp(server, networkPassphrase, signerKp, operation, label) {
  const account = await server.getAccount(signerKp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signerKp);

  const sendRes = await server.sendTransaction(prepared);
  if (sendRes.status !== "PENDING") {
    throw new Error(
      `[${label}] sendTransaction failed (${sendRes.status}): ${JSON.stringify(
        sendRes.errorResult?.toXdr?.("base64") ?? sendRes
      )}`
    );
  }

  const txRes = await server.pollTransaction(sendRes.hash, { attempts: 30 });
  if (txRes.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`[${label}] Transaction failed (${txRes.status}) hash=${sendRes.hash}`);
  }

  return { hash: sendRes.hash, result: txRes };
}

function deriveContractId(networkPassphrase, deployerPublicKey, salt) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(networkPassphrase, "utf8")),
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

async function uploadAndDeployContract(server, networkPassphrase, deployerKp, wasmFileName, label) {
  const wasmPath = path.join(WASM_DIR, wasmFileName);
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`WASM artifact not found: ${wasmPath}. Run 'stellar contract build --optimize' first.`);
  }

  const wasmBytes = fs.readFileSync(wasmPath);
  const wasmHashBuf = crypto.createHash("sha256").update(wasmBytes).digest();
  const wasmHashHex = wasmHashBuf.toString("hex");
  console.log(`\n[${label}] WASM: ${wasmFileName} (${wasmBytes.length} bytes, sha256=${wasmHashHex})`);

  // 1. Upload WASM to Testnet (idempotent on Soroban)
  const upload = await submitSorobanOp(
    server,
    networkPassphrase,
    deployerKp,
    Operation.uploadContractWasm({ wasm: wasmBytes }),
    `${label}:upload`
  );
  console.log(`[${label}] Upload Tx:  ${upload.hash}`);
  console.log(`           Explorer:   ${EXPLORER_TX}/${upload.hash}`);

  // 2. Deploy contract instance with fresh random 32-byte salt
  const salt = crypto.randomBytes(32);
  const expectedContractId = deriveContractId(networkPassphrase, deployerKp.publicKey(), salt);
  const deploy = await submitSorobanOp(
    server,
    networkPassphrase,
    deployerKp,
    Operation.createCustomContract({
      address: new Address(deployerKp.publicKey()),
      wasmHash: wasmHashBuf,
      salt,
    }),
    `${label}:deploy`
  );

  const contractId = deploy.result.returnValue
    ? Address.fromScVal(deploy.result.returnValue).toString()
    : expectedContractId;

  if (contractId !== expectedContractId) {
    throw new Error(`Contract ID mismatch: returned ${contractId} vs derived ${expectedContractId}`);
  }

  console.log(`[${label}] ContractId: ${contractId}`);
  console.log(`           Explorer:   ${EXPLORER_CONTRACT}/${contractId}`);
  console.log(`[${label}] Deploy Tx:  ${deploy.hash}`);
  console.log(`           Explorer:   ${EXPLORER_TX}/${deploy.hash}`);

  return {
    label,
    wasmFileName,
    wasmBytes: wasmBytes.length,
    wasmHash: wasmHashHex,
    uploadTxHash: upload.hash,
    deployTxHash: deploy.hash,
    contractId,
  };
}

async function main() {
  console.log("=================================================================");
  console.log("  MERIDIAN PHASE 1 — REAL STELLAR TESTNET CONTRACT DEPLOYMENT");
  console.log("=================================================================");

  assertGitignoreBlocksEnv();
  const envMap = loadEnvMap();

  const networkPassphrase =
    envMap.STELLAR_NETWORK_PASSPHRASE || "Test SDF Network ; September 2015";
  const rpcUrl = envMap.SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";
  const horizonUrl = envMap.HORIZON_URL || "https://horizon-testnet.stellar.org";

  const server = new rpc.Server(rpcUrl);
  const latest = await server.getLatestLedger();
  console.log(`[Network]  RPC=${rpcUrl} | Ledger=${latest.sequence} | Protocol=${latest.protocolVersion}`);
  if (latest.protocolVersion < 30) {
    throw new Error(`Expected Protocol >= 30 for ML-DSA-65, got Protocol ${latest.protocolVersion}`);
  }

  let deployerKp;
  let generatedNewSecret = false;
  if (envMap.TESTNET_DEPLOYER_SECRET && envMap.TESTNET_DEPLOYER_SECRET.trim().length > 0) {
    deployerKp = Keypair.fromSecret(envMap.TESTNET_DEPLOYER_SECRET.trim());
    console.log(`[Deployer] Loaded existing TESTNET_DEPLOYER_SECRET from .env (${deployerKp.publicKey()})`);
  } else {
    deployerKp = Keypair.random();
    generatedNewSecret = true;
    console.log(`[Deployer] Generated fresh Testnet deployer keypair: ${deployerKp.publicKey()}`);
  }

  await ensureFundedTestnetAccount(horizonUrl, deployerKp);

  if (generatedNewSecret || !fs.existsSync(ENV_PATH)) {
    writeEnvUpdates({ TESTNET_DEPLOYER_SECRET: deployerKp.secret() });
    console.log(`[Env]      Saved TESTNET_DEPLOYER_SECRET to local gitignored .env`);
  }

  const mldsa = await uploadAndDeployContract(
    server,
    networkPassphrase,
    deployerKp,
    "meridian_mldsa_verifier.wasm",
    "MeridianMlDsaVerifier"
  );

  const policy = await uploadAndDeployContract(
    server,
    networkPassphrase,
    deployerKp,
    "meridian_agent_policy.wasm",
    "MeridianAgentPolicy"
  );

  writeEnvUpdates({
    TESTNET_DEPLOYER_SECRET: deployerKp.secret(),
    MLDSA_VERIFIER_ID: mldsa.contractId,
    AGENT_POLICY_ID: policy.contractId,
  });

  console.log("\n=================================================================");
  console.log("  PHASE 1 DEPLOYMENT SUMMARY (SAVED TO GITIGNORED .env)");
  console.log("=================================================================");
  console.log(
    JSON.stringify(
      {
        network: "testnet",
        protocolVersion: latest.protocolVersion,
        deployerPublicKey: deployerKp.publicKey(),
        mldsaVerifier: mldsa,
        agentPolicy: policy,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("\n[FATAL] Deployment failed:", err);
  process.exit(1);
});
