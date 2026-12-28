/**
 * Meridian Phase 4 — Strictly Typed API Client for Live Phase 3 Backend Routes
 *
 * Every endpoint reads live Stellar Testnet RPC, Horizon, XOXNO Testnet API,
 * or executes real fee-sponsored / x402 Testnet transactions via `/api/*`
 * (Testnet helper faucets are disclosed as simulated/seeded Testnet counterparties).
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, status = 500, code = "API_ERROR", details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiEnvelope<T> {
  ok: true;
  data: T;
  fetchedAt: string;
  ledger: number | null;
}

// ============================================================================
// 1. GET /api/health
// ============================================================================

export interface HealthContracts {
  mldsaVerifierId: string;
  agentPolicyId: string;
  invoiceRouterId: string;
  oracleGuardId: string;
  defiRouterId: string;
  defiRouterParityId: string;
}

export interface HealthData {
  status: string;
  network: string;
  networkPassphrase: string;
  sorobanRpcUrl: string;
  horizonUrl: string;
  rpcStatus: string;
  latestLedger: number;
  oldestLedger: number | null;
  ledgerRetentionWindow: number | null;
  protocolVersion: number;
  closeTime: number;
  horizon: {
    healthy: boolean;
    horizonVersion?: string | null;
    coreVersion?: string | null;
    historyLatestLedger?: number | null;
    currentProtocolVersion?: number | null;
    error?: string;
  };
  relayer: {
    ozChannelsConfigured: boolean;
    sponsorConfigured: boolean;
  };
  contracts: HealthContracts;
}

// ============================================================================
// 2. GET /api/account/:contractId/summary
// ============================================================================

export interface SacBalance {
  symbol: string;
  name: string;
  sac: string;
  issuer: string | null;
  decimals: number;
  raw: string;
  formatted: string;
  amount: number;
  available?: boolean;
  readError?: string;
}

export interface DecodedContextType {
  kind: string;
  target?: string | null;
  targetLabel?: string | null;
  wasmHash?: string;
  owner?: string;
  tag?: string;
}

export interface DecodedSigner {
  kind: string;
  signerId: number | null;
  role?: "passkey" | "pq_recovery" | "ed25519" | "delegated" | "external_custom";
  label?: string;
  verifier?: string;
  verifierExplorerUrl?: string;
  keyDataHex?: string;
  keyDataLength?: number;
  address?: string;
  addressExplorerUrl?: string;
}

export interface DecodedPolicy {
  contract: string;
  policyId: number | null;
  kind: "meridian_agent_policy" | "custom_policy";
  label: string;
  explorerUrl: string;
}

export interface AgentReceipt {
  seq: number;
  recipient: string;
  recipientExplorerUrl: string;
  amountRaw: string;
  amountFormatted: string;
  amount: number;
  ledger: number;
  timestamp: number;
}

export interface AgentPolicyData {
  installed: boolean;
  smartAccountId: string;
  ruleId: number;
  policyContractId: string;
  policyExplorerUrl?: string;
  asset?: string;
  assetSymbol?: string;
  decimals?: number;
  maxPerTxRaw?: string;
  maxPerTxFormatted?: string;
  maxPerTx?: number;
  dailyLimitRaw?: string;
  dailyLimitFormatted?: string;
  dailyLimit?: number;
  spentInPeriodRaw?: string;
  spentInPeriodFormatted?: string;
  spentInPeriod?: number;
  remainingDailyBudgetRaw?: string;
  remainingDailyBudgetFormatted?: string;
  remainingDailyBudget?: number;
  periodLedgers?: number;
  allowedMerchants?: string[];
  expiryLedger?: number;
  ruleValidUntil?: number | null;
  effectiveExpiryLedger?: number | null;
  currentLedger: number;
  ledgersUntilExpiry?: number | null;
  policyExpired?: boolean;
  ruleExpired?: boolean;
  expired?: boolean;
  revoked?: boolean;
  active?: boolean;
  receiptCount?: number;
  receipts?: AgentReceipt[];
  errorCode?: number;
  errorName?: string;
}

export interface SmartAccountRule {
  id: number;
  name: string;
  category: "pq_recovery" | "agent_session" | "passkey_owner" | "owner_default" | "scoped_rule";
  contextType: DecodedContextType;
  validUntil: number | null;
  expired: boolean;
  ruleExpired?: boolean;
  policyExpired?: boolean;
  active: boolean;
  policyStatusUnknown?: boolean;
  policyReadError?: string;
  signers: DecodedSigner[];
  policies: DecodedPolicy[];
  agentPolicy: AgentPolicyData | null;
}

export interface SmartAccountInfo {
  isSmartAccount: boolean;
  contextRulesCount: number;
  activeContextRulesCount?: number;
  rules: SmartAccountRule[];
  rulesComplete?: boolean;
  failedRuleReadCount?: number;
  hasPasskeySigner: boolean;
  hasPqRecoverySigner: boolean;
  hasAgentSessionRule: boolean;
  hasActiveAgentSessionRule?: boolean;
  agentPolicyStatus?: "none" | "active" | "revoked" | "expired" | "unknown";
  passkeySigners?: Array<DecodedSigner & { ruleId: number; ruleName: string }>;
  pqRecoverySigners?: Array<DecodedSigner & { ruleId: number; ruleName: string }>;
  agentSessionRules?: SmartAccountRule[];
  error?: string;
}

export interface RulePresenceResult {
  status: "present" | "absent" | "unknown";
  exists: boolean | null;
  ruleId: number;
  rule?: unknown;
  error?: string;
}

export interface FormattedAmount {
  raw: string;
  formatted: string;
  amount: number;
}

export interface YieldPositionView {
  routerContractId: string;
  routerRole: string;
  routerExplorerUrl: string;
  asset: string;
  assetSymbol: string;
  active: boolean;
  xoxnoAccountId: string;
  hubId?: number;
  spokeId?: number;
  buffer?: FormattedAmount;
  currentCollateral?: FormattedAmount;
  totalSupplied?: FormattedAmount;
  totalWithdrawn?: FormattedAmount;
  supplyIndexRay?: string;
  readError?: string;
}

export interface XoxnoMarketInfo {
  sac: string;
  symbol: string;
  name: string;
  decimals: number;
  hubId: number;
  hubName: string;
  supplyApy: number;
  supplyApyPercent: number;
  borrowApy: number;
  borrowApyPercent: number;
  priceUsd: number;
  priceStatus: string | null;
  dataStatus: string | null;
  indexedLedger: number | null;
  indexedAt: number | null;
  spokes: unknown[];
}

export interface RecentTransferEvent {
  txHash: string;
  explorerUrl: string;
  direction: "in" | "out";
  assetSymbol: "USDC" | "EURC";
  amountRaw: string;
  amountFormatted: string;
  counterparty: string;
  muxedId: string | null;
  ledger: number;
  timestamp: string | null;
}

export interface AccountSummaryData {
  address: string;
  addressType: "contract" | "account";
  explorerUrl: string;
  balances: {
    USDC: SacBalance;
    EURC: SacBalance;
    XLM: SacBalance;
  };
  smartAccount: SmartAccountInfo;
  yield: {
    primary: YieldPositionView | null;
    parity: YieldPositionView | null;
    activePosition: YieldPositionView | null;
    totalCollateralUsdc: FormattedAmount;
    xoxnoApiAvailable: boolean;
    xoxnoApiError: string | null;
    xoxnoUsdcMarket: XoxnoMarketInfo | null;
  };
  recentTransfers: RecentTransferEvent[];
}

// ============================================================================
// 3. GET /api/invoices/:owner
// ============================================================================

export interface MuxedTransferEvent {
  eventId: string;
  txHash: string;
  explorerUrl: string;
  ledger: number;
  ledgerClosedAt: string | null;
  contractId: string;
  assetSymbol: string;
  from: string;
  to: string;
  toMuxedId: string;
  amountRaw: string;
  amountFormatted: string;
  amount: number;
}

export interface InvoiceReceipt {
  invoiceId: string;
  payer: string;
  recipient: string;
  asset: string;
  amountRaw: string;
  amountFormatted: string;
  amount: number;
  ledger: number;
  timestamp: number;
  txRef: string | null;
  txRefExplorerUrl: string | null;
}

export interface InvoiceReconcileSuggestion {
  contractId: string;
  function: string;
  args: {
    owner: string;
    invoiceId: string;
    payer: string;
    paidAmountRaw: string;
    txHashRef: string;
  };
}

export interface InvoiceRecord {
  id: string;
  owner: string;
  label: string;
  memoNote: string;
  asset: string;
  assetSymbol: string;
  assetIssuer: string | null;
  expectedAmountRaw: string;
  expectedAmountFormatted: string;
  expectedAmount: number;
  paidAmountRaw: string;
  paidAmountFormatted: string;
  paidAmount: number;
  status: string;
  createdLedger: number;
  createdTs: number;
  expiresAt: number;
  payer: string | null;
  paidLedger: number | null;
  paymentLedger: number | null;
  reconciledLedger: number | null;
  muxedAddress: string;
  sep7Uri: string | null;
  receipt: InvoiceReceipt | null;
  reconciledOnChain: boolean;
  detectedOnChain: boolean;
  readyForReconciliation: boolean;
  reconciliationState:
    | "awaiting_payment"
    | "ready_to_reconcile"
    | "reconciled"
    | "cancelled"
    | "underpaid_detected";
  detectedMuxedEvents: MuxedTransferEvent[];
  qualifyingMuxedEvent?: MuxedTransferEvent | null;
  latestMuxedEvent: MuxedTransferEvent | null;
  reconcileSuggestion: InvoiceReconcileSuggestion | null;
  olderThanScanWindow: boolean;
}

export interface InvoicesResponseData {
  owner: string;
  invoiceRouterId: string;
  invoiceRouterExplorerUrl: string;
  totalInvoices: number;
  totalOnChainInvoiceIds?: number;
  failedInvoiceIds?: string[];
  failedInvoiceReadsCount?: number;
  partialInvoiceRead?: boolean;
  openCount: number;
  awaitingPaymentCount: number;
  paidCount: number;
  readyToReconcileCount: number;
  cancelledCount?: number;
  invoices: InvoiceRecord[];
  detectedMuxedEventsCount: number;
  unmatchedMuxedEvents: MuxedTransferEvent[];
  scanWindow: {
    startLedger: number;
    latestLedger: number;
    oldestLedger: number | null;
    scannedContracts: string[];
    scanError: string | null;
    coversAllOpenInvoices: boolean;
    earliestOpenInvoiceCreatedLedger: number | null;
    pagesFetched: number;
    truncated: boolean;
    incompleteReason?: "scan_error" | "truncated" | "older_than_retention" | null;
  };
}

// ============================================================================
// 4. GET /api/oracles
// ============================================================================

export interface OracleReading {
  provider: string;
  sourceKind: string;
  sourceKindCode: number;
  contract: string;
  contractExplorerUrl: string;
  rawPrice: string;
  sourceDecimals: number;
  rawPriceFormatted: string;
  normalizedPrice: string;
  normalizedPriceUsd: number;
  timestamp: number;
  ageSecs: number;
  status: string;
  statusCode: number;
  passed: boolean;
}

export interface OracleAssetInspection {
  symbol: string;
  asset: string;
  configured: boolean;
  healthy: boolean;
  failureReason: string;
  failureReasonCode: number;
  decimals: number;
  medianPriceRaw: string;
  medianPriceUsd: number;
  validSources: number;
  minSources: number;
  totalSources: number;
  spreadBps: number;
  maxDeviationBps: number;
  maxAgeSecs: number;
  ledgerTimestamp: number;
  readings: OracleReading[];
}

export interface SoroswapPoolRequestedQuote {
  amountInRaw: string;
  amountInFormatted: string;
  amountInUsdc: number;
  requestedSlippageBps: number;
  amountOutRaw: string;
  amountOutFormatted: string;
  amountOutEurc: number;
  effectiveRateEurcPerUsdc: number;
  priceImpactBps: number;
  effectiveDeviationBps: number;
  oracleFairOutRaw: string;
  oracleFairOutFormatted: string;
  oracleMinOutRaw: string;
  oracleMinOutFormatted: string;
  oracleMinOut250BpsRaw: string;
  oracleMinOut250BpsFormatted: string;
  oracleMinOut500BpsRaw: string;
  oracleMinOut500BpsFormatted: string;
  passesAt250Bps: boolean;
  passesAt500Bps: boolean;
  passesAtRequestedSlippage: boolean;
}

export interface OracleRequestedQuote {
  amountUsdc: string;
  amountInRaw: string;
  slippageBps: number;
  fairOutRaw: string;
  fairOutFormatted: string;
  fairOutEurc: number;
  minAcceptableOutRaw: string;
  minAcceptableOutFormatted: string;
  minAcceptableOutEurc: number;
  minAcceptableOut250BpsRaw: string;
  minAcceptableOut250BpsFormatted: string;
  minAcceptableOut500BpsRaw: string;
  minAcceptableOut500BpsFormatted: string;
}

export interface SoroswapPoolInfo {
  label: string;
  role: "public_skewed" | "parity_seeded";
  pairContractId: string;
  pairExplorerUrl: string;
  soroswapRouterId: string;
  defiRouterId: string;
  token0: string;
  token1: string;
  reserves: {
    usdcRaw: string;
    usdcFormatted: string;
    usdc: number;
    eurcRaw: string;
    eurcFormatted: string;
    eurc: number;
  };
  spotRateEurcPerUsdc: number;
  oracleFairRateEurcPerUsdc: number;
  spotDeviationBps: number;
  absSpotDeviationBps: number;
  spotAlignedAt250Bps: boolean;
  maxUsdcAt250Bps: number;
  maxUsdcAt250BpsRaw: string;
  maxUsdcAt250BpsFormatted: string;
  maxUsdcAt500Bps: number;
  maxUsdcAt500BpsRaw: string;
  maxUsdcAt500BpsFormatted: string;
  quotes: {
    for1Usdc: {
      amountInRaw: string;
      amountOutRaw: string;
      amountOutFormatted: string;
      amountOutEurc: number;
      oracleMinOut250BpsRaw: string;
      passesAt250Bps: boolean;
    };
    for001Usdc: {
      amountInRaw: string;
      amountOutRaw: string;
      amountOutFormatted: string;
      amountOutEurc: number;
      oracleFairOutFormatted?: string;
      oracleMinOut250BpsRaw: string;
      oracleMinOut250BpsFormatted?: string;
      oracleMinOut500BpsRaw: string;
      oracleMinOut500BpsFormatted?: string;
      effectiveDeviationBps?: number;
      passesAt250Bps: boolean;
      passesAt500Bps: boolean;
    };
    forRequestedAmount: SoroswapPoolRequestedQuote;
  };
  oracleGuardWillApprove: boolean;
  oracleGuardVerdict: "APPROVED" | "REFUSED";
  oracleGuardReason: string;
}

export interface OraclesResponseData {
  oracleGuardId: string;
  oracleGuardExplorerUrl: string;
  allHealthy: boolean;
  assets: {
    USDC: OracleAssetInspection;
    XLM: OracleAssetInspection;
    EURC: OracleAssetInspection;
  };
  swapQuoteUsdcToEurc: {
    amountInRaw: string;
    amountInFormatted: string;
    maxSlippageBps: number;
    fairOutRaw: string;
    fairOutFormatted: string;
    fairOutEurc: number;
    minAcceptableOutRaw: string;
    minAcceptableOutFormatted: string;
    minAcceptableOutEurc: number;
    priceInUsd: number;
    priceOutUsd: number;
  };
  requestedQuote: OracleRequestedQuote;
  pools: {
    publicSkewed: SoroswapPoolInfo;
    paritySeeded: SoroswapPoolInfo;
  };
}

// ============================================================================
// 5. GET /api/proof
// ============================================================================

export type WasmVerificationStatus =
  | "matched_local"
  | "matched_manifest"
  | "not_compared"
  | "mismatch"
  | "missing_on_chain";

export interface ProofContractItem {
  key: string;
  name: string;
  contractId: string;
  registryName: string;
  wasmFile: string;
  role: string;
  explorerUrl: string;
  registryContractId: string;
  wasmBytes: number | null;
  wasmSha256: string | null;
  onChainWasmSha256: string | null;
  localWasmSha256: string | null;
  wasmVerifiedOnChain: boolean;
  localBuildPresent: boolean;
  publishedWasmSha256: string | null;
  manifestMatched: boolean;
  verificationStatus: WasmVerificationStatus;
}

export interface ProofTxItem {
  proof: string;
  txHash: string;
  explorerUrl: string;
}

export interface ProofPhaseGroup {
  label: string;
  smartAccountId: string | null;
  smartAccountExplorerUrl: string | null;
  transactions: ProofTxItem[];
}

export interface ProofManifestData {
  network: {
    name: string;
    passphrase: string;
    sorobanRpcUrl: string;
    horizonUrl: string;
    latestLedger: number;
    oldestLedger: number | null;
    protocolVersion: number;
    closeTime: number;
  };
  sep58: {
    snapshotLabel?: string;
    sourceSha256: string;
    filesArchived: number;
    reproducibleCommand: string;
  };
  stellarRegistry: {
    contractId: string;
    explorerUrl: string;
    namespace: string;
  };
  contracts: ProofContractItem[];
  parityDeFiRouter: {
    name: string;
    contractId: string;
    explorerUrl: string;
    onChainWasmSha256: string | null;
    localWasmSha256?: string | null;
    wasmVerifiedOnChain?: boolean;
    localBuildPresent?: boolean;
    publishedWasmSha256?: string | null;
    manifestMatched?: boolean;
    verificationStatus?: WasmVerificationStatus;
    soroswapRouterId: string;
    usdcEurcPairId: string;
  } | null;
  openZeppelin: {
    version: string;
    smartAccountWasmHash: string;
    webauthnVerifier: { contractId: string; explorerUrl: string };
    ed25519Verifier: { contractId: string; explorerUrl: string };
  };
  externalProtocols: {
    assets: {
      USDC: { sac: string; issuer: string; explorerUrl: string };
      EURC: { sac: string; issuer: string; explorerUrl: string };
      XLM: { sac: string; explorerUrl: string };
    };
    oracles: Record<string, { contractId: string; explorerUrl: string }>;
    defi: Record<string, { contractId: string; explorerUrl: string }>;
  };
  verifiedProofs: Record<string, ProofPhaseGroup>;
}

// ============================================================================
// 6. Relayer & Faucet Routes
// ============================================================================

export interface RelayerStatusResponse {
  success: boolean;
  ready: boolean;
  network: string;
  protocolVersion: number | null;
  latestLedger: number | null;
  ozChannelsConfigured: boolean;
  ozChannelsUrl: string;
  serverSponsorConfigured: boolean;
  sponsorPublicKey: string | null;
  sponsorXlmBalance: string | null;
  defiCpuInstructionLeeway: number;
  allowedSmartAccountWasmHash: string;
  allowedContracts: string[];
  verifiedSmartAccountsCached: number;
}

export interface RelayerSubmitResponse {
  success: true;
  transactionId: string;
  hash: string;
  status: string;
  ledger?: number;
  explorerUrl: string;
  sponsorMode: "oz-channels" | "server-sponsor" | string;
  smartAccountId?: string;
}

export interface FaucetFundAccountResponse {
  success: true;
  fundingSource?: string;
  smartAccountId: string;
  usdcAmount: string;
  amountStroops: string;
  usdcAsset: string;
  usdcSac: string;
  fundingAccount: string;
  friendbotTx: string | null;
  trustlineTx: string | null;
  sdexSwapTx: string | null;
  transferTx: string;
  ledger: number;
  quotedSourceXlm: string;
  balanceStroops?: string;
  balanceUsdc?: string;
  explorerUrls: {
    friendbot: string | null;
    trustline: string | null;
    sdexSwap: string | null;
    transfer: string;
  };
  idempotentReplay?: boolean;
  idempotencyKey?: string;
}

export interface FaucetPayInvoiceResponse {
  success: true;
  fundingSource?: string;
  clientPublicKey: string;
  transferTxHash: string;
  hash: string;
  ledger: number;
  targetAddress: string;
  isMuxedContract: boolean;
  amountUsdc: string;
  amountStroops: string;
  friendbotTx: string | null;
  trustlineTx: string | null;
  sdexSwapTx: string | null;
  explorerUrl: string;
  explorerUrls: {
    friendbot: string | null;
    trustline: string | null;
    sdexSwap: string | null;
    transfer: string;
  };
  idempotentReplay?: boolean;
  idempotencyKey?: string;
}

export interface FaucetCreateSupplierResponse {
  success: true;
  publicKey: string;
  alreadyExisted: boolean;
  trustlines: string[];
  addedTrustlines: string[];
  friendbotTx: string | null;
  trustlineTx: string | null;
  explorerUrl: string;
  explorerUrls: {
    account: string;
    friendbot: string | null;
    trustline: string | null;
  };
}

// ============================================================================
// 7. x402 Live Paid API Routes
// ============================================================================

export interface X402EndpointSpec {
  slug: "fx-brief" | "yield-brief" | string;
  method: string;
  relativePath: string;
  path: string;
  priceUsd: string;
  priceUsdc: string;
  amountStroops: string;
  asset: string;
  assetSymbol: string;
  network: string;
  maxTimeoutSeconds: number;
  description: string;
  payTo: string | null;
}

export interface X402InfoData {
  ready: boolean;
  error: string | null;
  initializedAt: string | null;
  network: string;
  asset: {
    symbol: string;
    sac: string;
    issuer: string;
    decimals: number;
  };
  merchant: {
    address: string;
    accountType: string;
    source: string;
    usdcTrustlineVerified: boolean;
    explorerUrl: string;
    friendbotTxHash: string | null;
    trustlineTxHash: string | null;
  } | null;
  payTo: string | null;
  facilitator: {
    url: string;
    mode: string;
    ozApiKeyConfigured: boolean;
    areFeesSponsored: boolean;
    supported: unknown;
  };
  endpoints: X402EndpointSpec[];
}

export interface X402AgentPrepareRequest {
  endpoint: "fx-brief" | "yield-brief" | string;
  smartAccountId: string;
  contextRuleId: number;
  agentPublicKey?: string;
  maxAmountUsdc?: string | number;
  bypassClientSimCheck?: boolean;
}

export interface X402AgentPrepareResponse {
  ok: boolean;
  status: number;
  paymentRequiredHeader?: string;
  preparedTxXdr?: string;
  authEntryXdr?: string;
  signatureExpirationLedger?: number;
  currentLedger?: number;
  networkPassphrase?: string;
  amountStroops?: string;
  amountUsdc?: string;
  asset?: string;
  payTo?: string;
  endpointUrl?: string;
  ed25519VerifierId?: string;
  smartAccountId?: string;
  contextRuleId?: number;
  maxTimeoutSeconds?: number;
  paymentRequirements?: Record<string, unknown>;
  stage?: string;
  payer?: string;
  errorCode?: number | null;
  errorName?: string;
  message?: string;
  rawError?: string;
  diagnostics?: string[];
  requirements?: Record<string, unknown>;
  trace?: Array<Record<string, unknown>>;
}

export interface X402AgentPayRequest {
  endpoint: "fx-brief" | "yield-brief" | string;
  smartAccountId?: string;
  contextRuleId?: number;
  /** Mode A (preferred, zero-secret browser mode): browser-signed Soroban tx XDR */
  signedTxXdr?: string;
  paymentRequiredHeader?: string;
  /** Mode B (zero-secret): pre-encoded x402 v2 PAYMENT-SIGNATURE header */
  paymentSignatureHeader?: string;
  maxAmountUsdc?: string | number;
  bypassClientSimCheck?: boolean;
}

