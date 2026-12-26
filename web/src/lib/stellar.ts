/**
 * Meridian Phase 4 — Browser-Side Stellar Protocol 30 Transaction & Signing Toolkit
 *
 * Live Stellar Testnet Toolkit:
 * - Builds real OpenZeppelin v0.8.0 Smart Account `AuthDigestPreimage` & `AuthPayload`
 * - Supports WebAuthn Passkey Smart Accounts via `smart-account-kit@0.11.1` + `/api/relayer`
 * - Supports Ed25519 Testnet Smart Accounts (0 XLM gasless deployment via `/api/relayer`)
 * - Supports Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Post-Quantum signing via `@noble/post-quantum/ml-dsa.js`
 * - Encodes exact contract calls for `InvoiceRouter`, `MeridianDeFiRouter`, `MeridianAgentPolicy`,
 *   `MeridianMlDsaVerifier`, and official Circle USDC/EURC SACs.
 */

import { Buffer } from "buffer";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  authorizeEntry,
  hash,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { LocalStorageAdapter, SmartAccountKit } from "smart-account-kit";
import {
  payX402ViaAgent,
  prepareX402ViaAgent,
  submitRelayer,
  type HealthData,
  type ProofManifestData,
  type X402AgentPayResponse,
} from "./api";

export const EXPLORER_BASE = "https://stellar.expert/explorer/testnet";
export const DUMMY_SIM_SOURCE =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
export const SHARED_DEPLOYER_SEED = "openzeppelin-smart-account-kit";
export const MLDSA_CONTEXT = new TextEncoder().encode("meridian-mldsa-v1");
export const MAX_I128 = (1n << 127n) - 1n;

export interface MeridianContracts {
  network: string;
  networkPassphrase: string;
  sorobanRpcUrl: string;
  horizonUrl: string;
  usdcSac: string;
  usdcIssuer: string;
  eurcSac: string;
  eurcIssuer: string;
  xlmSac: string;
  ozSmartAccountWasmHash: string;
  ozWebauthnVerifier: string;
  ozEd25519Verifier: string;
  mldsaVerifierId: string;
  agentPolicyId: string;
  invoiceRouterId: string;
  oracleGuardId: string;
  defiRouterId: string;
  defiRouterParityId: string;
  xoxnoController: string;
  xoxnoPositionNft: string;
  soroswapRouter: string;
  paritySoroswapRouter: string;
}

/**
 * Live Stellar Testnet defaults matching `server/config.mjs`.
 * Automatically refreshed from live `GET /api/health` & `GET /api/proof` on app boot.
 */
export const STELLAR_TESTNET_DEFAULTS: MeridianContracts = {
  network: "testnet",
  networkPassphrase: "Test SDF Network ; September 2015",
  sorobanRpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  usdcSac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  eurcIssuer: "GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO",
  eurcSac: "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ",
  xlmSac: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  ozSmartAccountWasmHash:
    "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  ozWebauthnVerifier:
    "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
  ozEd25519Verifier:
    "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
  mldsaVerifierId:
    "CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI",
  agentPolicyId:
    "CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5",
  invoiceRouterId:
    "CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH",
  oracleGuardId:
    "CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA",
  defiRouterId:
    "CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3",
  defiRouterParityId:
    "CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W",
  xoxnoController:
    "CCXRWJ6SIU2WPFEGLFGJVITPL57QAYIMIO6OAM2NBGNDQSSCK2FFV3F3",
  xoxnoPositionNft:
    "CDVN5JU675MEDPVRPCYC45AHFC275UH57WEU5OTFE4WFGZBNN7HTLPSY",
  soroswapRouter:
    "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD",
  paritySoroswapRouter:
    "CDE2FCG46ETQEBIKRJBEQJRPST2VODGBNUKPRWMXEDYWG6GGVFZDLASA",
};

export function contractsFromHealth(
  health: HealthData,
  base: MeridianContracts = STELLAR_TESTNET_DEFAULTS
): MeridianContracts {
  return {
    ...base,
    network: health.network || base.network,
    networkPassphrase: health.networkPassphrase || base.networkPassphrase,
    sorobanRpcUrl: health.sorobanRpcUrl || base.sorobanRpcUrl,
    horizonUrl: health.horizonUrl || base.horizonUrl,
    mldsaVerifierId: health.contracts?.mldsaVerifierId || base.mldsaVerifierId,
    agentPolicyId: health.contracts?.agentPolicyId || base.agentPolicyId,
    invoiceRouterId: health.contracts?.invoiceRouterId || base.invoiceRouterId,
    oracleGuardId: health.contracts?.oracleGuardId || base.oracleGuardId,
    defiRouterId: health.contracts?.defiRouterId || base.defiRouterId,
    defiRouterParityId:
      health.contracts?.defiRouterParityId || base.defiRouterParityId,
  };
}

export function contractsFromProof(
  proof: ProofManifestData,
  base: MeridianContracts = STELLAR_TESTNET_DEFAULTS
): MeridianContracts {
  const byKey = new Map(proof.contracts.map((c) => [c.key, c.contractId]));
  return {
    ...base,
    network: proof.network?.name || base.network,
    networkPassphrase: proof.network?.passphrase || base.networkPassphrase,
    sorobanRpcUrl: proof.network?.sorobanRpcUrl || base.sorobanRpcUrl,
    horizonUrl: proof.network?.horizonUrl || base.horizonUrl,
    usdcSac: proof.externalProtocols?.assets?.USDC?.sac || base.usdcSac,
    usdcIssuer: proof.externalProtocols?.assets?.USDC?.issuer || base.usdcIssuer,
    eurcSac: proof.externalProtocols?.assets?.EURC?.sac || base.eurcSac,
    eurcIssuer: proof.externalProtocols?.assets?.EURC?.issuer || base.eurcIssuer,
    xlmSac: proof.externalProtocols?.assets?.XLM?.sac || base.xlmSac,
    ozSmartAccountWasmHash:
      proof.openZeppelin?.smartAccountWasmHash || base.ozSmartAccountWasmHash,
    ozWebauthnVerifier:
      proof.openZeppelin?.webauthnVerifier?.contractId || base.ozWebauthnVerifier,
    ozEd25519Verifier:
      proof.openZeppelin?.ed25519Verifier?.contractId || base.ozEd25519Verifier,
    mldsaVerifierId: byKey.get("mldsaVerifier") || base.mldsaVerifierId,
    agentPolicyId: byKey.get("agentPolicy") || base.agentPolicyId,
    invoiceRouterId: byKey.get("invoiceRouter") || base.invoiceRouterId,
    oracleGuardId: byKey.get("oracleGuard") || base.oracleGuardId,
    defiRouterId: byKey.get("defiRouter") || base.defiRouterId,
    defiRouterParityId:
      proof.parityDeFiRouter?.contractId || base.defiRouterParityId,
    xoxnoController:
      proof.externalProtocols?.defi?.xoxnoController?.contractId ||
      base.xoxnoController,
    xoxnoPositionNft:
      proof.externalProtocols?.defi?.xoxnoPositionNft?.contractId ||
      base.xoxnoPositionNft,
    soroswapRouter:
      proof.externalProtocols?.defi?.soroswapRouter?.contractId ||
      base.soroswapRouter,
    paritySoroswapRouter:
      proof.externalProtocols?.defi?.paritySoroswapRouter?.contractId ||
      base.paritySoroswapRouter,
  };
}

