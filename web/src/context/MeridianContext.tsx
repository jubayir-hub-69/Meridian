/**
 * Meridian Phase 4 — Shared Live State Context (`MeridianProvider` & `useMeridian`)
 *
 * Live Stellar Testnet State:
 * - Holds the active Stellar Testnet Smart Account (Passkey, Ed25519 Testnet Session,
 *   or read-only Account Inspector), persisted in browser `localStorage` (`meridian_testnet_accounts_v2`).
 * - Fetches live `/api/health`, `/api/proof`, and `/api/account/:id/summary` directly from Stellar Testnet.
 * - Tracks every real Stellar Testnet tx hash executed in this browser tab session (`sessionStorage`)
 *   and per saved account (`localStorage`).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Buffer } from "buffer";
import { Keypair, StrKey, hash, type xdr } from "@stellar/stellar-sdk";
import {
  fetchAccountSummary,
  fetchHealth,
  fetchProofManifest,
  fundAccountFaucet,
  type AccountSummaryData,
  type FaucetFundAccountResponse,
  type HealthData,
  type ProofManifestData,
} from "../lib/api";
import {
  STELLAR_TESTNET_DEFAULTS,
  bytesToHex,
  connectPasskeySmartAccount,
  contractsFromHealth,
  contractsFromProof,
  deployPasskeySmartAccount,
  deploySmartAccountGasless,
  disconnectPasskeyKit,
  hexToBytes,
  invokeFromSmartAccount,
  txExplorerUrl,
  type MeridianContracts,
  type MlDsaKeypairHex,
  type SmartAccountInvokeResult,
} from "../lib/stellar";

const LEGACY_ACCOUNT_STORAGE_KEY = "meridian_testnet_account_v1";
const ACCOUNTS_STORAGE_KEY = "meridian_testnet_accounts_v2";
const SESSION_TXS_STORAGE_KEY = "meridian_testnet_session_txs_v1";
const BROWSER_SESSION_ID_KEY = "meridian_browser_session_id_v1";

/**
 * Per-browser-tab session ID persisted in `sessionStorage` so page reloads or direct
 * URL navigations inside the same tab preserve Current Session Transactions without
 * leaking transactions across separate browser sessions.
 */