export interface X402AgentPayResponse {
  ok: boolean;
  status: number;
  stage?: string;
  txHash?: string;
  explorerUrl?: string;
  payer?: string;
  contextRuleId?: number;
  payTo?: string;
  asset?: string;
  amountStroops?: string;
  amountUsdc?: string;
  facilitatorUrl?: string;
  facilitatorMode?: string;
  paidData?: Record<string, unknown>;
  paymentRequirements?: Record<string, unknown>;
  paymentResponse?: Record<string, unknown>;
  errorCode?: number | null;
  errorName?: string;
  message?: string;
  rawError?: string;
  diagnostics?: string[];
  trace?: Array<Record<string, unknown>>;
}

// ============================================================================
// Core Fetch Helpers
// ============================================================================

const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);
const MAX_TRANSIENT_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 1000;

function isSafeToRetryRequest(path: string, method: string): boolean {
  if (method === "GET") return true;
  return /^\/api\/relayer(?:\/|\?|$)/.test(path);
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson<T>(
  path: string,
  options: RequestInit = {},
  { acceptStatuses }: { acceptStatuses?: number[] } = {}
): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  const canRetry = isSafeToRetryRequest(path, method);
  const maxAttempts = canRetry ? MAX_TRANSIENT_RETRIES + 1 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let res: Response;
    try {
      res = await fetch(path, {
        ...options,
        headers: {
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.headers ?? {}),
        },
      });
    } catch (err) {
      if (canRetry && attempt < maxAttempts && err instanceof TypeError) {
        await delayMs(RETRY_BASE_DELAY_MS * attempt);
        continue;
      }
      throw err;
    }

    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }

    const isAccepted = res.ok || Boolean(acceptStatuses?.includes(res.status));
    if (!isAccepted) {
      if (
        canRetry &&
        attempt < maxAttempts &&
        TRANSIENT_HTTP_STATUSES.has(res.status)
      ) {
        await delayMs(RETRY_BASE_DELAY_MS * attempt);
        continue;
      }

      const errMsg =
        (typeof parsed?.error === "string" && parsed.error) ||
        (typeof parsed?.message === "string" && parsed.message) ||
        `Request failed (${res.status} ${res.statusText})`;
      const errCode =
        (typeof parsed?.code === "string" && parsed.code) ||
        (typeof parsed?.errorCode === "string" && parsed.errorCode) ||
        `HTTP_${res.status}`;
      throw new ApiError(errMsg, res.status, errCode, parsed);
    }

    if (parsed === null) {
      throw new ApiError(
        `Unexpected non-JSON response from ${path}`,
        res.status,
        "INVALID_JSON"
      );
    }
    return parsed as unknown as T;
  }

  throw new ApiError(`Request to ${path} failed after retries`, 503, "RETRY_EXHAUSTED");
}

