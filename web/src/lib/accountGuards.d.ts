import type {
  ApiEnvelope,
  RulePresenceResult,
  SacBalance,
  SmartAccountRule,
} from "./api";
import type {
  ActiveSmartAccount,
  LocalAgentSession,
} from "../context/MeridianContext";

export interface StoredAccountsStateShape<
  TAccount extends ActiveSmartAccount = ActiveSmartAccount,
> {
  activeAccountId: string | null;
  accounts: TAccount[];
}

export interface SummaryPublishGuardParams {
  targetAccountId: string | null | undefined;
  activeAccountId: string | null | undefined;
  requestSeq: number;
  latestActiveSeq: number;
}

export interface ConfirmRuleAbsentParams {
  contractId: string;
  ruleId: number;
  fetchRulePresence: (
    contractId: string,
    ruleId: number
  ) => Promise<ApiEnvelope<RulePresenceResult>>;
  attempts?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onConfirmedAbsent?: (contractId: string, ruleId: number) => void;
}

export type BalanceDisplayState =
  | {
      status: "missing";
      available: false;
      amount: null;
      readError: null;
    }
  | {
      status: "unavailable";
      available: false;
      amount: null;
      readError: string;
    }
  | {
      status: "available";
      available: true;
      amount: number;
      readError: null;
    };

export function isActiveAccountMatch(
  activeAccountId: string | null | undefined,
  targetAccountId: string | null | undefined
): boolean;

export function shouldPublishSummaryResult(
  params: SummaryPublishGuardParams
): boolean;

export function pickLatestAgentSession(
  byRule: Record<number, LocalAgentSession> | undefined
): LocalAgentSession | undefined;

export function normalizeAccountAgentSessions<
  TAccount extends ActiveSmartAccount,
>(account: TAccount): TAccount;

export function patchAccountById<TAccount extends ActiveSmartAccount>(
  state: StoredAccountsStateShape<TAccount>,
  contractId: string,
  patch: Partial<TAccount> | ((prev: TAccount) => TAccount)
): StoredAccountsStateShape<TAccount>;

export function removeAgentSessionByRule<TAccount extends ActiveSmartAccount>(
  state: StoredAccountsStateShape<TAccount>,
  ruleId: number,
  contractId?: string
): StoredAccountsStateShape<TAccount>;

export function extractRuleIdFromReturnValue(val: unknown): number | null;

export function findMlDsaRuleIdByKeyHash(
  rules: SmartAccountRule[] | null | undefined,
  expectedKeyHashHex: string
): number | null;

export function shouldClearMlDsaForRemovedRule(
  account: ActiveSmartAccount | null | undefined,
  ruleId: number,
  ruleFromSummary: SmartAccountRule | null | undefined
): boolean;

export function clearRemovedRuleFromAccount<
  TAccount extends ActiveSmartAccount,
>(
  account: TAccount,
  ruleId: number,
  ruleFromSummary: SmartAccountRule | null | undefined
): TAccount;

export function confirmRuleAbsentOnChain(
  params: ConfirmRuleAbsentParams
): Promise<boolean>;

export function isBalanceUnavailable(
  balance: Pick<SacBalance, "available" | "readError"> | null | undefined
): boolean;

export function classifyBalanceDisplay(
  balance:
    | Pick<SacBalance, "amount" | "available" | "readError">
    | null
    | undefined
): BalanceDisplayState;