// ============================================================================
// Formatting, Explorer Links & Unit Conversions
// ============================================================================

export function txExplorerUrl(txHash: string): string {
  return `${EXPLORER_BASE}/tx/${txHash}`;
}

export function contractExplorerUrl(contractId: string): string {
  return `${EXPLORER_BASE}/contract/${contractId}`;
}

export function accountExplorerUrl(address: string): string {
  return StrKey.isValidContract(address)
    ? contractExplorerUrl(address)
    : `${EXPLORER_BASE}/account/${address}`;
}

export function toStroops(amount: string | number, decimals = 7): bigint {
  const raw = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid decimal amount "${raw}"`);
  }
  const [whole, frac = ""] = raw.split(".");
  if (frac.length > decimals) {
    throw new Error(`Amount "${raw}" has more than ${decimals} decimal places`);
  }
  const scale = 10n ** BigInt(decimals);
  return BigInt(whole) * scale + BigInt(frac.padEnd(decimals, "0"));
}

export function fromStroops(raw: string | bigint | number, decimals = 7): string {
  const n = BigInt(raw);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "");
  return Uint8Array.from(Buffer.from(clean, "hex"));
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function createRpcServer(contracts: MeridianContracts = STELLAR_TESTNET_DEFAULTS): rpc.Server {
  return new rpc.Server(contracts.sorobanRpcUrl);
}

// ============================================================================
// OpenZeppelin v0.8.0 ScVal & AuthPayload Builders
// ============================================================================

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

function compareScVal(a: xdr.ScVal, b: xdr.ScVal): number {
  const aType = xdr.ScValType[a.type].value;
  const bType = xdr.ScValType[b.type].value;
  if (aType !== bType) return aType < bType ? -1 : 1;
  if (a.type === "scvVec" && b.type === "scvVec") {
    const av = a.vec ?? [];
    const bv = b.vec ?? [];
    const len = Math.min(av.length, bv.length);
    for (let i = 0; i < len; i += 1) {
      const c = compareScVal(av[i], bv[i]);
      if (c !== 0) return c;
    }
    return av.length - bv.length;
  }
  if (a.type === "scvSymbol" && b.type === "scvSymbol") {
    return compareBytes(
      Buffer.from(a.sym.toString()),
      Buffer.from(b.sym.toString())
    );
  }
  if (a.type === "scvString" && b.type === "scvString") {
    return compareBytes(
      Buffer.from(a.str.toString()),
      Buffer.from(b.str.toString())
    );
  }
  if (a.type === "scvBytes" && b.type === "scvBytes") {
    return compareBytes(a.bytes.toBytes(), b.bytes.toBytes());
  }
  if (a.type === "scvAddress" && b.type === "scvAddress") {
    return compareBytes(a.address.toXdr(), b.address.toXdr());
  }
  return compareBytes(a.toXdr(), b.toXdr());
}

export function externalSignerScVal(
  verifierContractId: string,
  keyDataBytes: Uint8Array
): xdr.ScVal {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    Address.fromString(verifierContractId).toScVal(),
    xdr.ScVal.scvBytes(Uint8Array.from(keyDataBytes)),
  ]);
}

export function contextRuleTypeDefaultScVal(): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Default")]);
}

export function contextRuleTypeCallContractScVal(contractId: string): xdr.ScVal {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("CallContract"),
    Address.fromString(contractId).toScVal(),
  ]);
}

export function buildAuthDigestPreimageScVal(
  smartAccountId: string,
  signaturePayload: Uint8Array,
  contextRuleIds: number[]
): xdr.ScVal {
  // Lexicographical ScMap key order required by Soroban host:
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

export function buildAuthPayloadScVal(
  contextRuleIds: number[],
  signerEntries: Array<{ signerScVal: xdr.ScVal; sigBytes: Uint8Array }>
): xdr.ScVal {
  const sorted = signerEntries
    .map(
      ({ signerScVal, sigBytes }) =>
        new xdr.ScMapEntry({
          key: signerScVal,
          val: xdr.ScVal.scvBytes(Uint8Array.from(sigBytes)),
        })
    )
    .sort((a, b) => compareScVal(a.key, b.key));

  // Lexicographical ScMap key order: context_rule_ids, signers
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

export function buildAgentPolicyInstallParamsScVal(params: {
  asset: string;
  maxPerTx: bigint;
  dailyLimit: bigint;
  periodLedgers: number;
  allowedMerchants: string[];
  expiryLedger?: number;
}): xdr.ScVal {
  // Strictly lexicographical ScMap key order:
  // allowed_merchants, asset, daily_limit, expiry_ledger, max_per_tx, period_ledgers
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("allowed_merchants"),
      val: xdr.ScVal.scvVec(
        params.allowedMerchants.map((addr) => Address.fromString(addr).toScVal())
      ),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("asset"),
      val: Address.fromString(params.asset).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("daily_limit"),
      val: nativeToScVal(params.dailyLimit, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("expiry_ledger"),
      val: xdr.ScVal.scvU32(params.expiryLedger ?? 0),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_per_tx"),
      val: nativeToScVal(params.maxPerTx, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("period_ledgers"),
      val: xdr.ScVal.scvU32(params.periodLedgers),
    }),
  ]);
}

function countInvocationContexts(invocation: xdr.SorobanAuthorizedInvocation): number {
  let count = 1;
  for (const sub of invocation.subInvocations ?? []) {
    count += countInvocationContexts(sub);
  }
  return count;
}

export function deriveMuxedContractAddress(
  contractId: string,
  muxedId: bigint | string | number
): string {
  const rawC = StrKey.decodeContract(contractId);
  const idBytes = new Uint8Array(8);
  new DataView(idBytes.buffer).setBigUint64(0, BigInt(muxedId), false);
  const combined = new Uint8Array(rawC.length + 8);
  combined.set(rawC, 0);
  combined.set(idBytes, rawC.length);
  return StrKey.encodeMuxedContract(Buffer.from(combined));
}

export function deriveContractId(
  deployerPublicKey: string,
  salt: Uint8Array,
  networkPassphrase = STELLAR_TESTNET_DEFAULTS.networkPassphrase
): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(networkPassphrase, "utf8")),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployerPublicKey).toScAddress(),
          salt: Buffer.from(salt),
        })
      ),
    })
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

// ============================================================================
// Diagnostic & Contract Error Decoding Helpers
// ============================================================================

export function extractContractErrorCode(errorText: string | null | undefined): number | null {
  if (!errorText) return null;
  const match = String(errorText).match(/Error\(Contract,\s*#(\d+)\)/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function scValSummary(val: xdr.ScVal | null | undefined): string {
  if (!val) return "";
  if (val.type === "scvError") {
    const err = val.error;
    if (err?.type === "sceContract") {
      return `Error(Contract, #${err.contractCode})`;
    }
    return `Error(${err?.type ?? "unknown"})`;
  }
  try {
    const native = scValToNative(val);
    return typeof native === "bigint" ? native.toString() : JSON.stringify(native);
  } catch {
    return val.type ?? String(val);
  }
}