function resolveBrowserSessionId(): string {
  const generated = `sess_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  if (typeof window === "undefined") return generated;
  try {
    const existing = window.sessionStorage.getItem(BROWSER_SESSION_ID_KEY);
    if (existing && existing.startsWith("sess_")) {
      return existing;
    }
    window.sessionStorage.setItem(BROWSER_SESSION_ID_KEY, generated);
    return generated;
  } catch {
    return generated;
  }
}

const CURRENT_SESSION_ID = resolveBrowserSessionId();

interface StoredAccountsState {
  activeAccountId: string | null;
  accounts: ActiveSmartAccount[];
}

/** Verified Phase 1 & Phase 2 live Stellar Testnet baseline Smart Accounts for read-only inspection */
export const VERIFIED_BASELINE_ACCOUNTS = [
  {
    id: "CBXIY7BLICWFHZHPDZR7O6UHYM5RS67TTDA2U74TUJLDTPTQPSWIS32P",
    label: "Phase 2 Baseline (Invoices + XOXNO + Swap)",
  },
  {
    id: "CDORIYOAIPZIN5NCKCXQQ7SI7PGKKBYHFLF4KHT2O4YIMBPA62PMSPY6",
    label: "Phase 1 Baseline (ML-DSA-65 + Agent Policy)",
  },
] as const;

export type AccountMode = "ed25519" | "passkey" | "inspect";

export type SessionTxCategory =
  | "account"
  | "faucet"
  | "invoice"
  | "yield"
  | "swap"
  | "agent"
  | "x402"
  | "recovery";

export const ACCOUNT_BACKUP_SCHEMA = "meridian.testnet.account-backup.v1" as const;

export interface AgentSessionState {
  secret: string;
  publicKey: string;
  ruleId: number;
  merchantAddress: string;
  maxPerTxUsdc: string;
  dailyLimitUsdc: string;
  validUntilLedger?: number;
}

export type LocalAgentSession = AgentSessionState;

export interface ActiveSmartAccount {
  contractId: string;
  mode: AccountMode;
  label: string;
  ownerSecret?: string;
  ownerPublicKey?: string;
  passkeyCredentialId?: string;
  mldsaKeypair?: MlDsaKeypairHex;
  mldsaRuleId?: number;
  agentSession?: AgentSessionState;
  agentSessionsByRule?: Record<number, LocalAgentSession>;
  createdAt: string;
  deployTxHash?: string;
}

export type StoredSmartAccount = ActiveSmartAccount;

export interface AccountBackupPayload {
  schema: typeof ACCOUNT_BACKUP_SCHEMA;
  version: 1;
  network: "testnet";
  exportedAt: string;
  warning: string;
  account: {
    label: string;
    contractId: string;
    mode: AccountMode;
    ownerKeypair?: {
      publicKey: string;
      secret: string;
    };
    passkeyCredentialId?: string;
    mldsaKeypair?: MlDsaKeypairHex;
    mldsaRuleId?: number;
    agentSession?: LocalAgentSession;
    agentSessionsByRule?: Record<number, LocalAgentSession>;
    createdAt: string;
    deployTxHash?: string;
  };
}

export interface SessionTxRecord {
  id: string;
  hash: string;
  explorerUrl: string;
  label: string;
  category: SessionTxCategory;
  accountId?: string;
  sessionId: string;
  step?: string;
  ledger?: number;
  sponsorMode?: string;
  timestamp: string;
}

export interface ExecuteSmartAccountCallParams {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  ruleId?: number;
  signerType?: "ed25519" | "mldsa" | "passkey";
  mldsaKeypairOverride?: MlDsaKeypairHex;
  txLabel: string;
  txCategory: SessionTxCategory;
  step?: string;
  simulateOnly?: boolean;
  cpuLeeway?: number;
  skipSummaryRefresh?: boolean;
  skipRecordTx?: boolean;
}

export interface GlobalNotice {
  tone: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  txHash?: string;
  explorerUrl?: string;
}

export interface MeridianContextValue {
  contracts: MeridianContracts;
  health: HealthData | null;
  healthLedger: number | null;
  healthLoading: boolean;
  healthError: string | null;
  proof: ProofManifestData | null;
  currentSessionId: string;
  savedAccounts: ActiveSmartAccount[];
  activeAccountId: string | null;
  activeAccount: ActiveSmartAccount | null;
  canSign: boolean;
  summary: AccountSummaryData | null;
  summaryLedger: number | null;
  summaryLoading: boolean;
  summaryError: string | null;
  sessionTxs: SessionTxRecord[];
  accountTxs: SessionTxRecord[];
  currentSessionTxs: SessionTxRecord[];
  accountActionBusy: boolean;
  globalNotice: GlobalNotice | null;
  pushGlobalNotice: (notice: GlobalNotice) => void;
  dismissGlobalNotice: () => void;
  refreshHealth: () => Promise<HealthData | null>;
  refreshSummary: (contractIdOverride?: string) => Promise<AccountSummaryData | null>;
  refreshSummaryAfterTx: (
    contractIdOverride?: string,
    expectedMinLedger?: number
  ) => Promise<AccountSummaryData | null>;
  verifyRuleRemovedOnChain: (
    ruleId: number,
    contractIdOverride?: string
  ) => Promise<boolean>;
  createFreshAccount: (options?: {
    fundUsdc?: string;
    label?: string;
  }) => Promise<{
    account: ActiveSmartAccount;
    deployTxHash: string;
    fundResult?: FaucetFundAccountResponse;
  }>;
  createPasskeyAccount: (
    userName?: string,
    options?: { fundUsdc?: string }
  ) => Promise<{
    account: ActiveSmartAccount;
    deployTxHash: string;
    fundResult?: FaucetFundAccountResponse;
    fundWarning?: string;
  }>;
  connectPasskeyAccount: () => Promise<ActiveSmartAccount | null>;
  inspectAccount: (contractId: string, label?: string) => void;
  switchAccount: (contractId: string) => void;
  removeAccount: (contractId: string) => void;
  clearReadOnlyAccounts: () => void;
  setActiveAccount: (account: ActiveSmartAccount | null) => void;
  resetAccount: (clearTxs?: boolean) => void;
  updateActiveAccount: (
    patch:
      | Partial<ActiveSmartAccount>
      | ((prev: ActiveSmartAccount) => ActiveSmartAccount)
  ) => void;
  getAgentSessionForRule: (
    ruleId: number,
    contractId?: string
  ) => LocalAgentSession | null;
  removeAgentSessionForRule: (ruleId: number, contractId?: string) => void;
  exportAccountBackupJson: (contractId?: string) => string;
  importAccountBackupJson: (rawJson: string) => StoredSmartAccount;
  recordSessionTx: (
    tx: Omit<SessionTxRecord, "id" | "timestamp" | "explorerUrl" | "sessionId"> & {
      explorerUrl?: string;
      accountId?: string;
    }
  ) => void;
  clearSessionTxs: () => void;
  fundActiveAccount: (usdcAmount?: string) => Promise<FaucetFundAccountResponse>;
  executeSmartAccountCall: (
    params: ExecuteSmartAccountCallParams
  ) => Promise<SmartAccountInvokeResult>;
}

const MeridianContext = createContext<MeridianContextValue | null>(null);

function isValidLocalAgentSessionObject(val: unknown): val is LocalAgentSession {
  if (!val || typeof val !== "object") return false;
  const s = val as Partial<LocalAgentSession>;
  return (
    typeof s.secret === "string" &&
    typeof s.publicKey === "string" &&
    typeof s.ruleId === "number" &&
    Number.isInteger(s.ruleId) &&
    s.ruleId >= 0
  );
}

function pickLatestAgentSession(
  byRule: Record<number, LocalAgentSession>
): LocalAgentSession | undefined {
  const ruleIds = Object.keys(byRule)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => b - a);
  return ruleIds.length > 0 ? byRule[ruleIds[0]] : undefined;
}

function normalizeAccountAgentSessions(
  account: ActiveSmartAccount
): ActiveSmartAccount {
  const byRule: Record<number, LocalAgentSession> = {};

  if (account.agentSessionsByRule && typeof account.agentSessionsByRule === "object") {
    for (const [rawKey, entry] of Object.entries(account.agentSessionsByRule)) {
      const parsedKey = Number.parseInt(rawKey, 10);
      if (
        Number.isInteger(parsedKey) &&
        parsedKey >= 0 &&
        isValidLocalAgentSessionObject(entry)
      ) {
        const normalizedEntry: LocalAgentSession = { ...entry, ruleId: entry.ruleId };
        byRule[normalizedEntry.ruleId] = normalizedEntry;
      }
    }
  }

  let activeSession = isValidLocalAgentSessionObject(account.agentSession)
    ? account.agentSession
    : undefined;

  if (activeSession) {
    byRule[activeSession.ruleId] = activeSession;
  } else {
    activeSession = pickLatestAgentSession(byRule);
  }

  const hasMapEntries = Object.keys(byRule).length > 0;
  return {
    ...account,
    agentSession: activeSession,
    agentSessionsByRule: hasMapEntries ? byRule : undefined,
  };
}

function validateBackupAgentSession(
  raw: unknown,
  fieldName: string,
  expectedRuleId?: number
): LocalAgentSession {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid backup: "${fieldName}" must be an object.`);
  }
  const obj = raw as Record<string, unknown>;
  const ruleId = obj.ruleId;
  if (typeof ruleId !== "number" || !Number.isInteger(ruleId) || ruleId < 0) {
    throw new Error(`Invalid backup: "${fieldName}.ruleId" must be a non-negative integer.`);
  }
  if (expectedRuleId !== undefined && ruleId !== expectedRuleId) {
    throw new Error(
      `Invalid backup: "${fieldName}" key (${expectedRuleId}) does not match ruleId (${ruleId}).`
    );
  }
  const secret = typeof obj.secret === "string" ? obj.secret.trim() : "";
  if (!StrKey.isValidEd25519SecretSeed(secret)) {
    throw new Error(`Invalid backup: "${fieldName}.secret" is not a valid Ed25519 secret seed.`);
  }
  const derivedPub = Keypair.fromSecret(secret).publicKey();
  const publicKey =
    typeof obj.publicKey === "string" && obj.publicKey.trim()
      ? obj.publicKey.trim()
      : derivedPub;
  if (!StrKey.isValidEd25519PublicKey(publicKey) || publicKey !== derivedPub) {
    throw new Error(
      `Invalid backup: "${fieldName}.publicKey" does not match its Ed25519 secret seed.`
    );
  }
  const merchantAddress =
    typeof obj.merchantAddress === "string" ? obj.merchantAddress.trim() : "";
  if (
    merchantAddress &&
    !StrKey.isValidEd25519PublicKey(merchantAddress) &&
    !StrKey.isValidContract(merchantAddress)
  ) {
    throw new Error(
      `Invalid backup: "${fieldName}.merchantAddress" must be a valid Stellar G... or C... address.`
    );
  }
  const maxPerTxUsdc =
    typeof obj.maxPerTxUsdc === "string" ? obj.maxPerTxUsdc.trim() : "";
  const dailyLimitUsdc =
    typeof obj.dailyLimitUsdc === "string" ? obj.dailyLimitUsdc.trim() : "";
  if (!/^\d+(\.\d+)?$/.test(maxPerTxUsdc) || !/^\d+(\.\d+)?$/.test(dailyLimitUsdc)) {
    throw new Error(
      `Invalid backup: "${fieldName}" spending limits must be valid decimal strings.`
    );
  }
  let validUntilLedger: number | undefined;
  if (obj.validUntilLedger !== undefined && obj.validUntilLedger !== null) {
    if (
      typeof obj.validUntilLedger !== "number" ||
      !Number.isInteger(obj.validUntilLedger) ||
      obj.validUntilLedger < 0
    ) {
      throw new Error(
        `Invalid backup: "${fieldName}.validUntilLedger" must be a non-negative integer.`
      );
    }
    validUntilLedger = obj.validUntilLedger;
  }
  return {
    secret,
    publicKey,
    ruleId,
    merchantAddress,
    maxPerTxUsdc,
    dailyLimitUsdc,
    ...(validUntilLedger !== undefined ? { validUntilLedger } : {}),
  };
}

