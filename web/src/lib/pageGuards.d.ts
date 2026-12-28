import type {
  AccountSummaryData,
  AgentPolicyData,
  InvoiceRecord,
  InvoicesResponseData,
  MuxedTransferEvent,
  OraclesResponseData,
  SmartAccountRule,
  X402EndpointSpec,
} from "./api";

export function isSameAccount(
  targetAccountId: string | null | undefined,
  activeAccountId: string | null | undefined
): boolean;

export function shouldApplyScopedResponse(params: {
  requestSeq: number;
  latestSeq: number;
  targetAccountId: string | null | undefined;
  activeAccountId: string | null | undefined;
}): boolean;

export function selectInvoiceDisplayEvent(
  invoice: InvoiceRecord | null | undefined
): MuxedTransferEvent | null;

export interface ResolvedInvoiceReconcileArgs {
  owner: string;
  invoiceId: string;
  payer: string;
  paidAmountRaw: string;
  txHashRef: string;
}

export function resolveInvoiceReconcileArgs(
  invoice: InvoiceRecord | null | undefined
): ResolvedInvoiceReconcileArgs | null;

export interface InvoiceCompletenessStatus {
  partialInvoiceRead: boolean;
  failedInvoiceReadsCount: number;
  totalOnChainInvoiceIds: number;
  partialBannerTitle: string | null;
  partialBannerMessage: string | null;
  scanStatus: "complete" | "scan_error" | "truncated" | "older_than_retention";
  scanBannerTitle: string | null;
  scanBannerMessage: string | null;
  footerNote: string | null;
}

export function classifyInvoiceLoadCompleteness(
  invoicesData: InvoicesResponseData | null | undefined
): InvoiceCompletenessStatus;

export function formatFixedPointDecimal(
  formatted: string | null | undefined,
  rawStroops?: string | bigint | number | null,
  decimals?: number
): string;

export function extractRuleIdFromReturnValue(val: unknown): number | null;

export function ed25519PublicKeyToHex(
  publicKeyOrHex: string | null | undefined
): string | null;

export function findAgentRuleIdBySignerKey(
  agentSessionRules: SmartAccountRule[] | null | undefined,
  expectedPublicKeyOrHex: string | null | undefined
): number | null;

export function resolveInstalledAgentRuleId(params: {
  returnValue: unknown;
  agentSessionRules: SmartAccountRule[] | null | undefined;
  agentPublicKey: string;
}): number | null;

export function resolveFreshBaseLedger(params: {
  getLatestLedger?: () => Promise<number | { sequence?: number } | null | undefined>;
  fetchHealthLedger?: () => Promise<
    | number
    | {
        ledger?: number | null;
        latestLedger?: number | null;
        data?: { latestLedger?: number | null } | null;
      }
    | null
    | undefined
  >;
  fallbackLedgers?: Array<number | null | undefined>;
}): Promise<number>;

export interface EditExpiryState {
  maxRuleRemainingLedgers: number | null;
  editExpiryDisabled: boolean;
  parsedEditExpiry: number | null;
  editExpiryExceedsRuleCap: boolean;
  editExpiryTooShort: boolean;
}

export function computeEditExpiryState(params: {
  editExpiryLedgers: string;
  currentLedger: number;
  ruleValidUntil: number | null | undefined;
}): EditExpiryState;

export function resolveEditPolicyExpiryLedger(params: {
  editExpiryLedgers: string;
  existingExpiryLedger: number | null | undefined;
  currentLedger: number;
  ruleValidUntil: number | null | undefined;
  ruleId?: number | null;
}): number;

export interface X402EligibilityResult {
  isRevoked: boolean;
  isExpired: boolean;
  willBeRefusedByMerchant: boolean;
  willExceedPerTxCap: boolean;
  dailyBudgetExhausted: boolean;
  willExceedDailyBudget: boolean;
  willBeRefused: boolean;
  statusLabel: string;
  buttonLabel: string;
}

export function evaluateX402EndpointEligibility(params: {
  policy: AgentPolicyData | null | undefined;
  endpoint: Pick<
    X402EndpointSpec,
    "priceUsd" | "priceUsdc" | "amountStroops" | "payTo"
  >;
  serverPayTo?: string | null;
}): X402EligibilityResult;

export function extractYieldActionAmountStroops(
  returnValue: unknown
): bigint | null;

export interface PreSupplyBalanceCheck {
  ok: boolean;
  reason:
    | "matched"
    | "balance_unavailable"
    | "balance_changed"
    | "no_excess_remaining";
  liveBalanceStroops: bigint | null;
  liveExcessStroops: bigint | null;
  intendedSupplyStroops: bigint;
  nextBufferStroops: bigint;
  readError: string | null;
}

export function evaluatePreSupplyLiveBalance(params: {
  freshSummary: AccountSummaryData | null | undefined;
  nextBufferStroops: bigint;
  intendedSupplyStroops: bigint;
  fetchError?: string | null;
}): PreSupplyBalanceCheck;

export function shouldPersistPriorBufferAfterStep1(params: {
  requiresBufferStep: boolean;
  existingPriorBufferStroops: bigint | null | undefined;
  previousBufferStroops: bigint;
  nextBufferStroops: bigint;
}): bigint | null;

export function canShowPriorBufferRestore(params: {
  priorBufferStroops: bigint | null | undefined;
  currentBufferStroops: bigint;
}): boolean;

export interface PayQuotedParams {
  amountUsdc: string;
  slippageBps: number;
}

export interface PayQuoteEvaluation {
  hasLiveQuoteForCurrentInputs: boolean;
  guardRefusingQuote: boolean;
  canClaimPassesLive: boolean;
  canSubmitSwap: boolean;
  quoteStatusKind:
    | "invalid_amount"
    | "refreshing"
    | "unavailable"
    | "passes_live"
    | "refused_live";
  statusMessage: string;
}

export function evaluatePayQuoteState(params: {
  oracles: OraclesResponseData | null;
  activeQuote: { passesGuard: boolean } | null;
  oraclesError: string | null;
  loadingOracles: boolean;
  quotingLive: boolean;
  quotedParams: PayQuotedParams | null;
  amountUsdc: string;
  slippageBps: number;
  canSign: boolean;
  testingRefusal: boolean;
  executingSwap: boolean;
  recipientValid: boolean;
  amountValid: boolean;
  amountExceedsBalance: boolean;
}): PayQuoteEvaluation;