export function extractSimulationDiagnostics(sim: rpc.Api.SimulateTransactionErrorResponse): {
  summary: string;
  contractErrorCode: number | null;
  diagnostics: string[];
} {
  const diagnostics: string[] = [];
  if (sim.error) diagnostics.push(String(sim.error));
  for (const diag of sim.events ?? []) {
    const ev = diag?.event;
    const evType = typeof ev?.type === "string" ? ev.type : ev?.type?.name;
    if (evType === "diagnostic") {
      const bodyV0 = ev.body?.v0;
      const topics = (bodyV0?.topics ?? []).map((t) => scValSummary(t));
      const data = scValSummary(bodyV0?.data);
      diagnostics.push(`diag([${topics.join(", ")}]): ${data}`);
    }
  }
  const summary = diagnostics.join(" | ");
  return {
    summary,
    contractErrorCode: extractContractErrorCode(summary),
    diagnostics,
  };
}

// ============================================================================
// Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Post-Quantum Keypair & Signing
// ============================================================================

export interface MlDsaKeypairHex {
  publicKeyHex: string;
  secretKeyHex: string;
  keyHashHex: string;
  publicKeyBytes: number;
  secretKeyBytes: number;
  signatureBytes: number;
}

/**
 * Generates a real NIST FIPS-204 ML-DSA-65 post-quantum keypair in the browser
 * via `@noble/post-quantum/ml-dsa.js`, plus its 32-byte `sha256(pk)` commitment
 * stored in canonical OpenZeppelin v0.8.0 Smart Accounts (`MeridianMlDsaVerifier`).
 */
export function generateMlDsa65Keypair(): MlDsaKeypairHex {
  const seed = randomBytes(32);
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  if (publicKey.length !== 1952 || secretKey.length !== 4032) {
    throw new Error(
      `Unexpected ML-DSA-65 key lengths: pk=${publicKey.length}, sk=${secretKey.length}`
    );
  }
  const keyHash = hash(Buffer.from(publicKey));
  return {
    publicKeyHex: bytesToHex(publicKey),
    secretKeyHex: bytesToHex(secretKey),
    keyHashHex: bytesToHex(keyHash),
    publicKeyBytes: publicKey.length,
    secretKeyBytes: secretKey.length,
    signatureBytes: 3309,
  };
}

/**
 * Signs a 32-byte OZ v0.8.0 auth digest with ML-DSA-65 using domain context `"meridian-mldsa-v1"`
 * and encodes the exact 5,261-byte wire payload (`publicKey [1952B] || signature [3309B]`)
 * expected by `MeridianMlDsaVerifier`.
 */
export function signMlDsa65Digest(
  authDigest32: Uint8Array,
  keypair: MlDsaKeypairHex
): Uint8Array {
  const pk = hexToBytes(keypair.publicKeyHex);
  const sk = hexToBytes(keypair.secretKeyHex);
  const rawSig = ml_dsa65.sign(authDigest32, sk, { context: MLDSA_CONTEXT });
  if (rawSig.length !== 3309) {
    throw new Error(`Expected 3309-byte ML-DSA-65 signature, got ${rawSig.length}`);
  }
  const verifiedLocally = ml_dsa65.verify(rawSig, authDigest32, pk, {
    context: MLDSA_CONTEXT,
  });
  if (!verifiedLocally) {
    throw new Error("Local FIPS-204 ML-DSA-65 signature verification failed");
  }
  const wire = new Uint8Array(pk.length + rawSig.length);
  wire.set(pk, 0);
  wire.set(rawSig, pk.length);
  return wire;
}

// ============================================================================
// Smart Account Creation: (A) Gasless Ed25519 Testnet Account & (B) Passkey Kit
// ============================================================================

export interface DeploySmartAccountResult {
  contractId: string;
  ownerSecret: string;
  ownerPublicKey: string;
  txHash: string;
  explorerUrl: string;
  ledger?: number;
  sponsorMode: string;
}

/**
 * Deploys a REAL 0-XLM canonical OpenZeppelin v0.8.0 Smart Account on Stellar Testnet
 * gaslessly through Meridian's `/api/relayer`, owned by a fresh Ed25519 keypair.
 */
export async function deploySmartAccountGasless(
  contracts: MeridianContracts = STELLAR_TESTNET_DEFAULTS
): Promise<DeploySmartAccountResult> {
  const rpcServer = createRpcServer(contracts);
  const ownerKp = Keypair.random();
  const ownerSignerScVal = externalSignerScVal(
    contracts.ozEd25519Verifier,
    ownerKp.rawPublicKey()
  );

  const sharedDeployerKp = Keypair.fromRawEd25519Seed(
    hash(Buffer.from(SHARED_DEPLOYER_SEED, "utf8"))
  );
  const salt = randomBytes(32);
  const expectedContractId = deriveContractId(
    sharedDeployerKp.publicKey(),
    salt,
    contracts.networkPassphrase
  );

  const hostFunc = xdr.HostFunction.hostFunctionTypeCreateContractV2(
    new xdr.CreateContractArgsV2({
      executable: xdr.ContractExecutable.contractExecutableWasm(
        Buffer.from(contracts.ozSmartAccountWasmHash, "hex")
      ),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(sharedDeployerKp.publicKey()).toScAddress(),
          salt: Buffer.from(salt),
        })
      ),
      constructorArgs: [
        xdr.ScVal.scvVec([ownerSignerScVal]),
        xdr.ScVal.scvMap([]),
      ],
    })
  );

  const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
  const simTx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: contracts.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(60)
    .build();

  const recorded = await rpcServer.simulateTransaction(simTx);
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    throw new Error(
      `Smart Account deployment simulation failed: ${recorded.error || "unknown error"}`
    );
  }

  const rawAuth = recorded.result?.auth ?? [];
  if (rawAuth.length !== 1) {
    throw new Error(`Expected 1 deployer auth entry, got ${rawAuth.length}`);
  }

  const { sequence: latestLedger } = await rpcServer.getLatestLedger();
  const signedAuth = await authorizeEntry(
    rawAuth[0],
    sharedDeployerKp,
    latestLedger + 100,
    contracts.networkPassphrase
  );

  const relayRes = await submitRelayer({
    func: hostFunc.toXdr("base64"),
    auth: [signedAuth.toXdr("base64")],
  });

  const contractId = relayRes.smartAccountId || expectedContractId;
  return {
    contractId,
    ownerSecret: ownerKp.secret(),
    ownerPublicKey: ownerKp.publicKey(),
    txHash: relayRes.hash,
    explorerUrl: relayRes.explorerUrl || txExplorerUrl(relayRes.hash),
    ledger: relayRes.ledger,
    sponsorMode: relayRes.sponsorMode,
  };
}

let cachedKit: SmartAccountKit | null = null;
let cachedKitKey = "";

