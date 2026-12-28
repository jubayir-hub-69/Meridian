import type {
  AccountSummaryData,
  ApiEnvelope,
  FaucetFundAccountResponse,
  InvoiceRecord,
  InvoicesResponseData,
  SacBalance,
  SmartAccountRule,
  X402AgentPayResponse,
} from "./api";
import type {
  ActiveSmartAccount,
  AgentSessionState,
} from "../context/MeridianContext";
import type {
  DeploySmartAccountResult,
  MlDsaKeypairHex,
  SmartAccountInvokeResult,
} from "./stellar";

export interface Step1PendingFunding {
  contractId: string;
  ownerSecret: string;
  ownerPublicKey: string;
  deployTxHash: string;
  deployExplorerUrl?: string;
  sponsorMode?: string;
  targetUsdcAmount: string;
}

export interface Step2Checkpoint {
  accountId: string;
  runNonce: string;
  tourMemoNote?: string;
  idempotencyKey: string;
  invoiceId?: string;
  createTxHash?: string;
  createExplorerUrl?: string;
  createLedger?: number;
  createSponsorMode?: string;
  muxedW?: string;
  payTxHash?: string;
  payExplorerUrl?: string;
  payClient?: string;
  payAmountStroops?: bigint;
  selfPaid?: boolean;
}

export interface Step5Checkpoint {
  accountId: string;
  payTo: string;
  agentRuleId?: number;
  agentSecret?: string;
  agentPublicKey?: string;
  validUntilLedger?: number;
  addRuleTxHash?: string;
  addRuleExplorerUrl?: string;
  addRuleLedger?: number;
  addRuleSponsorMode?: string;
  installTxRecorded?: boolean;
  fxPayTxHash?: string;
  fxPayExplorerUrl?: string;
  fxFacilitatorMode?: string;
  fxAmountUsdc?: number;
}

export interface TourRunContext {
  smartAccountId?: string;
  ownerSecret?: string;
  ownerPublicKey?: string;
  supplierPublicKey?: string;
  agentRuleId?: number;
  agentSecret?: string;
  agentPublicKey?: string;
  x402PayTo?: string;
  mldsaKeypair?: MlDsaKeypairHex;
  mldsaRuleId?: number;
  step1PendingFunding?: Step1PendingFunding;
  step2?: Step2Checkpoint;
  step5?: Step5Checkpoint;
}

export interface ReconcileTourContextResult {
  nextCtx: TourRunContext;
  nextAccountKey: string;
  shouldResetProgress: boolean;
  changed: boolean;
}

export interface TourAgentCredentials {
  agentRuleId: number;
  agentSecret: string;
  agentPublicKey?: string;
}

export interface InvoiceReconciliationTarget {
  source:
    | "reconcileSuggestion"
    | "qualifyingMuxedEvent"
    | "receipt"
    | "checkpoint";
  payer: string;
  paidAmountStroops: bigint;
  txHashHex: string;
  explorerUrl?: string;
}

export interface ExecuteTourStep1Params {
  runCtx: TourRunContext;
  activeAccount: ActiveSmartAccount | null | undefined;
  deployFreshForRun: boolean;
  fetchAccountSummary: (
    contractId: string
  ) => Promise<ApiEnvelope<AccountSummaryData>>;
  deploySmartAccount: () => Promise<DeploySmartAccountResult>;
  fundAccount: (
    contractId: string,
    usdcAmount: string
  ) => Promise<FaucetFundAccountResponse>;
  persistAccount: (account: ActiveSmartAccount) => void;
  onDeployTx?: (deployed: DeploySmartAccountResult) => void;
  onFundTx?: (
    funded: FaucetFundAccountResponse,
    contractId: string,
    meta: { isTopUp: boolean }
  ) => void;
  onSubstatus?: (substatus: string) => void;
}

export type ExecuteTourStep1Result =
  | {
      mode: "reused_active";
      resumedFunding: false;
      contractId: string;
      liveUsdc: number;
      toppedUpAmount: string | null;
      funded: FaucetFundAccountResponse | null;
    }
  | {
      mode: "deployed_fresh";
      resumedFunding: boolean;
      contractId: string;
      deployTxHash: string;
      deployExplorerUrl?: string;
      sponsorMode: string;
      funded: FaucetFundAccountResponse;
    };

export interface Step2CreateOutcome {
  existingId: string | null;
  existingInv?: InvoiceRecord | null;
  createRes: SmartAccountInvokeResult | null;
}

export interface ResolveStep2InvoiceCreationParams {
  cp: Step2Checkpoint;
  smartAccountId: string;
  initialInvoices: InvoiceRecord[];
  createInvoice: (memoNote: string) => Promise<Step2CreateOutcome>;
  fetchInvoices: (
    owner: string
  ) => Promise<ApiEnvelope<InvoicesResponseData>>;
  maxPollAttempts?: number;
  pollDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onCreateSubmitted?: (res: SmartAccountInvokeResult) => void;
}

export interface ResolveStep2InvoiceCreationResult {
  invoiceId: string;
  existingInv: InvoiceRecord | null;
  createRes: SmartAccountInvokeResult | null;
  resolvedFromPendingCreate: boolean;
}

export interface Step5InstallOutcome {
  existingRuleId?: number | null;
  addRuleRes: SmartAccountInvokeResult | null;
}