function validateBackupMlDsaKeypair(raw: unknown): MlDsaKeypairHex {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error('Invalid backup: "mldsaKeypair" must be an object.');
  }
  const obj = raw as Record<string, unknown>;
  const publicKeyHex =
    typeof obj.publicKeyHex === "string" ? obj.publicKeyHex.trim().toLowerCase() : "";
  const secretKeyHex =
    typeof obj.secretKeyHex === "string" ? obj.secretKeyHex.trim().toLowerCase() : "";
  const keyHashHex =
    typeof obj.keyHashHex === "string" ? obj.keyHashHex.trim().toLowerCase() : "";

  if (!/^[0-9a-f]{3904}$/.test(publicKeyHex)) {
    throw new Error(
      "Invalid backup: ML-DSA-65 publicKeyHex must be exactly 1,952 bytes (3,904 hex chars)."
    );
  }
  if (!/^[0-9a-f]{8064}$/.test(secretKeyHex)) {
    throw new Error(
      "Invalid backup: ML-DSA-65 secretKeyHex must be exactly 4,032 bytes (8,064 hex chars)."
    );
  }
  if (!/^[0-9a-f]{64}$/.test(keyHashHex)) {
    throw new Error(
      "Invalid backup: ML-DSA-65 keyHashHex must be a 32-byte SHA-256 hex digest (64 hex chars)."
    );
  }

  const computedHashHex = bytesToHex(hash(Buffer.from(hexToBytes(publicKeyHex))));
  if (computedHashHex !== keyHashHex) {
    throw new Error(
      "Invalid backup: ML-DSA-65 keyHashHex does not match sha256(publicKeyHex)."
    );
  }

  return {
    publicKeyHex,
    secretKeyHex,
    keyHashHex,
    publicKeyBytes: 1952,
    secretKeyBytes: 4032,
    signatureBytes: 3309,
  };
}

function isValidStoredAccount(val: unknown): val is ActiveSmartAccount {
  return Boolean(
    val &&
      typeof val === "object" &&
      typeof (val as ActiveSmartAccount).contractId === "string" &&
      (val as ActiveSmartAccount).contractId.startsWith("C")
  );
}

function writeStoredAccountsState(state: StoredAccountsState) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Non-fatal storage quota error
  }
}

function readStoredAccountsState(): StoredAccountsState {
  if (typeof window === "undefined") {
    return { activeAccountId: null, accounts: [] };
  }
  try {
    const rawV2 = window.localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<StoredAccountsState>;
      if (parsed && Array.isArray(parsed.accounts)) {
        const seen = new Set<string>();
        const accounts: ActiveSmartAccount[] = [];
        for (const item of parsed.accounts) {
          if (isValidStoredAccount(item) && !seen.has(item.contractId)) {
            seen.add(item.contractId);
            accounts.push(normalizeAccountAgentSessions(item));
          }
        }
        const activeAccountId =
          parsed.activeAccountId === null
            ? null
            : typeof parsed.activeAccountId === "string" &&
                seen.has(parsed.activeAccountId)
              ? parsed.activeAccountId
              : accounts[0]?.contractId ?? null;
        return { activeAccountId, accounts };
      }
    }
  } catch {
    // Fall through to legacy v1 migration
  }

  // Seamless migration from meridian_testnet_account_v1 -> meridian_testnet_accounts_v2
  try {
    const rawV1 = window.localStorage.getItem(LEGACY_ACCOUNT_STORAGE_KEY);
    if (rawV1) {
      const legacy = JSON.parse(rawV1) as unknown;
      if (isValidStoredAccount(legacy)) {
        const migrated: StoredAccountsState = {
          activeAccountId: legacy.contractId,
          accounts: [normalizeAccountAgentSessions(legacy)],
        };
        writeStoredAccountsState(migrated);
        return migrated;
      }
    }
  } catch {
    // Ignore malformed legacy entries
  }

  return { activeAccountId: null, accounts: [] };
}

function readStoredTxs(): SessionTxRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SESSION_TXS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Array<Partial<SessionTxRecord>>;
    if (Array.isArray(parsed)) {
      return parsed
        .filter(
          (t): t is SessionTxRecord =>
            Boolean(t && typeof t.hash === "string" && /^[0-9a-f]{64}$/i.test(t.hash))
        )
        .map((t) => ({
          ...t,
          // Historical localStorage records never match this tab's in-memory CURRENT_SESSION_ID
          sessionId:
            typeof t.sessionId === "string" && t.sessionId.length > 0
              ? t.sessionId
              : "legacy_session",
        }));
    }
  } catch {
    // Ignore malformed entries
  }
  return [];
}