export function getSmartAccountKit(
  contracts: MeridianContracts = STELLAR_TESTNET_DEFAULTS
): SmartAccountKit {
  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const relayerUrl = new URL("/api/relayer", origin).toString();
  const cacheKey = `${contracts.sorobanRpcUrl}|${contracts.ozSmartAccountWasmHash}|${relayerUrl}`;

  if (cachedKit && cachedKitKey === cacheKey) {
    return cachedKit;
  }

  cachedKit = new SmartAccountKit({
    rpcUrl: contracts.sorobanRpcUrl,
    networkPassphrase: contracts.networkPassphrase,
    accountWasmHash: contracts.ozSmartAccountWasmHash,
    webauthnVerifierAddress: contracts.ozWebauthnVerifier,
    ed25519VerifierAddress: contracts.ozEd25519Verifier,
    relayerUrl,
    storage: new LocalStorageAdapter(),
    indexerUrl: false,
    rpName: "Meridian",
  });
  cachedKitKey = cacheKey;
  return cachedKit;
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.credentials?.create)
  );
}

export const PASSKEY_CANCELLED_MESSAGE = "Passkey cancelled — nothing was sent.";

export function isWebAuthnCancelError(err: unknown): boolean {
  if (!err) return false;
  const errObj = err as {
    name?: unknown;
    message?: unknown;
    cause?: { name?: unknown; message?: unknown };
  };
  const name = typeof errObj.name === "string" ? errObj.name : "";
  const causeName =
    errObj.cause && typeof errObj.cause.name === "string"
      ? errObj.cause.name
      : "";
  if (
    name === "NotAllowedError" ||
    name === "AbortError" ||
    causeName === "NotAllowedError" ||
    causeName === "AbortError"
  ) {
    return true;
  }
  const msg =
    typeof errObj.message === "string"
      ? errObj.message
      : err instanceof Error
        ? err.message
        : String(err);
  const causeMsg =
    errObj.cause && typeof errObj.cause.message === "string"
      ? errObj.cause.message
      : "";
  const combined = `${msg} ${causeMsg}`;
  return /abort signal|aborted|notallowed|not allowed|cancelled|canceled|timed out/i.test(
    combined
  );
}

export function formatPasskeyError(err: unknown, fallback = "Passkey request failed."): string {
  if (isWebAuthnCancelError(err)) {
    return PASSKEY_CANCELLED_MESSAGE;
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/schema-2 birth claim|indexer|no immutable birth claim/i.test(msg)) {
    return "This passkey wasn't created in this browser's local storage (no external indexer is configured). Switch to a saved passkey in the Account menu, or create a new passkey account first.";
  }
  return msg || fallback;
}

export interface DeployPasskeyResult {
  contractId: string;
  credentialId: string;
  txHash: string;
  explorerUrl: string;
  ledger?: number;
}

/**
 * Creates & gaslessly deploys a REAL WebAuthn Passkey OpenZeppelin v0.8.0 Smart Account
 * using `smart-account-kit@0.11.1` routed through Meridian's `/api/relayer`.
 */
export async function deployPasskeySmartAccount(
  userName = "meridian-user",
  contracts: MeridianContracts = STELLAR_TESTNET_DEFAULTS
): Promise<DeployPasskeyResult> {
  if (!isWebAuthnSupported()) {
    throw new Error(
      "WebAuthn Passkeys are unavailable in this browser context. Use a Gasless Testnet Session Smart Account instead."
    );
  }
  const kit = getSmartAccountKit(contracts);
  let res;
  try {
    res = await kit.createWallet("Meridian", userName, {
      autoSubmit: true,
      forceMethod: "relayer",
    });
  } catch (err) {
    if (isWebAuthnCancelError(err)) {
      throw new Error(PASSKEY_CANCELLED_MESSAGE);
    }
    throw new Error(formatPasskeyError(err, "Passkey creation failed."));
  }

  if (!res.submitResult?.success) {
    const errMsg =
      res.submitResult && "error" in res.submitResult
        ? res.submitResult.error.message
        : "Passkey wallet deployment was not confirmed by relayer";
    throw new Error(errMsg);
  }

  return {
    contractId: res.contractId,
    credentialId: res.credentialId,
    txHash: res.submitResult.hash,
    explorerUrl: txExplorerUrl(res.submitResult.hash),
    ledger: res.submitResult.ledger,
  };
}

export async function disconnectPasskeyKit(
  contracts: MeridianContracts = STELLAR_TESTNET_DEFAULTS
): Promise<void> {
  try {
    const kit = getSmartAccountKit(contracts);
    await kit.disconnect();
  } catch {
    // Non-fatal if no passkey session existed
  }
}

export async function connectPasskeySmartAccount(
  contracts: MeridianContracts = STELLAR_TESTNET_DEFAULTS
): Promise<{ contractId: string; credentialId: string } | null> {
  if (!isWebAuthnSupported()) {
    throw new Error("WebAuthn Passkeys are unavailable in this browser context.");
  }
  const kit = getSmartAccountKit(contracts);
  try {
    // Always pass `fresh: true` alongside `prompt: true` so the browser/OS WebAuthn
    // biometric or PIN verification dialog is explicitly triggered instead of silently
    // reusing a stale LocalStorageAdapter session without user verification.
    const connected = await kit.connectWallet({ prompt: true, fresh: true });
    if (!connected) return null;
    return {
      contractId: connected.contractId,
      credentialId: connected.credentialId,
    };
  } catch (err) {
    if (isWebAuthnCancelError(err)) {
      throw new Error(PASSKEY_CANCELLED_MESSAGE);
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (/schema-2 birth claim|indexer|no immutable birth claim/i.test(msg)) {
      throw new Error(
        "This passkey's deployment metadata was not found in this browser's local storage (no external SmartAccountKit indexer is configured). Switch to a saved passkey in the Account menu, or click 'Use an existing passkey' with a passkey created on this site."
      );
    }
    throw new Error(formatPasskeyError(err, "Passkey verification failed."));
  }
}

// ============================================================================
// Unified Smart Account Invocation Pipeline (Ed25519 / ML-DSA-65 / Passkey)
// ============================================================================

export interface InvokeFromSmartAccountParams {
  smartAccountId: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  ruleId?: number;
  signerType?: "ed25519" | "mldsa" | "passkey";
  ownerSecret?: string;
  mldsaKeypair?: MlDsaKeypairHex;
  passkeyCredentialId?: string;
  contracts?: MeridianContracts;
  /** When true, runs live enforcing simulation on Testnet RPC without submitting a tx. */
  simulateOnly?: boolean;
  /** Optional extra CPU instructions leeway for enforcing simulation (e.g. DeFi). */
  cpuLeeway?: number;
}

export interface SmartAccountInvokeResult {
  ok: boolean;
  hash: string;
  explorerUrl: string;
  ledger?: number;
  returnValue: unknown;
  sponsorMode: string;
  simulatedOnly?: boolean;
  simulationError?: string;
  contractErrorCode?: number | null;
  diagnostics?: string[];
}

async function fetchTransactionReturnValue(
  rpcServer: rpc.Server,
  txHash: string
): Promise<{ returnValue: unknown; ledger?: number }> {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const res = await rpcServer.getTransaction(txHash);
      if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          returnValue: res.returnValue ? scValToNative(res.returnValue) : null,
          ledger: res.ledger,
        };
      }
    } catch {
      // Retry briefly if RPC replica lags 1 ledger
    }
    if (attempt < 5) {
      await new Promise((r) => setTimeout(r, 900));
    }
  }
  return { returnValue: null };
}