// ============================================================================
// Exported Typed Client Functions
// ============================================================================

export function fetchHealth(): Promise<ApiEnvelope<HealthData>> {
  return fetchJson<ApiEnvelope<HealthData>>("/api/health");
}

export function fetchAccountSummary(contractId: string): Promise<ApiEnvelope<AccountSummaryData>> {
  return fetchJson<ApiEnvelope<AccountSummaryData>>(
    `/api/account/${encodeURIComponent(contractId)}/summary`
  );
}

export function fetchRulePresence(
  contractId: string,
  ruleId: number
): Promise<ApiEnvelope<RulePresenceResult>> {
  return fetchJson<ApiEnvelope<RulePresenceResult>>(
    `/api/account/${encodeURIComponent(contractId)}/rules/${encodeURIComponent(String(ruleId))}`
  );
}

export function fetchInvoices(owner: string): Promise<ApiEnvelope<InvoicesResponseData>> {
  return fetchJson<ApiEnvelope<InvoicesResponseData>>(
    `/api/invoices/${encodeURIComponent(owner)}`
  );
}

export interface FetchOraclesOptions {
  amountUsdc?: string;
  slippageBps?: number;
}

export function fetchOracles(
  options?: FetchOraclesOptions
): Promise<ApiEnvelope<OraclesResponseData>> {
  const params = new URLSearchParams();
  if (options?.amountUsdc !== undefined && options.amountUsdc.trim() !== "") {
    params.set("amountUsdc", options.amountUsdc.trim());
  }
  if (
    options?.slippageBps !== undefined &&
    Number.isFinite(options.slippageBps)
  ) {
    params.set("slippageBps", String(Math.round(options.slippageBps)));
  }
  const qs = params.toString();
  return fetchJson<ApiEnvelope<OraclesResponseData>>(
    qs ? `/api/oracles?${qs}` : "/api/oracles"
  );
}