export interface ExecuteTourStep5Params {
  runCtx: TourRunContext;
  smartAccountId: string;
  payTo: string;
  generateAgentKeys: () => { secret: string; publicKey: string };
  getValidUntilLedger: () => Promise<number>;
  installAgentRule: (params: {
    agentKeys: { secret: string; publicKey: string };
    validUntilLedger: number;
  }) => Promise<Step5InstallOutcome>;
  fetchAccountSummary: (
    contractId: string
  ) => Promise<ApiEnvelope<AccountSummaryData>>;
  persistAgentSession: (
    contractId: string,
    agentSession: AgentSessionState
  ) => void;
  recordInstallTx?: (params: {
    ruleId: number;
    hash: string;
    explorerUrl?: string;
    ledger?: number;
    sponsorMode?: string;
  }) => void;
  payFxBrief: (params: {
    agentRuleId: number;
    agentSecret: string;
  }) => Promise<X402AgentPayResponse>;
  recordFxTx?: (params: {
    hash: string;
    explorerUrl?: string;
    facilitatorMode?: string;
  }) => void;
  recordAccountingX402?: (amountUsdc: number) => void;
  checkOverCapRefusal: (params: {
    agentRuleId: number;
    agentSecret: string;
  }) => Promise<X402AgentPayResponse>;
  maxRulePollAttempts?: number;
  rulePollDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onSubstatus?: (substatus: string) => void;
}

export interface ExecuteTourStep5Result {
  agentRuleId: number;
  addRuleTxHash?: string;
  addRuleExplorerUrl?: string;
  fxPayTxHash: string;
  fxPayExplorerUrl?: string;
  fxFacilitatorMode: string;
  fxAmountUsdc: number;
  txs: Array<{ label: string; hash: string; explorerUrl?: string }>;
}

export function ed25519PublicKeyToHex(publicKey: string): string | null;

export function extractRuleIdFromReturnValue(val: unknown): number | null;

export function hasSigningTourAccount(
  account: ActiveSmartAccount | null | undefined
): account is ActiveSmartAccount & { mode: "ed25519"; ownerSecret: string };

export function getTourAccountIdentityKey(
  account: ActiveSmartAccount | null | undefined
): string;

export function createTourContextForAccount(
  account: ActiveSmartAccount | null | undefined,
  options?: { clearSessions?: boolean }
): TourRunContext;

export function reconcileTourContextOnAccountChange(
  prevCtx: TourRunContext | null | undefined,
  nextAccount: ActiveSmartAccount | null | undefined,
  prevAccountKey?: string
): ReconcileTourContextResult;

export function resolveActiveTourAccountId(
  runCtx: TourRunContext | null | undefined,
  activeAccount: ActiveSmartAccount | null | undefined,
  isBusy: boolean
): string | undefined;

export function resolveTourAgentCredentials(
  runCtx: TourRunContext | null | undefined,
  activeAccount: ActiveSmartAccount | null | undefined,
  smartAccountId: string | undefined
): TourAgentCredentials | null;

export function canRunTourStep(params: {
  stepId: number;
  isBusy: boolean;
  runCtx: TourRunContext | null | undefined;
  activeAccount: ActiveSmartAccount | null | undefined;
}): boolean;

export function isSacBalanceAvailable(
  balance: Partial<SacBalance> | null | undefined
): boolean;

export function assertLiveUsdcBalanceReadable(
  balance: Partial<SacBalance> | null | undefined
): number;

export function computeStep1TopUpAmount(liveUsdc: number): string | null;

export function executeTourStep1(
  params: ExecuteTourStep1Params
): Promise<ExecuteTourStep1Result>;

export function findInvoiceByExactMemo(
  invoices: InvoiceRecord[] | null | undefined,
  memoNote: string
): InvoiceRecord | null;

export function pollInvoiceByExactMemo(params: {
  fetchInvoices: (
    owner: string
  ) => Promise<ApiEnvelope<InvoicesResponseData>>;
  owner: string;
  memoNote: string;
  maxAttempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<InvoiceRecord | null>;

export function resolveStep2InvoiceCreation(
  params: ResolveStep2InvoiceCreationParams
): Promise<ResolveStep2InvoiceCreationResult>;

export function extractInvoiceReconciliationTarget(
  invoice: InvoiceRecord | null | undefined,
  checkpoint?: Step2Checkpoint | null
): InvoiceReconciliationTarget | null;

export function findAgentRuleIdByPublicKey(
  rules: SmartAccountRule[] | null | undefined,
  agentPublicKey: string
): number | null;

export function findPqRuleIdByKeyHash(
  rules: SmartAccountRule[] | null | undefined,
  keyHashHex: string
): number | null;

export function pollAgentRuleIdByPublicKey(params: {
  fetchAccountSummary: (
    contractId: string
  ) => Promise<ApiEnvelope<AccountSummaryData>>;
  smartAccountId: string;
  agentPublicKey: string;
  maxAttempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<number | null>;

export function ensureStep5Checkpoint(
  runCtx: TourRunContext,
  smartAccountId: string,
  payTo: string
): Step5Checkpoint;

export function executeTourStep5(
  params: ExecuteTourStep5Params
): Promise<ExecuteTourStep5Result>;