/**
 * Builds a Soroban contract invocation authorized by an OpenZeppelin v0.8.0 Smart Account,
 * signs its `AuthPayload` in the browser (using Ed25519, ML-DSA-65, or WebAuthn Passkey),
 * and submits it gaslessly via `/api/relayer` (or runs live enforcing simulation if `simulateOnly: true`).
 */
export async function invokeFromSmartAccount(
  params: InvokeFromSmartAccountParams
): Promise<SmartAccountInvokeResult> {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  const signerType = params.signerType ?? "ed25519";
  const ruleId = params.ruleId ?? 0;
  const rpcServer = createRpcServer(contracts);

  const hostFunc = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(params.contractId).toScAddress(),
      functionName: params.method,
      args: params.args,
    })
  );

  // Step 1: Recording simulation using inert dummy source (0 XLM on Smart Account)
  const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
  const recTx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: contracts.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(60)
    .build();

  const recorded = await rpcServer.simulateTransaction(recTx);
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    const diag = extractSimulationDiagnostics(recorded);
    if (params.simulateOnly) {
      return {
        ok: false,
        hash: "",
        explorerUrl: "",
        returnValue: null,
        sponsorMode: "simulation",
        simulatedOnly: true,
        simulationError: diag.summary,
        contractErrorCode: diag.contractErrorCode,
        diagnostics: diag.diagnostics,
      };
    }
    throw new Error(
      `Simulation ${params.method} failed: ${diag.summary || recorded.error || "unknown error"}`
    );
  }

  const rawAuthEntries = recorded.result?.auth ?? [];
  const { sequence: latestLedger } = await rpcServer.getLatestLedger();
  const validUntil = latestLedger + 100;

  let signedCount = 0;

  // Step 2: Sign Smart Account auth entry(ies) with OZ v0.8.0 AuthPayload
  const signedAuth = await Promise.all(
    rawAuthEntries.map(async (entry) => {
      const info = inspectAuthEntry(entry);
      if (info.address !== params.smartAccountId) {
        return entry;
      }
      signedCount += 1;
      const numContexts = countInvocationContexts(entry.rootInvocation);
      const contextRuleIds = Array<number>(numContexts).fill(ruleId);

      if (signerType === "passkey") {
        const kit = getSmartAccountKit(contracts);
        try {
          if (!kit.isConnected || kit.contractId !== params.smartAccountId) {
            await kit.connectWallet({
              contractId: params.smartAccountId,
              credentialId: params.passkeyCredentialId,
            });
          }
          const signedBase64 = await kit.signAuthEntry(entry.toXdr("base64"), {
            credentialId: params.passkeyCredentialId,
            expiration: validUntil,
            contextRuleIds,
          });
          return xdr.SorobanAuthorizationEntry.fromXdr(signedBase64, "base64");
        } catch (err) {
          if (isWebAuthnCancelError(err)) {
            throw new Error(PASSKEY_CANCELLED_MESSAGE);
          }
          throw new Error(formatPasskeyError(err, "Passkey signing failed."));
        }
      }

      if (signerType === "mldsa") {
        if (!params.mldsaKeypair) {
          throw new Error("mldsaKeypair is required when signerType is 'mldsa'");
        }
        const keyHashBytes = hexToBytes(params.mldsaKeypair.keyHashHex);
        const mldsaSignerScVal = externalSignerScVal(
          contracts.mldsaVerifierId,
          keyHashBytes
        );
        return authorizeEntry(
          entry,
          async (_preimage, signaturePayload) => {
            const preimageScVal = buildAuthDigestPreimageScVal(
              params.smartAccountId,
              signaturePayload,
              contextRuleIds
            );
            const authDigest = hash(preimageScVal.toXdr());
            const sigWire = signMlDsa65Digest(authDigest, params.mldsaKeypair!);
            const signatureScVal = buildAuthPayloadScVal(contextRuleIds, [
              { signerScVal: mldsaSignerScVal, sigBytes: sigWire },
            ]);
            return { signatureScVal };
          },
          validUntil,
          contracts.networkPassphrase
        );
      }

      // Default: Ed25519 external signer
      if (!params.ownerSecret || !StrKey.isValidEd25519SecretSeed(params.ownerSecret)) {
        throw new Error("Valid Ed25519 ownerSecret is required to sign for this Smart Account");
      }
      const kp = Keypair.fromSecret(params.ownerSecret);
      const signerScVal = externalSignerScVal(
        contracts.ozEd25519Verifier,
        kp.rawPublicKey()
      );
      return authorizeEntry(
        entry,
        async (_preimage, signaturePayload) => {
          const preimageScVal = buildAuthDigestPreimageScVal(
            params.smartAccountId,
            signaturePayload,
            contextRuleIds
          );
          const authDigest = hash(preimageScVal.toXdr());
          const signatureScVal = buildAuthPayloadScVal(contextRuleIds, [
            { signerScVal, sigBytes: kp.sign(authDigest) },
          ]);
          return { signatureScVal };
        },
        validUntil,
        contracts.networkPassphrase
      );
    })
  );

  if (signedCount === 0) {
    throw new Error(
      `Expected at least 1 Soroban auth entry for Smart Account ${params.smartAccountId}, got 0`
    );
  }

  // Optional simulate-only path (e.g. live Testnet fail-closed proofs like #7021)
  if (params.simulateOnly) {
    const signedTx = new TransactionBuilder(dummyAccount, {
      fee: BASE_FEE,
      networkPassphrase: contracts.networkPassphrase,
    })
      .addOperation(
        Operation.invokeHostFunction({ func: hostFunc, auth: signedAuth })
      )
      .setTimeout(60)
      .build();

    const enforced = await rpcServer.simulateTransaction(
      signedTx,
      params.cpuLeeway ? { cpuInstructions: params.cpuLeeway } : undefined,
      "enforce"
    );
    if (!rpc.Api.isSimulationSuccess(enforced)) {
      const diag = extractSimulationDiagnostics(enforced);
      return {
        ok: false,
        hash: "",
        explorerUrl: "",
        returnValue: null,
        sponsorMode: "simulation",
        simulatedOnly: true,
        simulationError: diag.summary,
        contractErrorCode: diag.contractErrorCode,
        diagnostics: diag.diagnostics,
      };
    }

    return {
      ok: true,
      hash: "",
      explorerUrl: "",
      returnValue: enforced.result?.retval
        ? scValToNative(enforced.result.retval)
        : null,
      sponsorMode: "simulation",
      simulatedOnly: true,
    };
  }

  // Step 3: Submit gaslessly through Meridian's Relayer Proxy (`POST /api/relayer`)
  const relayRes = await submitRelayer({
    func: hostFunc.toXdr("base64"),
    auth: signedAuth.map((e) => e.toXdr("base64")),
  });

  // Step 4: Read confirmed returnValue from live RPC
  const txDetails = await fetchTransactionReturnValue(rpcServer, relayRes.hash);

  return {
    ok: true,
    hash: relayRes.hash,
    explorerUrl: relayRes.explorerUrl || txExplorerUrl(relayRes.hash),
    ledger: relayRes.ledger ?? txDetails.ledger,
    returnValue: txDetails.returnValue,
    sponsorMode: relayRes.sponsorMode,
  };
}

/**
 * Runs a live, read-only Soroban RPC recording simulation for a contract call
 * without requiring a signing account (used for fail-closed guard demos such as `#7021`).
 */
