import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import config from "./config.mjs";
import { redactSecrets } from "./relayer.mjs";

const FRIENDBOT_URL = "https://friendbot.stellar.org";
const EXPLORER_TX_BASE = "https://stellar.expert/explorer/testnet/tx";
const EXPLORER_ACCOUNT_BASE = "https://stellar.expert/explorer/testnet/account";
const DUMMY_READ_ACCOUNT = new Account(
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  "0"
);

const MAX_FAUCET_USDC = 50;
const STROOPS_SCALE = 10_000_000n;

const rpcServer = new rpc.Server(config.sorobanRpcUrl);
const horizonServer = new Horizon.Server(config.horizonUrl);

const USDC_ASSET = new Asset("USDC", config.usdcIssuer);
const EURC_ASSET = new Asset("EURC", config.eurcIssuer);

export class FaucetError extends Error {
  constructor(status, message, details = undefined) {
    super(redactSecrets(message));
    this.name = "FaucetError";
    this.status = status;
    this.details = details;
  }
}

/**
 * Parse a positive decimal USDC amount (string or number) into exact 7-decimal stroops BigInt
 * and normalized Horizon decimal string.
 */
function parseUsdcAmount(rawAmount, defaultStr = "15") {
  const raw = rawAmount === undefined || rawAmount === null || rawAmount === ""
    ? defaultStr
    : String(rawAmount).trim();

  if (!/^\d+(\.\d{1,7})?$/.test(raw)) {
    throw new FaucetError(
      400,
      `Invalid usdcAmount "${raw}": must be a positive decimal with up to 7 decimal places`
    );
  }

  const [whole, frac = ""] = raw.split(".");
  const stroops = BigInt(whole) * STROOPS_SCALE + BigInt(frac.padEnd(7, "0"));
  if (stroops <= 0n) {
    throw new FaucetError(400, "usdcAmount must be greater than 0");
  }
  const maxStroops = BigInt(MAX_FAUCET_USDC) * STROOPS_SCALE;
  if (stroops > maxStroops) {
    throw new FaucetError(
      400,
      `usdcAmount exceeds Testnet faucet cap of ${MAX_FAUCET_USDC} USDC per request`
    );
  }

  const normalizedStr = formatStroops(stroops);
  return { stroops, normalizedStr };
}

function formatStroops(stroopsBigInt) {
  const n = BigInt(stroopsBigInt);
  const whole = n / STROOPS_SCALE;
  const frac = (n % STROOPS_SCALE).toString().padStart(7, "0").replace(/0+$/, "");
  return frac.length > 0 ? `${whole}.${frac}` : whole.toString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fundAccountViaFriendbot(publicKey, retries = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
      if (res.ok) {
        const data = await res.json();
        if (!data?.hash) {
          throw new Error("Friendbot succeeded without returning a transaction hash");
        }
        return data.hash;
      }
      const text = await res.text();
      if (res.status === 400 && text.toLowerCase().includes("createaccountalreadyexist")) {
        return null;
      }
      lastErr = new Error(`Friendbot HTTP ${res.status}: ${text.slice(0, 200)}`);
    } catch (err) {
      lastErr = err;
    }
    if (attempt < retries) {
      await sleep(attempt * 1500);
    }
  }
  throw new FaucetError(
    502,
    `Friendbot funding failed for ${publicKey}: ${redactSecrets(lastErr?.message || "unknown error")}`
  );
}

async function submitTrustlinesTx(keypair, assets) {
  const account = await horizonServer.loadAccount(keypair.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  });
  for (const asset of assets) {
    builder.addOperation(Operation.changeTrust({ asset }));
  }
  const tx = builder.setTimeout(120).build();
  tx.sign(keypair);
  const res = await horizonServer.submitTransaction(tx);
  return res.hash;
}