export function MeridianProvider({ children }: { children: ReactNode }) {
  const [contracts, setContracts] = useState<MeridianContracts>(STELLAR_TESTNET_DEFAULTS);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [healthLedger, setHealthLedger] = useState<number | null>(null);
  const [healthLoading, setHealthLoading] = useState<boolean>(true);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [proof, setProof] = useState<ProofManifestData | null>(null);

  const [accountsState, setAccountsState] = useState<StoredAccountsState>(() =>
    readStoredAccountsState()
  );
  const savedAccounts = accountsState.accounts;
  const activeAccountId = accountsState.activeAccountId;
  const activeAccount = useMemo(
    () =>
      activeAccountId
        ? savedAccounts.find((a) => a.contractId === activeAccountId) ?? null
        : null,
    [savedAccounts, activeAccountId]
  );

  const activeAccountIdRef = useRef<string | null>(activeAccountId);
  activeAccountIdRef.current = activeAccountId;

  const savedAccountsRef = useRef<ActiveSmartAccount[]>(savedAccounts);
  savedAccountsRef.current = savedAccounts;

  // Per-account in-memory SWR cache (never cross-contaminates accounts; always refreshed live)
  const summaryCacheRef = useRef<
    Map<string, { data: AccountSummaryData; ledger: number | null }>
  >(new Map());

  const [summary, setSummary] = useState<AccountSummaryData | null>(null);
  const [summaryLedger, setSummaryLedger] = useState<number | null>(null);
  const [summaryLoading, setSummaryLoading] = useState<boolean>(Boolean(activeAccountId));
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [sessionTxs, setSessionTxs] = useState<SessionTxRecord[]>(() => readStoredTxs());
  const [accountActionBusy, setAccountActionBusy] = useState<boolean>(false);
  const [globalNotice, setGlobalNotice] = useState<GlobalNotice | null>(null);

  const pushGlobalNotice = useCallback((notice: GlobalNotice) => {
    setGlobalNotice(notice);
  }, []);

  const dismissGlobalNotice = useCallback(() => {
    setGlobalNotice(null);
  }, []);

  // Upsert account into savedAccounts and activate it (NEVER silently loses or displaces prior accounts)
  const persistAccount = useCallback((next: ActiveSmartAccount | null) => {
    setAccountsState((prev) => {
      if (!next) {
        const updated: StoredAccountsState = {
          activeAccountId: null,
          accounts: prev.accounts,
        };
        activeAccountIdRef.current = null;
        writeStoredAccountsState(updated);
        return updated;
      }

      const normalizedNext = normalizeAccountAgentSessions(next);
      const existingIdx = prev.accounts.findIndex(
        (a) => a.contractId === normalizedNext.contractId
      );
      let nextAccounts: ActiveSmartAccount[];
      if (existingIdx >= 0) {
        const existing = normalizeAccountAgentSessions(prev.accounts[existingIdx]);
        // Never downgrade a saved signing account to read-only inspect mode
        if (normalizedNext.mode === "inspect" && existing.mode !== "inspect") {
          nextAccounts = [...prev.accounts];
          nextAccounts[existingIdx] = existing;
        } else {
          const mergedByRule: Record<number, LocalAgentSession> = {
            ...(existing.agentSessionsByRule ?? {}),
            ...(normalizedNext.agentSessionsByRule ?? {}),
          };
          const merged = normalizeAccountAgentSessions({
            ...existing,
            ...normalizedNext,
            agentSessionsByRule:
              Object.keys(mergedByRule).length > 0 ? mergedByRule : undefined,
          });
          nextAccounts = [...prev.accounts];
          nextAccounts[existingIdx] = merged;
        }
      } else {
        nextAccounts = [...prev.accounts, normalizedNext];
      }

      const updated: StoredAccountsState = {
        activeAccountId: normalizedNext.contractId,
        accounts: nextAccounts,
      };
      activeAccountIdRef.current = normalizedNext.contractId;
      writeStoredAccountsState(updated);
      return updated;
    });
  }, []);

  const switchAccount = useCallback((contractId: string) => {
    const cleanId = contractId.trim();
    setAccountsState((prev) => {
      if (!prev.accounts.some((a) => a.contractId === cleanId)) {
        return prev;
      }
      const updated: StoredAccountsState = {
        activeAccountId: cleanId,
        accounts: prev.accounts,
      };
      activeAccountIdRef.current = cleanId;
      writeStoredAccountsState(updated);
      return updated;
    });
    const cached = summaryCacheRef.current.get(cleanId);
    if (cached) {
      setSummary(cached.data);
      setSummaryLedger(cached.ledger);
    } else {
      setSummary(null);
      setSummaryLedger(null);
    }
    setSummaryLoading(true);
    setSummaryError(null);
  }, []);

  const removeAccount = useCallback((contractId: string) => {
    const cleanId = contractId.trim();
    summaryCacheRef.current.delete(cleanId);
    setAccountsState((prev) => {
      const remaining = prev.accounts.filter((a) => a.contractId !== cleanId);
      const nextActiveId =
        prev.activeAccountId === cleanId
          ? remaining[0]?.contractId ?? null
          : prev.activeAccountId;
      const updated: StoredAccountsState = {
        activeAccountId: nextActiveId,
        accounts: remaining,
      };
      activeAccountIdRef.current = nextActiveId;
      writeStoredAccountsState(updated);
      return updated;
    });
  }, []);

  const clearReadOnlyAccounts = useCallback(() => {
    setAccountsState((prev) => {
      const remaining = prev.accounts.filter((a) => a.mode !== "inspect");
      const activeStillPresent =
        prev.activeAccountId &&
        remaining.some((a) => a.contractId === prev.activeAccountId);
      const nextActiveId = activeStillPresent
        ? prev.activeAccountId
        : remaining[0]?.contractId ?? null;
      const updated: StoredAccountsState = {
        activeAccountId: nextActiveId,
        accounts: remaining,
      };
      activeAccountIdRef.current = nextActiveId;
      writeStoredAccountsState(updated);
      return updated;
    });
  }, []);

  const recordSessionTx = useCallback(
    (
      tx: Omit<SessionTxRecord, "id" | "timestamp" | "explorerUrl" | "sessionId"> & {
        explorerUrl?: string;
        accountId?: string;
      }
    ) => {
      if (!tx.hash || !/^[0-9a-f]{64}$/i.test(tx.hash)) return;
      const resolvedAccountId =
        tx.accountId ?? activeAccountIdRef.current ?? undefined;
      const entry: SessionTxRecord = {
        id: `${tx.hash}-${Date.now()}`,
        hash: tx.hash,
        explorerUrl: tx.explorerUrl || txExplorerUrl(tx.hash),
        label: tx.label,
        category: tx.category,
        accountId: resolvedAccountId,
        sessionId: CURRENT_SESSION_ID,
        step: tx.step,
        ledger: tx.ledger,
        sponsorMode: tx.sponsorMode,
        timestamp: new Date().toISOString(),
      };
      setSessionTxs((prev) => {
        const deduped = prev.filter(
          (item) =>
            !(
              item.hash === entry.hash &&
              item.label === entry.label &&
              item.accountId === entry.accountId
            )
        );
        const next = [entry, ...deduped].slice(0, 100);
        if (typeof window !== "undefined") {
          try {
            window.localStorage.setItem(SESSION_TXS_STORAGE_KEY, JSON.stringify(next));
          } catch {
            // Non-fatal
          }
        }
        return next;
      });
    },
    []
  );

  const clearSessionTxs = useCallback(() => {
    setSessionTxs([]);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(SESSION_TXS_STORAGE_KEY);
      } catch {
        // Non-fatal
      }
    }
  }, []);

  const refreshHealth = useCallback(
    async (silent = false): Promise<HealthData | null> => {
      if (!silent) {
        setHealthLoading(true);
        setHealthError(null);
      }
      try {
        const res = await fetchHealth();
        setHealth(res.data);
        setHealthLedger(res.ledger ?? res.data.latestLedger ?? null);
        setContracts((prev) => contractsFromHealth(res.data, prev));
        setHealthError(null);
        return res.data;
      } catch (err) {
        if (!silent) {
          const msg =
            err instanceof Error
              ? err.message
              : "Unable to reach Meridian backend";
          setHealthError(msg);
        }
        return null;
      } finally {
        if (!silent) setHealthLoading(false);
      }
    },
    []
  );

  const refreshSummary = useCallback(
    async (contractIdOverride?: string): Promise<AccountSummaryData | null> => {
      const targetId = contractIdOverride ?? activeAccount?.contractId;
      if (!targetId) {
        setSummary(null);
        setSummaryLedger(null);
        setSummaryError(null);
        return null;
      }
      setSummaryLoading(true);
      setSummaryError(null);
      try {
        const res = await fetchAccountSummary(targetId);
        summaryCacheRef.current.set(targetId, {
          data: res.data,
          ledger: res.ledger ?? null,
        });
        // Avoid overwriting summary if user switched accounts while request was in-flight
        if (
          !contractIdOverride &&
          activeAccountIdRef.current &&
          activeAccountIdRef.current !== targetId
        ) {
          return res.data;
        }
        setSummary(res.data);
        setSummaryLedger(res.ledger ?? null);
        return res.data;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Failed to load on-chain account summary";
        setSummaryError(msg);
        return null;
      } finally {
        setSummaryLoading(false);
      }
    },
    [activeAccount?.contractId]
  );

  /**
   * Ledger-aware post-transaction balance, yield collateral, buffer & rules refresh.
   * Stellar Testnet RPC replicas can lag 1 ledger (~5s) behind a freshly settled tx,
   * so we poll cleanly until RPC reaches `expectedMinLedger` (or observed state changes
   * at/after `expectedMinLedger`) so header USDC and Grow Earning update before returning.
   */
  const refreshSummaryAfterTx = useCallback(
    async (
      contractIdOverride?: string,
      expectedMinLedger?: number
    ): Promise<AccountSummaryData | null> => {
      const targetId = contractIdOverride ?? activeAccountIdRef.current ?? undefined;
      if (!targetId) return null;

      const beforeCached = summaryCacheRef.current.get(targetId);
      const beforeUsdcRaw = beforeCached?.data?.balances?.USDC?.raw ?? null;
      const beforeEurcRaw = beforeCached?.data?.balances?.EURC?.raw ?? null;
      const beforeCollateralRaw =
        beforeCached?.data?.yield?.primary?.currentCollateral?.raw ?? null;
      const beforeBufferRaw =
        beforeCached?.data?.yield?.primary?.buffer?.raw ?? null;
      const beforeRulesCount =
        beforeCached?.data?.smartAccount?.rules?.length ?? null;
      const beforeLedger = beforeCached?.ledger ?? 0;

      const hasSettledOnRpc = (
        data: AccountSummaryData | null,
        fetchedLedger: number | null
      ) => {
        if (!data) return false;
        const ledgerBehindTx = Boolean(
          expectedMinLedger &&
            fetchedLedger !== null &&
            fetchedLedger < expectedMinLedger
        );
        if (ledgerBehindTx) {
          return false;
        }
        const usdcChanged =
          beforeUsdcRaw !== null && data.balances.USDC.raw !== beforeUsdcRaw;
        const eurcChanged =
          beforeEurcRaw !== null && data.balances.EURC.raw !== beforeEurcRaw;
        const collateralChanged =
          beforeCollateralRaw !== null &&
          (data.yield.primary?.currentCollateral?.raw ?? null) !==
            beforeCollateralRaw;
        const bufferChanged =
          beforeBufferRaw !== null &&
          (data.yield.primary?.buffer?.raw ?? null) !== beforeBufferRaw;
        const rulesChanged =
          beforeRulesCount !== null &&
          data.smartAccount.rules.length !== beforeRulesCount;

        if (
          usdcChanged ||
          eurcChanged ||
          collateralChanged ||
          bufferChanged ||
          rulesChanged
        ) {
          return true;
        }
        if (
          expectedMinLedger &&
          fetchedLedger !== null &&
          fetchedLedger >= expectedMinLedger
        ) {
          return true;
        }
        if (
          !expectedMinLedger &&
          fetchedLedger !== null &&
          beforeLedger > 0 &&
          fetchedLedger > beforeLedger
        ) {
          return true;
        }
        return false;
      };

      let latest = await refreshSummary(targetId);
      let latestLedger = summaryCacheRef.current.get(targetId)?.ledger ?? null;
      if (hasSettledOnRpc(latest, latestLedger)) {
        void refreshHealth(true);
        return latest;
      }

      // Await up to 2 quick polls so UI state (header USDC, Grow Earning/Reserve)
      // settles before the action's success toast appears.
      const inlineDelays = [1100, 1800];
      for (const delayMs of inlineDelays) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (activeAccountIdRef.current !== targetId) return latest;
        latest = await refreshSummary(targetId);
        latestLedger = summaryCacheRef.current.get(targetId)?.ledger ?? null;
        if (hasSettledOnRpc(latest, latestLedger)) {
          void refreshHealth(true);
          return latest;
        }
      }

      // Final non-blocking follow-up poll in case Testnet RPC replica lags >3s
      window.setTimeout(() => {
        if (activeAccountIdRef.current !== targetId) return;
        const cachedNow = summaryCacheRef.current.get(targetId);
        if (hasSettledOnRpc(cachedNow?.data ?? null, cachedNow?.ledger ?? null)) {
          return;
        }
        void refreshSummary(targetId);
        void refreshHealth(true);
      }, 3000);

      return latest;
    },
    [refreshHealth, refreshSummary]
  );

  /**
   * Live on-chain verification helper for transient relayer retries on `remove_context_rule`:
   * re-fetches live on-chain rules (with one short follow-up poll for 1-ledger RPC lag) and
   * returns `true` ONLY when the Smart Account is confirmed on-chain without `ruleId`.
   */
  const verifyRuleRemovedOnChain = useCallback(
    async (
      ruleId: number,
      contractIdOverride?: string
    ): Promise<boolean> => {
      const targetId = contractIdOverride ?? activeAccountIdRef.current ?? undefined;
      if (!targetId) return false;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const fresh = await refreshSummary(targetId);
        if (fresh?.smartAccount.isSmartAccount) {
          const stillPresent = fresh.smartAccount.rules.some((r) => r.id === ruleId);
          if (!stillPresent) {
            return true;
          }
        }
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      }
      return false;
    },
    [refreshSummary]
  );

  // Initial live load + 15-second live Testnet ledger polling (pauses cleanly when tab is hidden)
  useEffect(() => {
    let active = true;
    void refreshHealth(false);
    fetchProofManifest()
      .then((res) => {
        if (!active) return;
        setProof(res.data);
        setContracts((prev) => contractsFromProof(res.data, prev));
      })
      .catch(() => {
        // Non-fatal on boot; ProofPage fetches independently with error UI
      });

    const intervalId = window.setInterval(() => {
      if (active && typeof document !== "undefined" && !document.hidden) {
        void refreshHealth(true);
      }
    }, 15_000);

    const onVisibility = () => {
      if (active && !document.hidden) {
        void refreshHealth(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshHealth]);

  // Auto-load live on-chain summary whenever activeAccount changes
  useEffect(() => {
    if (activeAccount?.contractId) {
      const cached = summaryCacheRef.current.get(activeAccount.contractId);
      if (cached) {
        setSummary(cached.data);
        setSummaryLedger(cached.ledger);
      } else {
        setSummary(null);
        setSummaryLedger(null);
      }
      setSummaryLoading(true);
      void refreshSummary(activeAccount.contractId);
    } else {
      setSummary(null);
      setSummaryLedger(null);
      setSummaryLoading(false);
      setSummaryError(null);
    }
  }, [activeAccount?.contractId, refreshSummary]);

  const updateActiveAccount = useCallback(
    (
      patch:
        | Partial<ActiveSmartAccount>
        | ((prev: ActiveSmartAccount) => ActiveSmartAccount)
    ) => {
      setAccountsState((prev) => {
        if (!prev.activeAccountId) return prev;
        const idx = prev.accounts.findIndex(
          (a) => a.contractId === prev.activeAccountId
        );
        if (idx < 0) return prev;
        const current = normalizeAccountAgentSessions(prev.accounts[idx]);
        let next: ActiveSmartAccount;
        if (typeof patch === "function") {
          next = normalizeAccountAgentSessions(patch(current));
        } else {
          const hasExplicitMap = "agentSessionsByRule" in patch;
          const byRule: Record<number, LocalAgentSession> = hasExplicitMap
            ? { ...(patch.agentSessionsByRule ?? {}) }
            : { ...(current.agentSessionsByRule ?? {}) };
          if (patch.agentSession) {
            byRule[patch.agentSession.ruleId] = patch.agentSession;
          }
          const hasEntries = Object.keys(byRule).length > 0;
          const nextActiveSession =
            "agentSession" in patch
              ? patch.agentSession
              : hasExplicitMap
                ? current.agentSession && byRule[current.agentSession.ruleId]
                  ? byRule[current.agentSession.ruleId]
                  : pickLatestAgentSession(byRule)
                : current.agentSession;

          next = {
            ...current,
            ...patch,
            agentSession: nextActiveSession,
            agentSessionsByRule: hasEntries ? byRule : undefined,
          };
        }
        const nextAccounts = [...prev.accounts];
        nextAccounts[idx] = next;
        const updated: StoredAccountsState = {
          activeAccountId: next.contractId,
          accounts: nextAccounts,
        };
        writeStoredAccountsState(updated);
        return updated;
      });
    },
    []
  );

  const getAgentSessionForRule = useCallback(
    (ruleId: number, contractId?: string): LocalAgentSession | null => {
      if (!Number.isInteger(ruleId) || ruleId < 0) return null;
      const targetId = contractId ?? activeAccountIdRef.current;
      if (!targetId) return null;
      const acct = savedAccountsRef.current.find((a) => a.contractId === targetId);
      if (!acct) return null;
      const fromMap = acct.agentSessionsByRule?.[ruleId];
      if (fromMap) return fromMap;
      if (acct.agentSession && acct.agentSession.ruleId === ruleId) {
        return acct.agentSession;
      }
      return null;
    },
    []
  );

  const removeAgentSessionForRule = useCallback(
    (ruleId: number, contractId?: string) => {
      if (!Number.isInteger(ruleId) || ruleId < 0) return;
      setAccountsState((prev) => {
        const targetId = contractId ?? prev.activeAccountId;
        if (!targetId) return prev;
        const idx = prev.accounts.findIndex((a) => a.contractId === targetId);
        if (idx < 0) return prev;

        const current = normalizeAccountAgentSessions(prev.accounts[idx]);
        const nextByRule: Record<number, LocalAgentSession> = {
          ...(current.agentSessionsByRule ?? {}),
        };
        delete nextByRule[ruleId];

        const nextActiveSession =
          current.agentSession && current.agentSession.ruleId !== ruleId
            ? current.agentSession
            : pickLatestAgentSession(nextByRule);

        const hasEntries = Object.keys(nextByRule).length > 0;
        const nextAccount: ActiveSmartAccount = {
          ...current,
          agentSession: nextActiveSession,
          agentSessionsByRule: hasEntries ? nextByRule : undefined,
        };

        const nextAccounts = [...prev.accounts];
        nextAccounts[idx] = nextAccount;
        const updated: StoredAccountsState = {
          activeAccountId: prev.activeAccountId,
          accounts: nextAccounts,
        };
        writeStoredAccountsState(updated);
        return updated;
      });
    },
    []
  );

  const exportAccountBackupJson = useCallback((contractId?: string): string => {
    const targetId = contractId ?? activeAccountIdRef.current;
    if (!targetId) {
      throw new Error("No active account selected to export.");
    }
    const found = savedAccountsRef.current.find((a) => a.contractId === targetId);
    if (!found) {
      throw new Error(`Account ${targetId} was not found in saved accounts.`);
    }
    const normalized = normalizeAccountAgentSessions(found);

    let ownerKeypair: { publicKey: string; secret: string } | undefined;
    if (normalized.mode === "ed25519" && normalized.ownerSecret) {
      const publicKey =
        normalized.ownerPublicKey ||
        Keypair.fromSecret(normalized.ownerSecret).publicKey();
      ownerKeypair = {
        publicKey,
        secret: normalized.ownerSecret,
      };
    }

    const payload: AccountBackupPayload = {
      schema: ACCOUNT_BACKUP_SCHEMA,
      version: 1,
      network: "testnet",
      exportedAt: new Date().toISOString(),
      warning:
        "Stellar Testnet ONLY. Keep this file private — it contains Testnet signing keys.",
      account: {
        label: normalized.label,
        contractId: normalized.contractId,
        mode: normalized.mode,
        ...(ownerKeypair ? { ownerKeypair } : {}),
        ...(normalized.passkeyCredentialId
          ? { passkeyCredentialId: normalized.passkeyCredentialId }
          : {}),
        ...(normalized.mldsaKeypair ? { mldsaKeypair: normalized.mldsaKeypair } : {}),
        ...(normalized.mldsaRuleId !== undefined
          ? { mldsaRuleId: normalized.mldsaRuleId }
          : {}),
        ...(normalized.agentSession ? { agentSession: normalized.agentSession } : {}),
        ...(normalized.agentSessionsByRule
          ? { agentSessionsByRule: normalized.agentSessionsByRule }
          : {}),
        createdAt: normalized.createdAt,
        ...(normalized.deployTxHash ? { deployTxHash: normalized.deployTxHash } : {}),
      },
    };

    return JSON.stringify(payload, null, 2);
  }, []);

  const importAccountBackupJson = useCallback(
    (rawJson: string): StoredSmartAccount => {
      if (typeof rawJson !== "string" || !rawJson.trim()) {
        throw new Error("Backup file is empty.");
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        throw new Error("Invalid JSON file. Select a Meridian Testnet backup (.json).");
      }

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Invalid backup format: root value must be a JSON object.");
      }

      const root = parsed as Record<string, unknown>;
      if (root.network !== "testnet") {
        throw new Error(
          'Invalid backup network: only Stellar Testnet backups (network: "testnet") are supported.'
        );
      }
      if (root.schema !== ACCOUNT_BACKUP_SCHEMA || root.version !== 1) {
        throw new Error(
          `Unsupported backup schema or version (expected ${ACCOUNT_BACKUP_SCHEMA}, version 1).`
        );
      }
      if (!root.account || typeof root.account !== "object" || Array.isArray(root.account)) {
        throw new Error('Invalid backup format: missing "account" object.');
      }

      const acct = root.account as Record<string, unknown>;
      const contractId =
        typeof acct.contractId === "string" ? acct.contractId.trim().toUpperCase() : "";
      if (!StrKey.isValidContract(contractId)) {
        throw new Error(
          "Invalid backup: contractId must be a valid Stellar Smart Account (C...) address."
        );
      }

      const mode = acct.mode;
      if (mode !== "ed25519" && mode !== "passkey" && mode !== "inspect") {
        throw new Error(
          'Invalid backup: mode must be "ed25519", "passkey", or "inspect".'
        );
      }

      const rawLabel = typeof acct.label === "string" ? acct.label.trim() : "";
      const label =
        rawLabel.length > 0 ? rawLabel.slice(0, 120) : "Restored Testnet Account";

      let ownerSecret: string | undefined;
      let ownerPublicKey: string | undefined;
      if (acct.ownerKeypair !== undefined && acct.ownerKeypair !== null) {
        if (typeof acct.ownerKeypair !== "object" || Array.isArray(acct.ownerKeypair)) {
          throw new Error('Invalid backup: "ownerKeypair" must be an object.');
        }
        const kpObj = acct.ownerKeypair as Record<string, unknown>;
        const secret = typeof kpObj.secret === "string" ? kpObj.secret.trim() : "";
        if (!StrKey.isValidEd25519SecretSeed(secret)) {
          throw new Error(
            "Invalid backup: ownerKeypair.secret is not a valid Stellar Ed25519 secret seed."
          );
        }
        const derivedPub = Keypair.fromSecret(secret).publicKey();
        const pub =
          typeof kpObj.publicKey === "string" && kpObj.publicKey.trim()
            ? kpObj.publicKey.trim()
            : derivedPub;
        if (!StrKey.isValidEd25519PublicKey(pub) || pub !== derivedPub) {
          throw new Error(
            "Invalid backup: ownerKeypair.publicKey does not match ownerKeypair.secret."
          );
        }
        ownerSecret = secret;
        ownerPublicKey = pub;
      } else if (mode === "ed25519") {
        throw new Error(
          'Invalid backup: Ed25519 account backup is missing "ownerKeypair".'
        );
      }

      let passkeyCredentialId: string | undefined;
      if (acct.passkeyCredentialId !== undefined && acct.passkeyCredentialId !== null) {
        if (
          typeof acct.passkeyCredentialId !== "string" ||
          !acct.passkeyCredentialId.trim()
        ) {
          throw new Error(
            'Invalid backup: "passkeyCredentialId" must be a non-empty string.'
          );
        }
        passkeyCredentialId = acct.passkeyCredentialId.trim();
      }

      let mldsaKeypair: MlDsaKeypairHex | undefined;
      if (acct.mldsaKeypair !== undefined && acct.mldsaKeypair !== null) {
        mldsaKeypair = validateBackupMlDsaKeypair(acct.mldsaKeypair);
      }

      let mldsaRuleId: number | undefined;
      if (acct.mldsaRuleId !== undefined && acct.mldsaRuleId !== null) {
        if (
          typeof acct.mldsaRuleId !== "number" ||
          !Number.isInteger(acct.mldsaRuleId) ||
          acct.mldsaRuleId < 0
        ) {
          throw new Error('Invalid backup: "mldsaRuleId" must be a non-negative integer.');
        }
        mldsaRuleId = acct.mldsaRuleId;
      }

      const validatedByRule: Record<number, LocalAgentSession> = {};
      if (
        acct.agentSessionsByRule !== undefined &&
        acct.agentSessionsByRule !== null
      ) {
        if (
          typeof acct.agentSessionsByRule !== "object" ||
          Array.isArray(acct.agentSessionsByRule)
        ) {
          throw new Error('Invalid backup: "agentSessionsByRule" must be an object.');
        }
        for (const [key, entry] of Object.entries(
          acct.agentSessionsByRule as Record<string, unknown>
        )) {
          if (!/^\d+$/.test(key)) {
            throw new Error(
              `Invalid backup: agentSessionsByRule key "${key}" must be a non-negative integer.`
            );
          }
          const ruleKey = Number.parseInt(key, 10);
          const validEntry = validateBackupAgentSession(
            entry,
            `agentSessionsByRule[${key}]`,
            ruleKey
          );
          validatedByRule[validEntry.ruleId] = validEntry;
        }
      }

      let validatedActiveSession: LocalAgentSession | undefined;
      if (acct.agentSession !== undefined && acct.agentSession !== null) {
        validatedActiveSession = validateBackupAgentSession(
          acct.agentSession,
          "agentSession"
        );
        validatedByRule[validatedActiveSession.ruleId] = validatedActiveSession;
      } else {
        validatedActiveSession = pickLatestAgentSession(validatedByRule);
      }

      let deployTxHash: string | undefined;
      if (acct.deployTxHash !== undefined && acct.deployTxHash !== null) {
        if (
          typeof acct.deployTxHash !== "string" ||
          !/^[0-9a-f]{64}$/i.test(acct.deployTxHash.trim())
        ) {
          throw new Error(
            'Invalid backup: "deployTxHash" must be a 64-character hex transaction hash.'
          );
        }
        deployTxHash = acct.deployTxHash.trim().toLowerCase();
      }

      const createdAt =
        typeof acct.createdAt === "string" && !Number.isNaN(Date.parse(acct.createdAt))
          ? acct.createdAt
          : new Date().toISOString();

      const restored = normalizeAccountAgentSessions({
        contractId,
        mode,
        label,
        ...(ownerSecret ? { ownerSecret, ownerPublicKey } : {}),
        ...(passkeyCredentialId ? { passkeyCredentialId } : {}),
        ...(mldsaKeypair ? { mldsaKeypair } : {}),
        ...(mldsaRuleId !== undefined ? { mldsaRuleId } : {}),
        ...(validatedActiveSession ? { agentSession: validatedActiveSession } : {}),
        ...(Object.keys(validatedByRule).length > 0
          ? { agentSessionsByRule: validatedByRule }
          : {}),
        createdAt,
        ...(deployTxHash ? { deployTxHash } : {}),
      });

      persistAccount(restored);
      void refreshSummary(restored.contractId);
      return restored;
    },
    [persistAccount, refreshSummary]
  );

  const createFreshAccount = useCallback(
    async (options?: { fundUsdc?: string; label?: string }) => {
      setAccountActionBusy(true);
      try {
        const deployed = await deploySmartAccountGasless(contracts);
        recordSessionTx({
          hash: deployed.txHash,
          explorerUrl: deployed.explorerUrl,
          label: "Deploy Gasless Testnet Smart Account",
          category: "account",
          accountId: deployed.contractId,
          ledger: deployed.ledger,
          sponsorMode: deployed.sponsorMode,
        });

        const existingSessionCount = savedAccountsRef.current.filter(
          (a) => a.mode === "ed25519"
        ).length;
        const defaultLabel =
          existingSessionCount === 0
            ? "Testnet Session Account"
            : `Testnet Session Account #${existingSessionCount + 1}`;

        const nextAccount: ActiveSmartAccount = {
          contractId: deployed.contractId,
          mode: "ed25519",
          label: options?.label ?? defaultLabel,
          ownerSecret: deployed.ownerSecret,
          ownerPublicKey: deployed.ownerPublicKey,
          createdAt: new Date().toISOString(),
          deployTxHash: deployed.txHash,
        };
        persistAccount(nextAccount);

        let fundResult: FaucetFundAccountResponse | undefined;
        if (options?.fundUsdc) {
          fundResult = await fundAccountFaucet(deployed.contractId, options.fundUsdc);
          recordSessionTx({
            hash: fundResult.transferTx,
            explorerUrl: fundResult.explorerUrls.transfer,
            label: `Fund ${fundResult.usdcAmount} Circle Testnet USDC`,
            category: "faucet",
            accountId: deployed.contractId,
            ledger: fundResult.ledger,
          });
        }

        await refreshSummary(deployed.contractId);
        return {
          account: nextAccount,
          deployTxHash: deployed.txHash,
          fundResult,
        };
      } finally {
        setAccountActionBusy(false);
      }
    },
    [contracts, persistAccount, recordSessionTx, refreshSummary]
  );

  const createPasskeyAccount = useCallback(
    async (userName = "meridian-passkey", options?: { fundUsdc?: string }) => {
      setAccountActionBusy(true);
      try {
        const deployed = await deployPasskeySmartAccount(userName, contracts);
        recordSessionTx({
          hash: deployed.txHash,
          explorerUrl: deployed.explorerUrl,
          label: "Deploy WebAuthn Passkey Smart Account",
          category: "account",
          accountId: deployed.contractId,
          ledger: deployed.ledger,
          sponsorMode: "relayer",
        });

        const nextAccount: ActiveSmartAccount = {
          contractId: deployed.contractId,
          mode: "passkey",
          label: `Passkey (${userName})`,
          passkeyCredentialId: deployed.credentialId,
          createdAt: new Date().toISOString(),
          deployTxHash: deployed.txHash,
        };
        // Appends into savedAccounts so any previously funded accounts remain 1-click restorable
        persistAccount(nextAccount);

        const fundUsdc =
          options?.fundUsdc !== undefined ? options.fundUsdc : "15";
        let fundResult: FaucetFundAccountResponse | undefined;
        let fundWarning: string | undefined;

        if (fundUsdc) {
          try {
            fundResult = await fundAccountFaucet(deployed.contractId, fundUsdc);
            recordSessionTx({
              hash: fundResult.transferTx,
              explorerUrl: fundResult.explorerUrls.transfer,
              label: `Fund ${fundResult.usdcAmount} Circle Testnet USDC (Passkey Account)`,
              category: "faucet",
              accountId: deployed.contractId,
              ledger: fundResult.ledger,
            });
          } catch (err) {
            // Non-fatal: Passkey account is already deployed and saved
            fundWarning =
              err instanceof Error
                ? `Passkey account deployed, but automatic ${fundUsdc} USDC funding failed: ${err.message}`
                : `Passkey account deployed, but automatic ${fundUsdc} USDC funding did not complete. Use "+15 Real USDC" to retry.`;
          }
        }

        await refreshSummary(deployed.contractId);
        window.setTimeout(() => {
          void refreshSummary(deployed.contractId);
          void refreshHealth(true);
        }, 2200);

        return {
          account: nextAccount,
          deployTxHash: deployed.txHash,
          fundResult,
          fundWarning,
        };
      } finally {
        setAccountActionBusy(false);
      }
    },
    [contracts, persistAccount, recordSessionTx, refreshHealth, refreshSummary]
  );

  const connectPasskeyAccount = useCallback(async () => {
    setAccountActionBusy(true);
    try {
      const connected = await connectPasskeySmartAccount(contracts);
      if (!connected) return null;
      const existing = savedAccountsRef.current.find(
        (a) => a.contractId === connected.contractId
      );
      const nextAccount: ActiveSmartAccount = {
        ...existing,
        contractId: connected.contractId,
        mode: "passkey",
        label: existing?.label ?? "Connected Passkey Account",
        passkeyCredentialId: connected.credentialId,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
      persistAccount(nextAccount);
      await refreshSummary(connected.contractId);
      return nextAccount;
    } finally {
      setAccountActionBusy(false);
    }
  }, [contracts, persistAccount, refreshSummary]);

  const inspectAccount = useCallback(
    (contractId: string, label = "Verified Baseline (Read-Only)") => {
      const nextAccount: ActiveSmartAccount = {
        contractId: contractId.trim(),
        mode: "inspect",
        label,
        createdAt: new Date().toISOString(),
      };
      persistAccount(nextAccount);
    },
    [persistAccount]
  );

  const resetAccount = useCallback(
    (clearTxs = false) => {
      // Deselects active account while preserving savedAccounts so funded balances are never stranded,
      // and clears any cached SmartAccountKit WebAuthn session so "Use an existing passkey" re-prompts cleanly.
      void disconnectPasskeyKit(contracts);
      persistAccount(null);
      setSummary(null);
      setSummaryLedger(null);
      setSummaryError(null);
      if (clearTxs) clearSessionTxs();
    },
    [clearSessionTxs, contracts, persistAccount]
  );

  const fundActiveAccount = useCallback(
    async (usdcAmount = "15"): Promise<FaucetFundAccountResponse> => {
      if (!activeAccount?.contractId) {
        throw new Error("No active Smart Account selected.");
      }
      const targetId = activeAccount.contractId;
      setAccountActionBusy(true);
      try {
        const res = await fundAccountFaucet(targetId, usdcAmount);
        recordSessionTx({
          hash: res.transferTx,
          explorerUrl: res.explorerUrls.transfer,
          label: `Fund ${res.usdcAmount} Circle Testnet USDC`,
          category: "faucet",
          accountId: targetId,
          ledger: res.ledger,
        });
        await refreshSummaryAfterTx(targetId, res.ledger);
        return res;
      } finally {
        setAccountActionBusy(false);
      }
    },
    [activeAccount?.contractId, recordSessionTx, refreshSummaryAfterTx]
  );

  const executeSmartAccountCall = useCallback(
    async (
      params: ExecuteSmartAccountCallParams
    ): Promise<SmartAccountInvokeResult> => {
      if (!activeAccount) {
        throw new Error(
          "No Smart Account active. Create a gasless Testnet Smart Account first."
        );
      }
      if (activeAccount.mode === "inspect") {
        throw new Error(
          "Currently in Read-Only Inspection mode. Create or switch to a signing Testnet Smart Account to sign live transactions."
        );
      }

      const inferredSignerType =
        params.signerType ??
        (activeAccount.mode === "passkey" ? "passkey" : "ed25519");

      const result = await invokeFromSmartAccount({
        smartAccountId: activeAccount.contractId,
        contractId: params.contractId,
        method: params.method,
        args: params.args,
        ruleId: params.ruleId ?? 0,
        signerType: inferredSignerType,
        ownerSecret: activeAccount.ownerSecret,
        mldsaKeypair: params.mldsaKeypairOverride ?? activeAccount.mldsaKeypair,
        passkeyCredentialId: activeAccount.passkeyCredentialId,
        contracts,
        simulateOnly: params.simulateOnly,
        cpuLeeway: params.cpuLeeway,
      });

      if (!params.simulateOnly && result.ok && result.hash) {
        if (!params.skipRecordTx) {
          recordSessionTx({
            hash: result.hash,
            explorerUrl: result.explorerUrl,
            label: params.txLabel,
            category: params.txCategory,
            accountId: activeAccount.contractId,
            step: params.step,
            ledger: result.ledger,
            sponsorMode: result.sponsorMode,
          });
        }
        if (!params.skipSummaryRefresh) {
          await refreshSummaryAfterTx(activeAccount.contractId, result.ledger);
        }
      }

      return result;
    },
    [activeAccount, contracts, recordSessionTx, refreshSummaryAfterTx]
  );

  const canSign = Boolean(
    activeAccount &&
      (activeAccount.mode === "ed25519" || activeAccount.mode === "passkey")
  );

  const accountTxs = useMemo(() => {
    if (!activeAccount?.contractId) return [];
    return sessionTxs.filter((tx) => tx.accountId === activeAccount.contractId);
  }, [sessionTxs, activeAccount?.contractId]);

  const currentSessionTxs = useMemo(
    () => sessionTxs.filter((tx) => tx.sessionId === CURRENT_SESSION_ID),
    [sessionTxs]
  );

  const value = useMemo<MeridianContextValue>(
    () => ({
      contracts,
      health,
      healthLedger,
      healthLoading,
      healthError,
      proof,
      currentSessionId: CURRENT_SESSION_ID,
      savedAccounts,
      activeAccountId,
      activeAccount,
      canSign,
      summary,
      summaryLedger,
      summaryLoading,
      summaryError,
      sessionTxs,
      accountTxs,
      currentSessionTxs,
      accountActionBusy,
      globalNotice,
      pushGlobalNotice,
      dismissGlobalNotice,
      refreshHealth,
      refreshSummary,
      refreshSummaryAfterTx,
      verifyRuleRemovedOnChain,
      createFreshAccount,
      createPasskeyAccount,
      connectPasskeyAccount,
      inspectAccount,
      switchAccount,
      removeAccount,
      clearReadOnlyAccounts,
      setActiveAccount: persistAccount,
      resetAccount,
      updateActiveAccount,
      getAgentSessionForRule,
      removeAgentSessionForRule,
      exportAccountBackupJson,
      importAccountBackupJson,
      recordSessionTx,
      clearSessionTxs,
      fundActiveAccount,
      executeSmartAccountCall,
    }),
    [
      contracts,
      health,
      healthLedger,
      healthLoading,
      healthError,
      proof,
      savedAccounts,
      activeAccountId,
      activeAccount,
      canSign,
      summary,
      summaryLedger,
      summaryLoading,
      summaryError,
      sessionTxs,
      accountTxs,
      currentSessionTxs,
      accountActionBusy,
      globalNotice,
      pushGlobalNotice,
      dismissGlobalNotice,
      refreshHealth,
      refreshSummary,
      refreshSummaryAfterTx,
      verifyRuleRemovedOnChain,
      createFreshAccount,
      createPasskeyAccount,
      connectPasskeyAccount,
      inspectAccount,
      switchAccount,
      removeAccount,
      clearReadOnlyAccounts,
      persistAccount,
      resetAccount,
      updateActiveAccount,
      getAgentSessionForRule,
      removeAgentSessionForRule,
      exportAccountBackupJson,
      importAccountBackupJson,
      recordSessionTx,
      clearSessionTxs,
      fundActiveAccount,
      executeSmartAccountCall,
    ]
  );

  return (
    <MeridianContext.Provider value={value}>
      {children}
    </MeridianContext.Provider>
  );
}

export function useMeridian(): MeridianContextValue {
  const ctx = useContext(MeridianContext);
  if (!ctx) {
    throw new Error("useMeridian must be used inside a <MeridianProvider>");
  }
  return ctx;
}