export async function simulateContractCall(params: {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  contracts?: MeridianContracts;
}): Promise<SmartAccountInvokeResult> {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  const rpcServer = createRpcServer(contracts);
  const hostFunc = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(params.contractId).toScAddress(),
      functionName: params.method,
      args: params.args,
    })
  );
  const dummyAccount = new Account(DUMMY_SIM_SOURCE, "0");
  const simTx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase: contracts.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(60)
    .build();

  const recorded = await rpcServer.simulateTransaction(simTx);
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    const diag = extractSimulationDiagnostics(recorded);
    return {
      ok: false,
      hash: "",
      explorerUrl: "",
      returnValue: null,
      sponsorMode: "simulation",
      simulatedOnly: true,
      simulationError: diag.summary,
      contractErrorCode: diag.contractErrorCode,
      diagnostics: diag.diagnostics,
    };
  }

  return {
    ok: true,
    hash: "",
    explorerUrl: "",
    returnValue: recorded.result?.retval
      ? scValToNative(recorded.result.retval)
      : null,
    sponsorMode: "simulation",
    simulatedOnly: true,
  };
}

// ============================================================================
// High-Level Contract Call Builders (Used by All Meridian Pages)
// ============================================================================

export interface ContractCallSpec {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
}

/**
 * Builds `smartAccount.add_context_rule(...)` for either:
 * - ML-DSA-65 Post-Quantum Recovery rule (`mode: "mldsa"`), OR
 * - Expiring Ed25519 Agent Session + `MeridianAgentPolicy` (`mode: "agent"`).
 */
export function buildAddContextRuleTx(
  params:
    | {
        mode: "mldsa";
        smartAccountId: string;
        mldsaKeyHashHex: string;
        ruleName?: string;
        contracts?: MeridianContracts;
      }
    | {
        mode: "agent";
        smartAccountId: string;
        agentPublicKey: string;
        allowedMerchants: string[];
        maxPerTxStroops: bigint;
        dailyLimitStroops: bigint;
        validUntilLedger: number;
        periodLedgers?: number;
        expiryLedger?: number;
        ruleName?: string;
        assetSac?: string;
        contracts?: MeridianContracts;
      }
): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;

  if (params.mode === "mldsa") {
    const signerScVal = externalSignerScVal(
      contracts.mldsaVerifierId,
      hexToBytes(params.mldsaKeyHashHex)
    );
    return {
      contractId: params.smartAccountId,
      method: "add_context_rule",
      args: [
        contextRuleTypeDefaultScVal(),
        xdr.ScVal.scvString(params.ruleName ?? "pq-recovery"),
        xdr.ScVal.scvVoid(), // valid_until = None
        xdr.ScVal.scvVec([signerScVal]),
        xdr.ScVal.scvMap([]),
      ],
    };
  }

  const asset = params.assetSac ?? contracts.usdcSac;
  const agentRawPub = Keypair.fromPublicKey(params.agentPublicKey).rawPublicKey();
  const agentSignerScVal = externalSignerScVal(
    contracts.ozEd25519Verifier,
    agentRawPub
  );
  const installParams = buildAgentPolicyInstallParamsScVal({
    asset,
    maxPerTx: params.maxPerTxStroops,
    dailyLimit: params.dailyLimitStroops,
    periodLedgers: params.periodLedgers ?? 17280,
    allowedMerchants: params.allowedMerchants,
    expiryLedger: params.expiryLedger ?? 0,
  });

  return {
    contractId: params.smartAccountId,
    method: "add_context_rule",
    args: [
      contextRuleTypeCallContractScVal(asset),
      xdr.ScVal.scvString(params.ruleName ?? "x402-agent-session"),
      xdr.ScVal.scvU32(params.validUntilLedger),
      xdr.ScVal.scvVec([agentSignerScVal]),
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: Address.fromString(contracts.agentPolicyId).toScVal(),
          val: installParams,
        }),
      ]),
    ],
  };
}

/**
 * Builds `smartAccount.remove_context_rule(context_rule_id: u32)` on an
 * OpenZeppelin v0.8.0 Smart Account.
 *
 * Warning: Never remove the last active `Default` rule (e.g. Rule #0) or the
 * Smart Account will be permanently locked.
 */
export function buildRemoveContextRuleCall(params: {
  smartAccountId: string;
  contextRuleId: number;
}): ContractCallSpec {
  if (!Number.isInteger(params.contextRuleId) || params.contextRuleId < 0) {
    throw new Error(
      `Invalid contextRuleId "${params.contextRuleId}": must be a non-negative integer`
    );
  }
  return {
    contractId: params.smartAccountId,
    method: "remove_context_rule",
    args: [xdr.ScVal.scvU32(params.contextRuleId)],
  };
}

/**
 * Generates a fresh Ed25519 session keypair for an autonomous x402 agent.
 */
export function generateAgentSessionKeypair(): {
  secret: string;
  publicKey: string;
} {
  const kp = Keypair.random();
  return {
    secret: kp.secret(),
    publicKey: kp.publicKey(),
  };
}

/**
 * Builds `MeridianAgentPolicy.update_policy(context_rule_id, smart_account, max_per_tx, daily_limit, allowed_merchants, expiry_ledger)`.
 *
 * Note: `period_ledgers` is immutable on-chain after install; `periodLedgers` is
 * accepted as an optional parameter for caller convenience and ignored on-chain.
 * `validUntilLedger` (or `expiryLedger`) sets the policy-level `expiry_ledger: u32`
 * (`0` disables policy-level expiry; effective expiry is `min(expiry_ledger, rule.valid_until)`).
 */
export function buildUpdateAgentPolicyCall(params: {
  smartAccountId: string;
  ruleId: number;
  allowedMerchants: string[];
  maxPerTxStroops: bigint;
  dailyLimitStroops: bigint;
  validUntilLedger?: number;
  expiryLedger?: number;
  periodLedgers?: number;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  const expiryLedger = params.expiryLedger ?? params.validUntilLedger ?? 0;
  if (!Number.isInteger(params.ruleId) || params.ruleId < 0) {
    throw new Error(`Invalid ruleId "${params.ruleId}": must be a non-negative integer`);
  }
  if (!Number.isInteger(expiryLedger) || expiryLedger < 0) {
    throw new Error(`Invalid expiryLedger "${expiryLedger}": must be a non-negative integer`);
  }
  return {
    contractId: contracts.agentPolicyId,
    method: "update_policy",
    args: [
      xdr.ScVal.scvU32(params.ruleId),
      Address.fromString(params.smartAccountId).toScVal(),
      nativeToScVal(params.maxPerTxStroops, { type: "i128" }),
      nativeToScVal(params.dailyLimitStroops, { type: "i128" }),
      xdr.ScVal.scvVec(
        params.allowedMerchants.map((addr) => Address.fromString(addr).toScVal())
      ),
      xdr.ScVal.scvU32(expiryLedger),
    ],
  };
}

export function buildRevokeAgentPolicyCall(params: {
  smartAccountId: string;
  ruleId: number;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: contracts.agentPolicyId,
    method: "revoke",
    args: [
      xdr.ScVal.scvU32(params.ruleId),
      Address.fromString(params.smartAccountId).toScVal(),
    ],
  };
}

export function buildUnrevokeAgentPolicyCall(params: {
  smartAccountId: string;
  ruleId: number;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: contracts.agentPolicyId,
    method: "unrevoke",
    args: [
      xdr.ScVal.scvU32(params.ruleId),
      Address.fromString(params.smartAccountId).toScVal(),
    ],
  };
}

export function buildInvoiceCreateCall(params: {
  owner: string;
  label: string;
  expectedAmountStroops: bigint;
  memoNote?: string;
  expiresAt?: bigint | number;
  assetSac?: string;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: contracts.invoiceRouterId,
    method: "create_invoice",
    args: [
      Address.fromString(params.owner).toScVal(),
      xdr.ScVal.scvString(params.label),
      Address.fromString(params.assetSac ?? contracts.usdcSac).toScVal(),
      nativeToScVal(params.expectedAmountStroops, { type: "i128" }),
      xdr.ScVal.scvString(params.memoNote ?? ""),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(String(params.expiresAt ?? 0))),
    ],
  };
}