async function acquireCircleUsdcViaHorizonSdex(keypair, destUsdcAmountStr) {
  const pathUrl =
    `${config.horizonUrl}/paths/strict-receive` +
    `?source_assets=native` +
    `&destination_asset_type=credit_alphanum4` +
    `&destination_asset_code=USDC` +
    `&destination_asset_issuer=${encodeURIComponent(config.usdcIssuer)}` +
    `&destination_amount=${encodeURIComponent(destUsdcAmountStr)}`;

  const pathRes = await fetch(pathUrl);
  if (!pathRes.ok) {
    throw new FaucetError(
      502,
      `Horizon SDEX strict-receive path lookup failed (HTTP ${pathRes.status})`
    );
  }
  const pathJson = await pathRes.json();
  const bestPath = pathJson?._embedded?.records?.[0];
  if (!bestPath) {
    throw new FaucetError(
      502,
      `No live Stellar Testnet SDEX path found for XLM -> ${destUsdcAmountStr} Circle USDC`
    );
  }

  const sdexPathAssets = (bestPath.path ?? []).map((hop) =>
    hop.asset_type === "native" ? Asset.native() : new Asset(hop.asset_code, hop.asset_issuer)
  );
  const sendMaxXlm = Math.min(
    9500,
    Math.ceil(Number(bestPath.source_amount) * 1.6 + 50)
  ).toString();

  const account = await horizonServer.loadAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: sendMaxXlm,
        destination: keypair.publicKey(),
        destAsset: USDC_ASSET,
        destAmount: destUsdcAmountStr,
        path: sdexPathAssets,
      })
    )
    .setTimeout(120)
    .build();
  tx.sign(keypair);

  const res = await horizonServer.submitTransaction(tx);
  return {
    hash: res.hash,
    quotedSourceXlm: bestPath.source_amount,
    sendMaxXlm,
  };
}

async function transferUsdcSac(senderKp, destinationAddress, amountStroops) {
  const sourceAccount = await rpcServer.getAccount(senderKp.publicKey());
  const tx = new TransactionBuilder(sourceAccount, {
    fee: "1000",
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: config.usdcSac,
        function: "transfer",
        args: [
          Address.fromString(senderKp.publicKey()).toScVal(),
          Address.fromString(destinationAddress).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" }),
        ],
      })
    )
    .setTimeout(120)
    .build();

  const prepared = await rpcServer.prepareTransaction(tx);
  prepared.sign(senderKp);

  const sendRes = await rpcServer.sendTransaction(prepared);
  if (sendRes.status !== "PENDING") {
    const errXdr = sendRes.errorResult?.toXdr?.("base64");
    throw new FaucetError(
      502,
      `USDC SAC transfer submission failed (${sendRes.status})${errXdr ? `: ${errXdr}` : ""}`
    );
  }

  const txRes = await rpcServer.pollTransaction(sendRes.hash, { attempts: 30 });
  if (txRes.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new FaucetError(
      502,
      `USDC SAC transfer failed on-chain (${txRes.status}) hash=${sendRes.hash}`
    );
  }

  return {
    hash: sendRes.hash,
    ledger: txRes.ledger,
  };
}

async function readUsdcSacBalance(address) {
  try {
    const tx = new TransactionBuilder(DUMMY_READ_ACCOUNT, {
      fee: BASE_FEE,
      networkPassphrase: config.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: config.usdcSac,
          function: "balance",
          args: [Address.fromString(address).toScVal()],
        })
      )
      .setTimeout(30)
      .build();
    const sim = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(sim) && sim.result?.retval) {
      return BigInt(scValToNative(sim.result.retval));
    }
  } catch {
    // Non-fatal balance read fallback
  }
  return null;
}

/**
 * REAL 1-Click Testnet Tour Funder (Zero CAPTCHA, Zero Mocks):
 * 1. Funds a fresh ephemeral G-account via Stellar Testnet Friendbot (10,000 XLM)
 * 2. Adds official Circle Testnet USDC trustline
 * 3. Swaps XLM -> REAL official Circle Testnet USDC on live Horizon Testnet SDEX
 * 4. Transfers REAL official Circle Testnet USDC into `smartAccountId` (`C...` or `G...`)
 *
 * Returns ALL real Stellar Testnet transaction hashes (`friendbotTx`, `trustlineTx`,
 * `sdexSwapTx`, `transferTx`, `usdcAmount`, `smartAccountId`).
 */