export function fetchAgentPolicy(
  smartAccountId: string,
  ruleId: number
): Promise<ApiEnvelope<AgentPolicyData>> {
  return fetchJson<ApiEnvelope<AgentPolicyData>>(
    `/api/agents/${encodeURIComponent(smartAccountId)}/${encodeURIComponent(String(ruleId))}`
  );
}

export function fetchProofManifest(
  fresh = false
): Promise<ApiEnvelope<ProofManifestData>> {
  return fetchJson<ApiEnvelope<ProofManifestData>>(
    fresh ? "/api/proof?fresh=1" : "/api/proof"
  );
}

export function fetchRelayerStatus(): Promise<RelayerStatusResponse> {
  return fetchJson<RelayerStatusResponse>("/api/relayer/status");
}

export function submitRelayer(
  payload: { func: string; auth: string[] } | { xdr: string }
): Promise<RelayerSubmitResponse> {
  return fetchJson<RelayerSubmitResponse>("/api/relayer", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fundAccountFaucet(
  smartAccountId: string,
  usdcAmount = "15"
): Promise<FaucetFundAccountResponse> {
  return fetchJson<FaucetFundAccountResponse>("/api/faucet/fund-account", {
    method: "POST",
    body: JSON.stringify({ smartAccountId, usdcAmount }),
  });
}

export function payInvoiceFaucet(
  targetAddress: string,
  amountUsdc = "1",
  idempotencyKey?: string
): Promise<FaucetPayInvoiceResponse> {
  return fetchJson<FaucetPayInvoiceResponse>("/api/faucet/pay-invoice", {
    method: "POST",
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
    body: JSON.stringify({
      targetAddress,
      amountUsdc,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    }),
  });
}

export function createSupplierFaucet(
  includeEurc = true
): Promise<FaucetCreateSupplierResponse> {
  return fetchJson<FaucetCreateSupplierResponse>("/api/faucet/create-supplier", {
    method: "POST",
    body: JSON.stringify({ includeEurc }),
  });
}

export function fetchX402Info(
  refresh = false
): Promise<{ ok: boolean; data: X402InfoData; fetchedAt: string }> {
  const qs = refresh ? "?refresh=true" : "";
  return fetchJson<{ ok: boolean; data: X402InfoData; fetchedAt: string }>(
    `/api/x402/info${qs}`,
    {},
    { acceptStatuses: [503] }
  );
}

/**
 * Prepares an unsigned x402 Smart Account payment transaction (`USDC_SAC.transfer`)
 * without transmitting any private key to the backend.
 * Returns HTTP 200 with `{ preparedTxXdr, authEntryXdr, signatureExpirationLedger, ... }`
 * or HTTP 402 with decoded fail-closed refusal metadata.
 */
export function prepareX402ViaAgent(
  params: X402AgentPrepareRequest
): Promise<X402AgentPrepareResponse> {
  return fetchJson<X402AgentPrepareResponse>(
    "/api/x402/agent/prepare",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    { acceptStatuses: [402] }
  );
}

/**
 * Submits a browser-signed x402 Smart Account payment (`signedTxXdr` or `paymentSignatureHeader`)
 * for live facilitator settlement (`200 OK` + real Tx Hash OR `402` decoded on-chain
 * `MeridianAgentPolicy` refusal `#4019`, `#4009`, etc.).
 */
export function payX402ViaAgent(
  params: X402AgentPayRequest
): Promise<X402AgentPayResponse> {
  return fetchJson<X402AgentPayResponse>(
    "/api/x402/agent/pay",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    { acceptStatuses: [402] }
  );
}