export function buildInvoiceReconcileCall(params: {
  owner: string;
  invoiceId: string | bigint | number;
  payer: string;
  paidAmountStroops: bigint | string;
  txHashHex: string;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: contracts.invoiceRouterId,
    method: "record_muxed_settlement",
    args: [
      Address.fromString(params.owner).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(String(params.invoiceId))),
      Address.fromString(params.payer).toScVal(),
      nativeToScVal(BigInt(params.paidAmountStroops), { type: "i128" }),
      xdr.ScVal.scvBytes(hexToBytes(params.txHashHex)),
    ],
  };
}

export function buildInvoiceCancelCall(params: {
  owner: string;
  invoiceId: string | bigint | number;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: contracts.invoiceRouterId,
    method: "cancel_invoice",
    args: [
      Address.fromString(params.owner).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(String(params.invoiceId))),
    ],
  };
}

export function buildSetBufferCall(params: {
  smartAccountId: string;
  bufferStroops: bigint;
  assetSac?: string;
  useParityRouter?: boolean;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: params.useParityRouter
      ? contracts.defiRouterParityId
      : contracts.defiRouterId,
    method: "set_buffer",
    args: [
      Address.fromString(params.smartAccountId).toScVal(),
      Address.fromString(params.assetSac ?? contracts.usdcSac).toScVal(),
      nativeToScVal(params.bufferStroops, { type: "i128" }),
    ],
  };
}

export function buildSupplyExcessCall(params: {
  smartAccountId: string;
  assetSac?: string;
  hubId?: number;
  spokeId?: number;
  useParityRouter?: boolean;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: params.useParityRouter
      ? contracts.defiRouterParityId
      : contracts.defiRouterId,
    method: "supply_excess",
    args: [
      Address.fromString(params.smartAccountId).toScVal(),
      Address.fromString(params.assetSac ?? contracts.usdcSac).toScVal(),
      xdr.ScVal.scvU32(params.hubId ?? 1),
      xdr.ScVal.scvU32(params.spokeId ?? 1),
    ],
  };
}

export function buildWithdrawYieldCall(params: {
  smartAccountId: string;
  amountStroops: bigint;
  assetSac?: string;
  hubId?: number;
  useParityRouter?: boolean;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: params.useParityRouter
      ? contracts.defiRouterParityId
      : contracts.defiRouterId,
    method: "withdraw_yield",
    args: [
      Address.fromString(params.smartAccountId).toScVal(),
      Address.fromString(params.assetSac ?? contracts.usdcSac).toScVal(),
      xdr.ScVal.scvU32(params.hubId ?? 1),
      nativeToScVal(params.amountStroops, { type: "i128" }),
    ],
  };
}

export function buildRenewPositionCall(params: {
  smartAccountId: string;
  assetSac?: string;
  useParityRouter?: boolean;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: params.useParityRouter
      ? contracts.defiRouterParityId
      : contracts.defiRouterId,
    method: "renew_position",
    args: [
      Address.fromString(params.smartAccountId).toScVal(),
      Address.fromString(params.assetSac ?? contracts.usdcSac).toScVal(),
    ],
  };
}

export function buildSwapAndPayCall(params: {
  smartAccountId: string;
  recipient: string;
  amountInStroops: bigint;
  maxSlippageBps: number;
  tokenInSac?: string;
  tokenOutSac?: string;
  useParityRouter?: boolean;
  deadlineUnixSecs?: number;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  const tokenIn = params.tokenInSac ?? contracts.usdcSac;
  const tokenOut = params.tokenOutSac ?? contracts.eurcSac;
  const deadline =
    params.deadlineUnixSecs ?? Math.floor(Date.now() / 1000) + 600;

  return {
    contractId: params.useParityRouter
      ? contracts.defiRouterParityId
      : contracts.defiRouterId,
    method: "swap_and_pay",
    args: [
      Address.fromString(params.smartAccountId).toScVal(),
      Address.fromString(params.recipient).toScVal(),
      Address.fromString(tokenIn).toScVal(),
      Address.fromString(tokenOut).toScVal(),
      nativeToScVal(params.amountInStroops, { type: "i128" }),
      xdr.ScVal.scvU32(params.maxSlippageBps),
      xdr.ScVal.scvVec([
        Address.fromString(tokenIn).toScVal(),
        Address.fromString(tokenOut).toScVal(),
      ]),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(String(deadline))),
    ],
  };
}

export function buildUsdcTransferCall(params: {
  from: string;
  to: string;
  amountStroops: bigint;
  assetSac?: string;
  contracts?: MeridianContracts;
}): ContractCallSpec {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  return {
    contractId: params.assetSac ?? contracts.usdcSac,
    method: "transfer",
    args: [
      Address.fromString(params.from).toScVal(),
      Address.fromString(params.to).toScVal(),
      nativeToScVal(params.amountStroops, { type: "i128" }),
    ],
  };
}

// ============================================================================
// Zero-Secret Browser-Side x402 Agent AuthEntry Signing (BUG 9)
// ============================================================================

export interface SignX402AuthEntryInBrowserParams {
  smartAccountId: string;
  contextRuleId: number;
  agentSecret: string;
  preparedTxXdr: string;
  authEntryXdr: string;
  signatureExpirationLedger: number;
  networkPassphrase?: string;
  ed25519VerifierId?: string;
  maxTimeoutSeconds?: number;
  contracts?: MeridianContracts;
}

export interface SignX402AuthEntryInBrowserResult {
  signedAuthEntryXdr: string;
  signedTxXdr: string;
  agentPublicKey: string;
}

/**
 * Signs a prepared Soroban `SorobanAuthorizationEntry` locally in the browser using
 * the ephemeral Ed25519 agent session key (`S...`) with OpenZeppelin v0.8.0
 * `AuthDigestPreimage` + `AuthPayload`, and rebuilds the signed transaction XDR.
 *
 * The agent secret NEVER leaves the browser.
 */