export async function fundSmartAccountWithUsdc(smartAccountId, usdcAmount = "15") {
  if (
    typeof smartAccountId !== "string" ||
    (!StrKey.isValidContract(smartAccountId.trim()) &&
      !StrKey.isValidEd25519PublicKey(smartAccountId.trim()))
  ) {
    throw new FaucetError(
      400,
      "smartAccountId must be a valid Stellar contract (C...) or account (G...) address"
    );
  }
  const target = smartAccountId.trim();
  const { stroops, normalizedStr } = parseUsdcAmount(usdcAmount, "15");

  // Acquire at least 1 USDC via SDEX if requested amount is tiny to avoid SDEX dust issues
  const sdexAcquireStr = stroops < STROOPS_SCALE ? "1" : normalizedStr;

  const ephemeralKp = Keypair.random();
  const friendbotTx = await fundAccountViaFriendbot(ephemeralKp.publicKey());
  const trustlineTx = await submitTrustlinesTx(ephemeralKp, [USDC_ASSET]);
  const sdexSwap = await acquireCircleUsdcViaHorizonSdex(ephemeralKp, sdexAcquireStr);
  const transfer = await transferUsdcSac(ephemeralKp, target, stroops);

  const balanceStroops = await readUsdcSacBalance(target);

  return {
    success: true,
    smartAccountId: target,
    usdcAmount: normalizedStr,
    amountStroops: stroops.toString(),
    usdcAsset: `USDC:${config.usdcIssuer}`,
    usdcSac: config.usdcSac,
    fundingAccount: ephemeralKp.publicKey(),
    friendbotTx,
    trustlineTx,
    sdexSwapTx: sdexSwap.hash,
    transferTx: transfer.hash,
    ledger: transfer.ledger,
    quotedSourceXlm: sdexSwap.quotedSourceXlm,
    ...(balanceStroops !== null
      ? {
          balanceStroops: balanceStroops.toString(),
          balanceUsdc: formatStroops(balanceStroops),
        }
      : {}),
    explorerUrls: {
      friendbot: friendbotTx ? `${EXPLORER_TX_BASE}/${friendbotTx}` : null,
      trustline: `${EXPLORER_TX_BASE}/${trustlineTx}`,
      sdexSwap: `${EXPLORER_TX_BASE}/${sdexSwap.hash}`,
      transfer: `${EXPLORER_TX_BASE}/${transfer.hash}`,
    },
  };
}

/**
 * Simulate a REAL remote Testnet client paying a CAP-84 muxed `W...` (or `C...` / `G...`) invoice:
 * 1. Creates and funds a real remote Testnet client G-account via Friendbot
 * 2. Adds official Circle Testnet USDC trustline & acquires REAL Circle USDC via Horizon SDEX
 * 3. Executes REAL Soroban `USDC_SAC.transfer(clientG, targetAddress, amountStroops)` on Stellar Testnet
 */
export async function simulateRemoteClientInvoicePayment({ targetAddress, amountUsdc = "1" }) {
  if (typeof targetAddress !== "string" || !targetAddress.trim()) {
    throw new FaucetError(400, "targetAddress is required");
  }
  const target = targetAddress.trim();
  const isMuxedContract = StrKey.isValidMuxedContract(target);
  const isValidTarget =
    isMuxedContract ||
    StrKey.isValidContract(target) ||
    StrKey.isValidEd25519PublicKey(target) ||
    StrKey.isValidMed25519PublicKey(target);

  if (!isValidTarget) {
    throw new FaucetError(
      400,
      "targetAddress must be a valid CAP-84 muxed contract (W...), contract (C...), or account (G.../M...) address"
    );
  }

  // Validate Address.fromString can parse it before funding an account on Testnet
  try {
    Address.fromString(target);
  } catch (err) {
    throw new FaucetError(
      400,
      `Invalid Stellar address "${target}": ${redactSecrets(err?.message || "unparseable")}`
    );
  }

  const { stroops, normalizedStr } = parseUsdcAmount(amountUsdc, "1");
  // Acquire at least 1 USDC on SDEX so sub-dollar invoices (e.g. 0.20 USDC) never hit SDEX dust errors
  const sdexAcquireStr = stroops < STROOPS_SCALE ? "1" : normalizedStr;

  const clientKp = Keypair.random();
  const friendbotTx = await fundAccountViaFriendbot(clientKp.publicKey());
  const trustlineTx = await submitTrustlinesTx(clientKp, [USDC_ASSET]);
  const sdexSwap = await acquireCircleUsdcViaHorizonSdex(clientKp, sdexAcquireStr);
  const transfer = await transferUsdcSac(clientKp, target, stroops);

  return {
    success: true,
    clientPublicKey: clientKp.publicKey(),
    transferTxHash: transfer.hash,
    hash: transfer.hash,
    ledger: transfer.ledger,
    targetAddress: target,
    isMuxedContract,
    amountUsdc: normalizedStr,
    amountStroops: stroops.toString(),
    friendbotTx,
    trustlineTx,
    sdexSwapTx: sdexSwap.hash,
    explorerUrl: `${EXPLORER_TX_BASE}/${transfer.hash}`,
    explorerUrls: {
      friendbot: friendbotTx ? `${EXPLORER_TX_BASE}/${friendbotTx}` : null,
      trustline: `${EXPLORER_TX_BASE}/${trustlineTx}`,
      sdexSwap: `${EXPLORER_TX_BASE}/${sdexSwap.hash}`,
      transfer: `${EXPLORER_TX_BASE}/${transfer.hash}`,
    },
  };
}

