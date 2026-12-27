#!/usr/bin/env node
/**
 * Meridian — Reproducible Soroban WASM Build Verification (Local vs Live On-Chain RPC)
 *
 * Compares locally compiled Soroban `.wasm` artifacts in `target/wasm32v1-none/release/`
 * directly against the live on-chain `wasm_hash` stored on Stellar Testnet via Soroban RPC
 * (`getLedgerEntries` on each deployed contract's `LedgerKeyContractInstance`).
 *
 * Strict honesty rules:
 * - Never labels a contract MATCH/VERIFIED unless `sha256(local_wasm) === on_chain_wasm_hash`.
 * - Prints full 64-char SHA-256 hashes, byte sizes, live RPC ledger, and toolchain versions.
 * - Exits with code 1 if any artifact is missing, RPC fails, or any hash mismatches on-chain.
 *
 * Usage:
 *   npm run verify:wasm              # Compare existing local builds against live Testnet RPC
 *   npm run verify:wasm:build        # Clean WASMs, rebuild fresh from source, then compare live
 *   node scripts/verify-wasm.mjs --build --json
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Address, rpc as SorobanRpc, xdr } from "@stellar/stellar-sdk";
import { config } from "../server/config.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const RELEASE_DIR = path.join(ROOT, "target", "wasm32v1-none", "release");

export const DEPLOYED_CONTRACT_SPECS = Object.freeze([
  {
    key: "mldsaVerifier",
    name: "MeridianMlDsaVerifier",
    crate: "contracts/mldsa-verifier",
    wasmFile: "meridian_mldsa_verifier.wasm",
    contractId: config.mldsaVerifierId,
    registryName: "unverified/meridian-mldsa-verifier",
    expectedBytes: 3310,
    linuxCiObservedSha256: null, // cross-OS identical to published on-chain WASM
  },
  {
    key: "agentPolicy",
    name: "MeridianAgentPolicy",
    crate: "contracts/agent-policy",
    wasmFile: "meridian_agent_policy.wasm",
    contractId: config.agentPolicyId,
    registryName: "unverified/meridian-agent-policy",
    expectedBytes: 21380,
    linuxCiObservedSha256:
      "7a29c5d139bc48ec40de4d9209ed1c8f1ee94866832b278e6937d51566d36442",
  },
  {
    key: "invoiceRouter",
    name: "InvoiceRouter",
    crate: "contracts/invoice-router",
    wasmFile: "meridian_invoice_router.wasm",
    contractId: config.invoiceRouterId,
    registryName: "unverified/meridian-invoice-router",
    expectedBytes: 16610,
    linuxCiObservedSha256:
      "a1f9aa325cf568bdb2d3d06b9e2e836b3852d12688ebba2add7e13de55186d0f",
  },
  {
    key: "oracleGuard",
    name: "OracleGuard",
    crate: "contracts/oracle-guard",
    wasmFile: "meridian_oracle_guard.wasm",
    contractId: config.oracleGuardId,
    registryName: "unverified/meridian-oracle-guard",
    expectedBytes: 28805,
    linuxCiObservedSha256: null, // cross-OS identical to published on-chain WASM
  },
  {
    key: "defiRouter",
    name: "MeridianDeFiRouter (Yield & Skewed-Pool Guard)",
    crate: "contracts/defi-router",
    wasmFile: "meridian_defi_router.wasm",
    contractId: config.defiRouterId,
    registryName: "unverified/meridian-defi-router",
    expectedBytes: 22349,
    linuxCiObservedSha256:
      "9620806c0e10c83db9ca4e5adfb326c5187798e453b083952c47f0e34e5a4129",
  },
  {
    key: "parityDeFiRouter",
    name: "MeridianDeFiRouter (Parity Swap Router)",
    crate: "contracts/defi-router",
    wasmFile: "meridian_defi_router.wasm",
    contractId: config.defiRouterParityId,
    registryName: "Same WASM as unverified/meridian-defi-router (unaudited)",
    expectedBytes: 22349,
    linuxCiObservedSha256:
      "9620806c0e10c83db9ca4e5adfb326c5187798e453b083952c47f0e34e5a4129",
  },
]);

export function classifyWasmComparison({
  localSha256,
  localBytes,
  onChainSha256,
  expectedBytes,
  linuxCiObservedSha256,
  platform = process.platform,
}) {
  if (!onChainSha256) {
    return {
      status: "RPC_UNAVAILABLE",
      exactOnChainMatch: false,
      note: "Could not read on-chain wasm_hash from Soroban RPC",
    };
  }
  if (!localSha256) {
    return {
      status: "MISSING_LOCAL_WASM",
      exactOnChainMatch: false,
      note: "Local .wasm artifact missing — run with --build to compile from source",
    };
  }
  if (localSha256 === onChainSha256) {
    return {
      status: "MATCH",
      exactOnChainMatch: true,
      note:
        localBytes === expectedBytes
          ? "Exact SHA-256 and byte-size match against live on-chain contract"
          : `Exact SHA-256 match against live on-chain contract (${localBytes} bytes)`,
    };
  }
  if (
    platform === "linux" &&
    linuxCiObservedSha256 &&
    localSha256 === linuxCiObservedSha256 &&
    localBytes === expectedBytes
  ) {
    return {
      status: "CROSS_OS_MISMATCH",
      exactOnChainMatch: false,
      note:
        "NOT an exact on-chain hash match: matches pinned Linux CI build (identical byte size, OS path-separator compiler drift vs Windows-compiled on-chain WASM)",
    };
  }
  return {
    status: "MISMATCH",
    exactOnChainMatch: false,
    note: `Local build SHA-256 does NOT match live on-chain wasm_hash (local ${localBytes} B vs expected ${expectedBytes} B)`,
  };
}

function safeCmdVersion(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)[0] || "unknown";
  } catch {
    return "unavailable";
  }
}

function readLocalWasm(wasmFile) {
  const fullPath = path.join(RELEASE_DIR, wasmFile);
  if (!fs.existsSync(fullPath)) {
    return { exists: false, filePath: fullPath, bytes: null, sha256: null };
  }
  const buf = fs.readFileSync(fullPath);
  return {
    exists: true,
    filePath: fullPath,
    bytes: buf.length,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

async function fetchLiveOnChainWasmHashes(rpcUrl, contractIds) {
  const server = new SorobanRpc.Server(rpcUrl, {
    allowHttp: rpcUrl.startsWith("http://"),
  });
  const keys = contractIds.map((contractId) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      })
    )
  );
  const res = await server.getLedgerEntries(...keys);
  const hashes = new Map();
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
      hashes.set(cid, hex);
    }
  }
  return {
    latestLedger: res.latestLedger ?? null,
    hashes,
  };
}

function rebuildFromSource(quiet) {
  // Remove previously built meridian_*.wasm outputs to guarantee a true fresh compile
  if (fs.existsSync(RELEASE_DIR)) {
    for (const file of fs.readdirSync(RELEASE_DIR)) {
      if (file.startsWith("meridian_") && file.endsWith(".wasm")) {
        fs.rmSync(path.join(RELEASE_DIR, file), { force: true });
      }
    }
  }
  const cmd = process.platform === "win32" ? "stellar.exe" : "stellar";
  const res = spawnSync(cmd, ["contract", "build", "--optimize"], {
    cwd: ROOT,
    stdio: quiet ? "pipe" : "inherit",
    shell: false,
  });
  if (res.status !== 0) {
    if (quiet && res.stderr) process.stderr.write(res.stderr);
    throw new Error(`stellar contract build --optimize failed with exit code ${res.status}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const doBuild = argv.includes("--build");
  const asJson = argv.includes("--json");

  if (doBuild) {
    if (!asJson) {
      console.log("Rebuilding all 5 Soroban contract crates fresh from source (`stellar contract build --optimize`)...\n");
    }
    rebuildFromSource(asJson);
  }

  const rpcUrl = config.sorobanRpcUrl;
  const contractIds = DEPLOYED_CONTRACT_SPECS.map((s) => s.contractId);
  const { latestLedger, hashes: onChainMap } = await fetchLiveOnChainWasmHashes(
    rpcUrl,
    contractIds
  );

  const rustcVersion = safeCmdVersion("rustc", ["--version"]);
  const stellarVersion = safeCmdVersion(process.platform === "win32" ? "stellar.exe" : "stellar", [
    "--version",
  ]);

  const results = [];
  let exactMatches = 0;

  for (const spec of DEPLOYED_CONTRACT_SPECS) {
    const local = readLocalWasm(spec.wasmFile);
    const onChainSha256 = onChainMap.get(spec.contractId) ?? null;
    const verdict = classifyWasmComparison({
      localSha256: local.sha256,
      localBytes: local.bytes,
      onChainSha256,
      expectedBytes: spec.expectedBytes,
      linuxCiObservedSha256: spec.linuxCiObservedSha256,
      platform: process.platform,
    });
    if (verdict.exactOnChainMatch) exactMatches++;

    results.push({
      key: spec.key,
      name: spec.name,
      crate: spec.crate,
      contractId: spec.contractId,
      wasmFile: spec.wasmFile,
      localBytes: local.bytes,
      expectedBytes: spec.expectedBytes,
      localSha256: local.sha256,
      onChainSha256,
      status: verdict.status,
      exactOnChainMatch: verdict.exactOnChainMatch,
      note: verdict.note,
    });
  }

  const uniqueCrates = new Set(DEPLOYED_CONTRACT_SPECS.map((s) => s.wasmFile)).size;
  const matchedUniqueCrates = new Set(
    results.filter((r) => r.exactOnChainMatch).map((r) => r.wasmFile)
  ).size;

  const report = {
    network: config.network,
    sorobanRpcUrl: rpcUrl,
    verifiedAt: new Date().toISOString(),
    rpcLatestLedger: latestLedger,
    hostPlatform: `${process.platform}/${process.arch}`,
    toolchain: {
      rustc: rustcVersion,
      stellarCli: stellarVersion,
    },
    rebuiltFromSource: doBuild,
    summary: {
      deployedInstancesTotal: results.length,
      deployedInstancesMatched: exactMatches,
      uniqueCratesTotal: uniqueCrates,
      uniqueCratesMatched: matchedUniqueCrates,
      allMatchedOnChain: exactMatches === results.length,
    },
    contracts: results,
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("========================================================================");
    console.log("Meridian — Live On-Chain Soroban WASM Build Verification");
    console.log("========================================================================");
    console.log(`Network:     Stellar ${report.network} (${rpcUrl})`);
    console.log(`RPC Ledger:  #${latestLedger ?? "unknown"}`);
    console.log(`Host OS:     ${report.hostPlatform}`);
    console.log(`Toolchain:   ${rustcVersion} | ${stellarVersion}`);
    console.log(`Fresh build: ${doBuild ? "YES (rebuilt from contracts/ source)" : "NO (used existing target/ WASMs)"}`);
    console.log("------------------------------------------------------------------------");
    for (const r of results) {
      const badge = r.exactOnChainMatch ? "[MATCH]" : `[${r.status}]`;
      console.log(`${badge} ${r.name}`);
      console.log(`  Contract:  ${r.contractId}`);
      console.log(`  Artifact:  ${r.wasmFile} (${r.localBytes ?? "missing"} B)`);
      console.log(`  Local:     ${r.localSha256 ?? "missing"}`);
      console.log(`  On-chain:  ${r.onChainSha256 ?? "unavailable"}`);
      console.log(`  Detail:    ${r.note}`);
    }
    console.log("------------------------------------------------------------------------");
    console.log(
      `Summary: ${exactMatches}/${results.length} deployed instances (${matchedUniqueCrates}/${uniqueCrates} unique crates) EXACT SHA-256 MATCH against live Stellar Testnet RPC.`
    );
  }

  if (exactMatches !== results.length) {
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error("WASM verification failed:", err?.message || err);
    process.exit(1);
  });
}
