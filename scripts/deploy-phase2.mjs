#!/usr/bin/env node
/**
 * Meridian Phase 2 — Live Stellar Testnet Deployment & Live 3-Oracle Configuration
 *
 * Strictly zero-mock:
 * - Verifies `.gitignore` blocks `.env` before writing local `.env`
 * - Reuses existing `TESTNET_DEPLOYER_SECRET` from `.env` (never touches `OZ_API_KEY`)
 * - Uploads & deploys optimized `wasm32v1-none` artifacts for:
 *     1. `InvoiceRouter` (`meridian_invoice_router.wasm`)
 *     2. `OracleGuard` (`meridian_oracle_guard.wasm`)
 *     3. `MeridianDeFiRouter` (`meridian_defi_router.wasm`)
 * - Configures ALL 3 assets (`USDC`, `XLM`, `EURC`) in `OracleGuard` with 3 LIVE
 *   Stellar Testnet oracles each (Reflector CEX/FX + RedStone MultiFeed + Chainlink Proxy)
 * - Verifies live on-chain `OracleGuard::assert_price` for all 3 assets immediately
 * - Writes `INVOICE_ROUTER_ID`, `ORACLE_GUARD_ID`, `DEFI_ROUTER_ID` to local gitignored `.env`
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
  nativeToScVal,
  rpc,
  scValToNative,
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

// Live Stellar Testnet Chainlink Data Feeds Proxy IDs (verified on CBUF6IAD...)
const CHAINLINK_DATA_IDS = {
  USDC: "01a80ff216000332000000000000000000000000000000000000000000000000",
  XLM: "017be2f55a000332000000000000000000000000000000000000000000000000",
  EURC: "01962615c3000332000000000000000000000000000000000000000000000000",
};

function assertGitignoreBlocksEnv() {
  if (!fs.existsSync(GITIGNORE_PATH)) {
    throw new Error(".gitignore missing — refusing to write local .env");
  }
  const lines = fs
    .readFileSync(GITIGNORE_PATH, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim());
  if (!lines.includes(".env")) {
    throw new Error(".gitignore does not ignore .env — refusing to write local .env");
  }
}

function loadMergedEnv() {
  const exampleMap = dotenv.parse(fs.readFileSync(ENV_EXAMPLE_PATH, "utf8"));
  const localMap = fs.existsSync(ENV_PATH)
    ? dotenv.parse(fs.readFileSync(ENV_PATH, "utf8"))
    : {};
  // Local .env takes precedence when non-empty; example supplies Phase 2 public defaults
  const merged = { ...exampleMap };
  for (const [k, v] of Object.entries(localMap)) {
    if (v !== undefined && v.trim() !== "") {
      merged[k] = v.trim();
    }
  }
  return { merged, localMap };
}

function writeEnvUpdates(updates) {
  assertGitignoreBlocksEnv();
  let content = fs.existsSync(ENV_PATH)
    ? fs.readFileSync(ENV_PATH, "utf8")
    : fs.readFileSync(ENV_EXAMPLE_PATH, "utf8");

  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) continue;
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

async function readContractView(server, networkPassphrase, sourcePubKey, contractId, fnName, args = []) {
  const account = await server.getAccount(sourcePubKey);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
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

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`View ${contractId}.${fnName} failed: ${sim.error}`);
  }
  return scValToNative(sim.result.retval);
}

async function uploadAndDeployContract(
  server,
  networkPassphrase,
  deployerKp,
  wasmFileName,
  label,
  constructorArgs = []
) {
  const wasmPath = path.join(WASM_DIR, wasmFileName);
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`WASM artifact not found: ${wasmPath}. Run 'stellar contract build --optimize' first.`);
  }

  const wasmBytes = fs.readFileSync(wasmPath);
  const wasmHashBuf = crypto.createHash("sha256").update(wasmBytes).digest();
  const wasmHashHex = wasmHashBuf.toString("hex");
  console.log(`\n[${label}] WASM: ${wasmFileName} (${wasmBytes.length} bytes, sha256=${wasmHashHex})`);

  const upload = await submitSorobanOp(
    server,
    networkPassphrase,
    deployerKp,
    Operation.uploadContractWasm({ wasm: wasmBytes }),
    `${label}:upload`
  );
  console.log(`[${label}] Upload Tx:  ${upload.hash}`);
  console.log(`           Explorer:   ${EXPLORER_TX}/${upload.hash}`);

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
      constructorArgs,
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

// ============================================================================
// OracleGuard ScVal Builders (strict alphabetical ScMap key ordering)
// ============================================================================

function reflectorSourceScVal(contractId, symbolName) {
  // ReflectorAsset::Other(Symbol)
  const assetScVal = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("Other"),
    xdr.ScVal.scvSymbol(symbolName),
  ]);
  // ReflectorSource { asset, contract }
  const inner = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("asset"), val: assetScVal }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("contract"),
      val: Address.fromString(contractId).toScVal(),
    }),
  ]);
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Reflector"), inner]);
}

function redStoneSourceScVal(contractId, feedId, decimals = 8) {
  // RedStoneSource { contract, decimals, feed_id }
  const inner = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("contract"),
      val: Address.fromString(contractId).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("decimals"),
      val: xdr.ScVal.scvU32(decimals),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("feed_id"),
      val: xdr.ScVal.scvString(feedId),
    }),
  ]);
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("RedStone"), inner]);
}

function chainlinkSourceScVal(contractId, dataIdHex, decimals = 14) {
  // ChainlinkSource { contract, data_id, decimals }
  const inner = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("contract"),
      val: Address.fromString(contractId).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("data_id"),
      val: xdr.ScVal.scvBytes(Buffer.from(dataIdHex, "hex")),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("decimals"),
      val: xdr.ScVal.scvU32(decimals),
    }),
  ]);
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Chainlink"), inner]);
}

function assetGuardConfigScVal({
  assetDecimals,
  maxAgeSecs,
  maxDeviationBps,
  maxPrice,
  minPrice,
  minSources,
  sources,
}) {
  // Strictly lexicographical ScMap key order:
  // asset_decimals, max_age_secs, max_deviation_bps, max_price, min_price, min_sources, sources
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("asset_decimals"),
      val: xdr.ScVal.scvU32(assetDecimals),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_age_secs"),
      val: xdr.ScVal.scvU64(xdr.Uint64.fromString(String(maxAgeSecs))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_deviation_bps"),
      val: xdr.ScVal.scvU32(maxDeviationBps),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_price"),
      val: nativeToScVal(maxPrice, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("min_price"),
      val: nativeToScVal(minPrice, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("min_sources"),
      val: xdr.ScVal.scvU32(minSources),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("sources"),
      val: xdr.ScVal.scvVec(sources),
    }),
  ]);
}

async function main() {
  console.log("=======================================================================");
  console.log("  MERIDIAN PHASE 2 — REAL STELLAR TESTNET DEPLOYMENT & ORACLE CONFIG");
  console.log("=======================================================================");

  assertGitignoreBlocksEnv();
  const { merged: env } = loadMergedEnv();

  const networkPassphrase = env.STELLAR_NETWORK_PASSPHRASE || "Test SDF Network ; September 2015";
  const rpcUrl = env.SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";
  const horizonUrl = env.HORIZON_URL || "https://horizon-testnet.stellar.org";

  if (!env.TESTNET_DEPLOYER_SECRET) {
    throw new Error("TESTNET_DEPLOYER_SECRET missing in .env — run deploy-phase1.mjs first.");
  }
  const deployerKp = Keypair.fromSecret(env.TESTNET_DEPLOYER_SECRET);

  const server = new rpc.Server(rpcUrl);
  const latest = await server.getLatestLedger();
  console.log(`[Network]  RPC=${rpcUrl} | Ledger=${latest.sequence} | Protocol=${latest.protocolVersion}`);

  const acctRes = await fetch(`${horizonUrl}/accounts/${deployerKp.publicKey()}`);
  if (!acctRes.ok) {
    throw new Error(`Deployer account ${deployerKp.publicKey()} not funded on Testnet.`);
  }
  const acctJson = await acctRes.json();
  const xlmBal = acctJson.balances.find((b) => b.asset_type === "native")?.balance ?? "0";
  console.log(`[Deployer] ${deployerKp.publicKey()} (XLM balance: ${xlmBal})`);

  // 1. Deploy InvoiceRouter (no constructor)
  const invoiceRouter = await uploadAndDeployContract(
    server,
    networkPassphrase,
    deployerKp,
    "meridian_invoice_router.wasm",
    "InvoiceRouter"
  );

  // 2. Deploy OracleGuard (__constructor(admin))
  const oracleGuard = await uploadAndDeployContract(
    server,
    networkPassphrase,
    deployerKp,
    "meridian_oracle_guard.wasm",
    "OracleGuard",
    [Address.fromString(deployerKp.publicKey()).toScVal()]
  );

  // 3. Configure LIVE 3-Oracle Feeds on OracleGuard for Circle USDC, XLM, and Circle EURC
  console.log("\n--- Configuring LIVE 3-Oracle Feeds on OracleGuard (min_sources = 3) ---");
  const oracleConfigs = [
    {
      symbol: "USDC",
      asset: env.USDC_SAC,
      config: assetGuardConfigScVal({
        assetDecimals: 7,
        maxAgeSecs: 90_000, // ~25h for Testnet Chainlink/RedStone 24h stablecoin heartbeats
        maxDeviationBps: 200, // 2.00% max cross-oracle spread
        minPrice: 90_000_000_000_000n, // $0.90 (14 decimals)
        maxPrice: 110_000_000_000_000n, // $1.10 (14 decimals)
        minSources: 3,
        sources: [
          reflectorSourceScVal(env.REFLECTOR_CEX_ORACLE, "USDC"),
          redStoneSourceScVal(env.REDSTONE_ORACLE, "USDC", 8),
          chainlinkSourceScVal(env.CHAINLINK_PROXY, CHAINLINK_DATA_IDS.USDC, 14),
        ],
      }),
    },
    {
      symbol: "XLM",
      asset: env.XLM_SAC,
      config: assetGuardConfigScVal({
        assetDecimals: 7,
        maxAgeSecs: 14_400, // 4h freshness window for XLM
        maxDeviationBps: 200, // 2.00% max cross-oracle spread
        minPrice: 1_000_000_000_000n, // $0.01 (14 decimals)
        maxPrice: 500_000_000_000_000n, // $5.00 (14 decimals)
        minSources: 3,
        sources: [
          reflectorSourceScVal(env.REFLECTOR_CEX_ORACLE, "XLM"),
          redStoneSourceScVal(env.REDSTONE_ORACLE, "XLM", 8),
          chainlinkSourceScVal(env.CHAINLINK_PROXY, CHAINLINK_DATA_IDS.XLM, 14),
        ],
      }),
    },
    {
      symbol: "EURC",
      asset: env.EURC_SAC,
      config: assetGuardConfigScVal({
        assetDecimals: 7,
        maxAgeSecs: 90_000, // ~25h for Testnet Chainlink 24h EURC/USD heartbeat
        maxDeviationBps: 200, // 2.00% max cross-oracle spread
        minPrice: 80_000_000_000_000n, // $0.80 (14 decimals)
        maxPrice: 150_000_000_000_000n, // $1.50 (14 decimals)
        minSources: 3,
        sources: [
          reflectorSourceScVal(env.REFLECTOR_CEX_ORACLE, "EURC"),
          reflectorSourceScVal(env.REFLECTOR_FX_ORACLE, "EUR"),
          chainlinkSourceScVal(env.CHAINLINK_PROXY, CHAINLINK_DATA_IDS.EURC, 14),
        ],
      }),
    },
  ];

  const configTxs = {};
  const liveQuotes = {};
  for (const item of oracleConfigs) {
    const res = await submitSorobanOp(
      server,
      networkPassphrase,
      deployerKp,
      Operation.invokeContractFunction({
        contract: oracleGuard.contractId,
        function: "configure_asset",
        args: [Address.fromString(item.asset).toScVal(), item.config],
      }),
      `configure-oracle:${item.symbol}`
    );
    configTxs[item.symbol] = res.hash;
    console.log(`[OracleGuard] Configured ${item.symbol} (${item.asset}) -> Tx: ${EXPLORER_TX}/${res.hash}`);

    const price = await readContractView(
      server,
      networkPassphrase,
      deployerKp.publicKey(),
      oracleGuard.contractId,
      "assert_price",
      [Address.fromString(item.asset).toScVal()]
    );
    liveQuotes[item.symbol] = {
      priceUsd: Number(price.price) / 1e14,
      rawPrice14d: price.price.toString(),
      validSources: Number(price.valid_sources),
      totalSources: Number(price.total_sources),
      spreadBps: Number(price.spread_bps),
      oldestTimestamp: Number(price.oldest_timestamp),
      newestTimestamp: Number(price.newest_timestamp),
    };
    console.log(
      `  [LIVE VERIFIED] ${item.symbol} = $${liveQuotes[item.symbol].priceUsd.toFixed(6)} ` +
        `(${price.valid_sources}/${price.total_sources} oracles, spread=${price.spread_bps} bps)`
    );
  }

  // 4. Deploy MeridianDeFiRouter (__constructor(oracle_guard, xoxno_controller, xoxno_position_nft, soroswap_router))
  const defiRouter = await uploadAndDeployContract(
    server,
    networkPassphrase,
    deployerKp,
    "meridian_defi_router.wasm",
    "MeridianDeFiRouter",
    [
      Address.fromString(oracleGuard.contractId).toScVal(),
      Address.fromString(env.XOXNO_CONTROLLER).toScVal(),
      Address.fromString(env.XOXNO_POSITION_NFT).toScVal(),
      Address.fromString(env.SOROSWAP_ROUTER).toScVal(),
    ]
  );

  const routerCfg = await readContractView(
    server,
    networkPassphrase,
    deployerKp.publicKey(),
    defiRouter.contractId,
    "get_config"
  );
  console.log(`[MeridianDeFiRouter] Live resolved XOXNO Pool: ${routerCfg.xoxno_pool}`);

  // 5. Persist Phase 2 public constants & newly deployed Contract IDs into local gitignored .env
  //    (NEVER overwrites TESTNET_DEPLOYER_SECRET, MLDSA_VERIFIER_ID, AGENT_POLICY_ID, or OZ_API_KEY)
  writeEnvUpdates({
    EURC_ISSUER: env.EURC_ISSUER,
    EURC_SAC: env.EURC_SAC,
    XLM_SAC: env.XLM_SAC,
    REFLECTOR_CEX_ORACLE: env.REFLECTOR_CEX_ORACLE,
    REFLECTOR_FX_ORACLE: env.REFLECTOR_FX_ORACLE,
    REDSTONE_ORACLE: env.REDSTONE_ORACLE,
    CHAINLINK_PROXY: env.CHAINLINK_PROXY,
    XOXNO_CONTROLLER: env.XOXNO_CONTROLLER,
    XOXNO_POSITION_NFT: env.XOXNO_POSITION_NFT,
    XOXNO_SWAP_ROUTER: env.XOXNO_SWAP_ROUTER,
    SOROSWAP_ROUTER: env.SOROSWAP_ROUTER,
    SOROSWAP_FACTORY: env.SOROSWAP_FACTORY,
    INVOICE_ROUTER_ID: invoiceRouter.contractId,
    ORACLE_GUARD_ID: oracleGuard.contractId,
    DEFI_ROUTER_ID: defiRouter.contractId,
  });

  console.log("\n=======================================================================");
  console.log("  PHASE 2 DEPLOYMENT SUMMARY (SAVED TO GITIGNORED .env)");
  console.log("=======================================================================");
  console.log(
    JSON.stringify(
      {
        network: "testnet",
        protocolVersion: latest.protocolVersion,
        deployerPublicKey: deployerKp.publicKey(),
        invoiceRouter,
        oracleGuard,
        defiRouter,
        resolvedXoxnoPool: routerCfg.xoxno_pool,
        oracleConfigTxs: configTxs,
        liveQuotes,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("\n[FATAL] Phase 2 deployment failed:", err);
  process.exit(1);
});
