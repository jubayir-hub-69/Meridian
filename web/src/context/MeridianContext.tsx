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
import type { xdr } from "@stellar/stellar-sdk";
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
  connectPasskeySmartAccount,
  connectVarialWallet,
  contractsFromHealth,
  contractsFromProof,
  deployPasskeySmartAccount,
  deploySmartAccountGasless,
  detectVarialWallet,
  disconnectPasskeyKit,
  invokeFromSmartAccount,
  txExplorerUrl,
  type MeridianContracts,
  type MlDsaKeypairHex,
  type SmartAccountInvokeResult,
  type VarialWalletStatus,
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

export interface AgentSessionState {
  secret: string;
  publicKey: string;
  ruleId: number;
  merchantAddress: string;
  maxPerTxUsdc: string;
  dailyLimitUsdc: string;
  validUntilLedger?: number;
}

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
  createdAt: string;
  deployTxHash?: string;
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
  varialWallet: VarialWalletStatus;
  accountActionBusy: boolean;
  refreshHealth: () => Promise<HealthData | null>;
  refreshSummary: (contractIdOverride?: string) => Promise<AccountSummaryData | null>;
  refreshSummaryAfterTx: (
    contractIdOverride?: string,
    expectedMinLedger?: number
  ) => Promise<AccountSummaryData | null>;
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
  connectVarial: () => Promise<VarialWalletStatus>;
}

const MeridianContext = createContext<MeridianContextValue | null>(null);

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
            accounts.push(item);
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
          accounts: [legacy],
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
  const [varialWallet, setVarialWallet] = useState<VarialWalletStatus>({
    installed: false,
    connected: false,
    message: "Checking browser extension...",
  });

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

      const existingIdx = prev.accounts.findIndex(
        (a) => a.contractId === next.contractId
      );
      let nextAccounts: ActiveSmartAccount[];
      if (existingIdx >= 0) {
        const existing = prev.accounts[existingIdx];
        // Never downgrade a saved signing account to read-only inspect mode
        const merged: ActiveSmartAccount =
          next.mode === "inspect" && existing.mode !== "inspect"
            ? existing
            : { ...existing, ...next };
        nextAccounts = [...prev.accounts];
        nextAccounts[existingIdx] = merged;
      } else {
        nextAccounts = [...prev.accounts, next];
      }

      const updated: StoredAccountsState = {
        activeAccountId: next.contractId,
        accounts: nextAccounts,
      };
      activeAccountIdRef.current = next.contractId;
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
   * Ledger-aware post-transaction balance & rules refresh.
   * Stellar Testnet RPC replicas can lag 1 ledger (~5s) behind a freshly settled tx,
   * so we fetch immediately and retry cleanly until either the balance changes or the
   * RPC ledger catches up to `expectedMinLedger`.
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
      const beforeLedger = beforeCached?.ledger ?? 0;

      const hasSettledOnRpc = (
        data: AccountSummaryData | null,
        fetchedLedger: number | null
      ) => {
        if (!data) return false;
        const usdcChanged =
          beforeUsdcRaw !== null && data.balances.USDC.raw !== beforeUsdcRaw;
        const eurcChanged =
          beforeEurcRaw !== null && data.balances.EURC.raw !== beforeEurcRaw;
        if (usdcChanged || eurcChanged) return true;
        if (
          expectedMinLedger &&
          fetchedLedger !== null &&
          fetchedLedger >= expectedMinLedger
        ) {
          return true;
        }
        if (fetchedLedger !== null && beforeLedger > 0 && fetchedLedger > beforeLedger) {
          return true;
        }
        return false;
      };

      const first = await refreshSummary(targetId);
      const firstLedger = summaryCacheRef.current.get(targetId)?.ledger ?? null;
      if (hasSettledOnRpc(first, firstLedger)) {
        void refreshHealth(true);
        return first;
      }

      // Non-blocking staged follow-up polls to absorb 1-2 ledger Testnet RPC replica lag
      const delays = [1800, 4200, 7000];
      delays.forEach((delayMs, idx) => {
        window.setTimeout(() => {
          if (activeAccountIdRef.current !== targetId) return;
          const latestCached = summaryCacheRef.current.get(targetId);
          if (idx > 0 && hasSettledOnRpc(latestCached?.data ?? null, latestCached?.ledger ?? null)) {
            return;
          }
          void refreshSummary(targetId);
          void refreshHealth(true);
        }, delayMs);
      });

      return first;
    },
    [refreshHealth, refreshSummary]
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
    detectVarialWallet()
      .then((status) => {
        if (active) setVarialWallet(status);
      })
      .catch(() => {
        // Ignore detection errors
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
        const current = prev.accounts[idx];
        const next =
          typeof patch === "function" ? patch(current) : { ...current, ...patch };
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
      // and clears any cached SmartAccountKit WebAuthn session so "Connect Existing Passkey" re-prompts cleanly.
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
          void refreshSummaryAfterTx(activeAccount.contractId, result.ledger);
        }
      }

      return result;
    },
    [activeAccount, contracts, recordSessionTx, refreshSummaryAfterTx]
  );

  const connectVarial = useCallback(async () => {
    const res = await connectVarialWallet();
    setVarialWallet(res);
    return res;
  }, []);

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
      varialWallet,
      accountActionBusy,
      refreshHealth,
      refreshSummary,
      refreshSummaryAfterTx,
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
      recordSessionTx,
      clearSessionTxs,
      fundActiveAccount,
      executeSmartAccountCall,
      connectVarial,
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
      varialWallet,
      accountActionBusy,
      refreshHealth,
      refreshSummary,
      refreshSummaryAfterTx,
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
      recordSessionTx,
      clearSessionTxs,
      fundActiveAccount,
      executeSmartAccountCall,
      connectVarial,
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