export async function signX402AuthEntryInBrowser(
  params: SignX402AuthEntryInBrowserParams
): Promise<SignX402AuthEntryInBrowserResult> {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  const networkPassphrase =
    params.networkPassphrase || contracts.networkPassphrase;
  const verifierId = params.ed25519VerifierId || contracts.ozEd25519Verifier;

  if (!StrKey.isValidContract(params.smartAccountId)) {
    throw new Error(
      `Invalid smartAccountId "${params.smartAccountId}": must be a C... contract address`
    );
  }
  if (!StrKey.isValidEd25519SecretSeed(params.agentSecret)) {
    throw new Error(
      "Valid Ed25519 agent session secret is required for browser-side x402 signing."
    );
  }

  const agentKp = Keypair.fromSecret(params.agentSecret);
  const agentSignerScVal = externalSignerScVal(
    verifierId,
    agentKp.rawPublicKey()
  );

  const rawEntry = xdr.SorobanAuthorizationEntry.fromXdr(
    params.authEntryXdr,
    "base64"
  );
  const entryInfo = inspectAuthEntry(rawEntry);
  if (entryInfo.address !== params.smartAccountId) {
    throw new Error(
      `Prepared x402 auth entry targets ${entryInfo.address}, expected Smart Account ${params.smartAccountId}`
    );
  }

  const numContexts = countInvocationContexts(rawEntry.rootInvocation);
  const contextRuleIds = Array<number>(numContexts).fill(params.contextRuleId);

  const signedEntry = await authorizeEntry(
    rawEntry,
    async (_preimage, signaturePayload) => {
      const preimageScVal = buildAuthDigestPreimageScVal(
        params.smartAccountId,
        signaturePayload,
        contextRuleIds
      );
      const authDigest = hash(preimageScVal.toXdr());
      const signatureScVal = buildAuthPayloadScVal(contextRuleIds, [
        { signerScVal: agentSignerScVal, sigBytes: agentKp.sign(authDigest) },
      ]);
      return { signatureScVal };
    },
    params.signatureExpirationLedger,
    networkPassphrase
  );

  const parsedTx = TransactionBuilder.fromXDR(
    params.preparedTxXdr,
    networkPassphrase
  );
  if (!(parsedTx instanceof Transaction) || parsedTx.operations.length === 0) {
    throw new Error(
      "Prepared x402 transaction XDR must be a non-empty Stellar Transaction."
    );
  }

  const firstOp = parsedTx.operations[0];
  if (
    firstOp.type !== "invokeHostFunction" ||
    !("func" in firstOp) ||
    !firstOp.func
  ) {
    throw new Error(
      "Prepared x402 transaction XDR must contain an invokeHostFunction operation."
    );
  }

  const seqBig = BigInt(parsedTx.sequence);
  const seqBefore = seqBig > 0n ? (seqBig - 1n).toString() : "0";
  const builder = new TransactionBuilder(
    new Account(parsedTx.source, seqBefore),
    {
      fee: parsedTx.fee || BASE_FEE,
      networkPassphrase,
      ...(parsedTx.timeBounds ? { timebounds: parsedTx.timeBounds } : {}),
    }
  ).addOperation(
    Operation.invokeHostFunction({
      func: firstOp.func,
      auth: [signedEntry],
    })
  );

  if (!parsedTx.timeBounds) {
    builder.setTimeout(params.maxTimeoutSeconds ?? 60);
  }

  const signedTx = builder.build();

  return {
    signedAuthEntryXdr: signedEntry.toXdr("base64"),
    signedTxXdr: signedTx.toXdr(),
    agentPublicKey: agentKp.publicKey(),
  };
}

export interface ExecuteBrowserSignedX402PayParams {
  endpoint: "fx-brief" | "yield-brief" | string;
  smartAccountId: string;
  contextRuleId: number;
  agentSecret: string;
  contracts?: MeridianContracts;
  maxAmountUsdc?: string | number;
  bypassClientSimCheck?: boolean;
}

/**
 * End-to-end ZERO-SECRET browser x402 payment helper:
 * 1. Calls `POST /api/x402/agent/prepare` with public metadata only (never `agentSecret`).
 * 2. Signs the prepared Soroban `AuthEntry` locally in the browser with `agentSecret`.
 * 3. Submits ONLY `{ endpoint, smartAccountId, contextRuleId, signedTxXdr, paymentRequiredHeader }`
 *    to `POST /api/x402/agent/pay` for enforcing simulation & live x402 facilitator settlement.
 */
export async function executeBrowserSignedX402Pay(
  params: ExecuteBrowserSignedX402PayParams
): Promise<X402AgentPayResponse> {
  const contracts = params.contracts ?? STELLAR_TESTNET_DEFAULTS;
  if (!StrKey.isValidEd25519SecretSeed(params.agentSecret)) {
    throw new Error(
      "Valid Ed25519 agent session secret is required for browser-side x402 signing."
    );
  }
  const agentPublicKey = Keypair.fromSecret(params.agentSecret).publicKey();

  const prep = await prepareX402ViaAgent({
    endpoint: params.endpoint,
    smartAccountId: params.smartAccountId,
    contextRuleId: params.contextRuleId,
    agentPublicKey,
    ...(params.maxAmountUsdc !== undefined
      ? { maxAmountUsdc: params.maxAmountUsdc }
      : {}),
    ...(params.bypassClientSimCheck !== undefined
      ? { bypassClientSimCheck: params.bypassClientSimCheck }
      : {}),
  });

  if (!prep.ok) {
    return {
      ok: false,
      status: prep.status ?? 402,
      stage: prep.stage,
      payer: prep.payer ?? params.smartAccountId,
      contextRuleId: prep.contextRuleId ?? params.contextRuleId,
      payTo: prep.payTo,
      asset: prep.asset,
      amountStroops: prep.amountStroops,
      amountUsdc: prep.amountUsdc,
      paymentRequirements: prep.paymentRequirements ?? prep.requirements,
      errorCode: prep.errorCode ?? null,
      errorName: prep.errorName,
      message: prep.message,
      rawError: prep.rawError,
      diagnostics: prep.diagnostics,
      trace: prep.trace,
    };
  }

  if (
    !prep.preparedTxXdr ||
    !prep.authEntryXdr ||
    prep.signatureExpirationLedger === undefined
  ) {
    throw new Error(
      "x402 prepare endpoint returned incomplete transaction data for browser signing."
    );
  }

  const { signedTxXdr } = await signX402AuthEntryInBrowser({
    smartAccountId: params.smartAccountId,
    contextRuleId: params.contextRuleId,
    agentSecret: params.agentSecret,
    preparedTxXdr: prep.preparedTxXdr,
    authEntryXdr: prep.authEntryXdr,
    signatureExpirationLedger: prep.signatureExpirationLedger,
    networkPassphrase: prep.networkPassphrase,
    ed25519VerifierId: prep.ed25519VerifierId,
    maxTimeoutSeconds: prep.maxTimeoutSeconds,
    contracts,
  });

  return payX402ViaAgent({
    endpoint: params.endpoint,
    smartAccountId: params.smartAccountId,
    contextRuleId: params.contextRuleId,
    signedTxXdr,
    paymentRequiredHeader: prep.paymentRequiredHeader,
    ...(params.maxAmountUsdc !== undefined
      ? { maxAmountUsdc: params.maxAmountUsdc }
      : {}),
    ...(params.bypassClientSimCheck !== undefined
      ? { bypassClientSimCheck: params.bypassClientSimCheck }
      : {}),
  });
}