/**
 * Create or ensure a real Stellar Testnet merchant/supplier G-account funded via Friendbot
 * with official Circle Testnet USDC + Circle Testnet EURC trustlines on demand.
 *
 * NOTE: HTTP routes MUST NOT expose `keypair` or secret seeds to clients!
 */
async function retryHorizonOp(fn, { attempts = 3, baseDelayMs = 700, treat404AsFinal = false } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.response?.status ?? err?.status;
      if (treat404AsFinal && status === 404) {
        throw err;
      }
      if (i < attempts) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * i));
      }
    }
  }
  throw lastErr;
}

export async function ensureAccountWithUsdcTrustline(
  secretOrNew = null,
  { includeEurc = true, includeKeypair = false } = {}
) {
  let kp;
  if (secretOrNew instanceof Keypair) {
    kp = secretOrNew;
  } else if (
    typeof secretOrNew === "string" &&
    secretOrNew.trim() &&
    secretOrNew.trim().toLowerCase() !== "new"
  ) {
    if (!StrKey.isValidEd25519SecretSeed(secretOrNew.trim())) {
      throw new FaucetError(400, "Invalid Stellar secret seed provided to ensureAccountWithUsdcTrustline");
    }
    kp = Keypair.fromSecret(secretOrNew.trim());
  } else {
    kp = Keypair.random();
  }

  const publicKey = kp.publicKey();
  let account = null;
  let friendbotTx = null;
  let alreadyExisted = false;

  try {
    account = await retryHorizonOp(() => horizonServer.loadAccount(publicKey), {
      attempts: 3,
      baseDelayMs: 650,
      treat404AsFinal: true,
    });
    alreadyExisted = true;
  } catch (err) {
    const status = err?.response?.status ?? err?.status;
    if (status !== 404) {
      throw new FaucetError(
        502,
        `Horizon account lookup failed for ${publicKey}: ${redactSecrets(err?.message || "unknown error")}`
      );
    }
  }

  if (!account) {
    friendbotTx = await retryHorizonOp(() => fundAccountViaFriendbot(publicKey), {
      attempts: 3,
      baseDelayMs: 900,
    });
    account = await retryHorizonOp(() => horizonServer.loadAccount(publicKey), {
      attempts: 4,
      baseDelayMs: 800,
    });
  }

  const hasTrustline = (code, issuer) =>
    account.balances.some(
      (b) => b.asset_code === code && b.asset_issuer === issuer
    );

  const missingAssets = [];
  if (!hasTrustline("USDC", config.usdcIssuer)) {
    missingAssets.push(USDC_ASSET);
  }
  if (includeEurc && !hasTrustline("EURC", config.eurcIssuer)) {
    missingAssets.push(EURC_ASSET);
  }

  let trustlineTx = null;
  if (missingAssets.length > 0) {
    trustlineTx = await submitTrustlinesTx(kp, missingAssets);
  }

  const trustlines = includeEurc ? ["USDC", "EURC"] : ["USDC"];

  const result = {
    success: true,
    publicKey,
    alreadyExisted,
    trustlines,
    addedTrustlines: missingAssets.map((a) => a.code),
    assets: {
      usdc: { code: "USDC", issuer: config.usdcIssuer, sac: config.usdcSac },
      ...(includeEurc
        ? { eurc: { code: "EURC", issuer: config.eurcIssuer, sac: config.eurcSac } }
        : {}),
    },
    friendbotTx,
    trustlineTx,
    explorerUrl: `${EXPLORER_ACCOUNT_BASE}/${publicKey}`,
    explorerUrls: {
      account: `${EXPLORER_ACCOUNT_BASE}/${publicKey}`,
      friendbot: friendbotTx ? `${EXPLORER_TX_BASE}/${friendbotTx}` : null,
      trustline: trustlineTx ? `${EXPLORER_TX_BASE}/${trustlineTx}` : null,
    },
  };

  if (includeKeypair) {
    return { ...result, keypair: kp };
  }
  return result;
}
