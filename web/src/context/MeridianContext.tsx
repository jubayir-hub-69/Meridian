/**
 * Meridian Phase 4 — Shared Live State Context (`MeridianProvider` & `useMeridian`)
 *
 * ZERO MOCKS:
 * - Holds the active Stellar Testnet Smart Account (Passkey, Ed25519 Testnet Session,
 *   or read-only Verified Baseline Inspector), persisted in browser `localStorage`.
 * - Fetches live `/api/health`, `/api/proof`, and `/api/account/:id/summary` directly from Stellar Testnet.
 * - Tracks every REAL Stellar Testnet tx hash executed in this browser session.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  invokeFromSmartAccount,
  txExplorerUrl,
  type MeridianContracts,
  type MlDsaKeypairHex,
  type SmartAccountInvokeResult,
  type VarialWalletStatus,
} from "../lib/stellar";

const ACCOUNT_STORAGE_KEY = "meridian_testnet_account_v1";
const SESSION_TXS_STORAGE_KEY = "meridian_testnet_session_txs_v1";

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
}

export interface MeridianContextValue {
  contracts: MeridianContracts;
  health: HealthData | null;
  healthLedger: number | null;
  healthLoading: boolean;
  healthError: string | null;
  proof: ProofManifestData | null;
  activeAccount: ActiveSmartAccount | null;
  canSign: boolean;
  summary: AccountSummaryData | null;
  summaryLedger: number | null;
  summaryLoading: boolean;
  summaryError: string | null;
  sessionTxs: SessionTxRecord[];
  varialWallet: VarialWalletStatus;
  accountActionBusy: boolean;
  refreshHealth: () => Promise<HealthData | null>;
  refreshSummary: (contractIdOverride?: string) => Promise<AccountSummaryData | null>;
  createFreshAccount: (options?: {
    fundUsdc?: string;
    label?: string;
  }) => Promise<{
    account: ActiveSmartAccount;
    deployTxHash: string;
    fundResult?: FaucetFundAccountResponse;
  }>;
  createPasskeyAccount: (userName?: string) => Promise<{
    account: ActiveSmartAccount;
    deployTxHash: string;
  }>;
  connectPasskeyAccount: () => Promise<ActiveSmartAccount | null>;
  inspectAccount: (contractId: string, label?: string) => void;
  setActiveAccount: (account: ActiveSmartAccount | null) => void;
  resetAccount: (clearTxs?: boolean) => void;
  updateActiveAccount: (
    patch:
      | Partial<ActiveSmartAccount>
      | ((prev: ActiveSmartAccount) => ActiveSmartAccount)
  ) => void;
  recordSessionTx: (
    tx: Omit<SessionTxRecord, "id" | "timestamp" | "explorerUrl"> & {
      explorerUrl?: string;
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

function readStoredAccount(): ActiveSmartAccount | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ACCOUNT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveSmartAccount;
    if (parsed && typeof parsed.contractId === "string" && parsed.contractId.startsWith("C")) {
      return parsed;
    }
  } catch {
    // Ignore malformed localStorage entries
  }
  return null;
}

function readStoredTxs(): SessionTxRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SESSION_TXS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SessionTxRecord[];
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (t) => t && typeof t.hash === "string" && /^[0-9a-f]{64}$/i.test(t.hash)
      );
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

  const [activeAccount, setActiveAccountState] = useState<ActiveSmartAccount | null>(() =>
    readStoredAccount()
  );
  const [summary, setSummary] = useState<AccountSummaryData | null>(null);
  const [summaryLedger, setSummaryLedger] = useState<number | null>(null);
  const [summaryLoading, setSummaryLoading] = useState<boolean>(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [sessionTxs, setSessionTxs] = useState<SessionTxRecord[]>(() => readStoredTxs());
  const [accountActionBusy, setAccountActionBusy] = useState<boolean>(false);
  const [varialWallet, setVarialWallet] = useState<VarialWalletStatus>({
    installed: false,
    connected: false,
    message: "Checking browser extension...",
  });

  // Persist active account safely to localStorage
  const persistAccount = useCallback((next: ActiveSmartAccount | null) => {
    setActiveAccountState(next);
    if (typeof window === "undefined") return;
    try {
      if (next) {
        window.localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(next));
      } else {
        window.localStorage.removeItem(ACCOUNT_STORAGE_KEY);
      }
    } catch {
      // Non-fatal storage quota error
    }
  }, []);

  const recordSessionTx = useCallback(
    (
      tx: Omit<SessionTxRecord, "id" | "timestamp" | "explorerUrl"> & {
        explorerUrl?: string;
      }
    ) => {
      if (!tx.hash || !/^[0-9a-f]{64}$/i.test(tx.hash)) return;
      const entry: SessionTxRecord = {
        id: `${tx.hash}-${Date.now()}`,
        hash: tx.hash,
        explorerUrl: tx.explorerUrl || txExplorerUrl(tx.hash),
        label: tx.label,
        category: tx.category,
        step: tx.step,
        ledger: tx.ledger,
        sponsorMode: tx.sponsorMode,
        timestamp: new Date().toISOString(),
      };
      setSessionTxs((prev) => {
        const deduped = prev.filter((item) => item.hash !== entry.hash || item.label !== entry.label);
        const next = [entry, ...deduped].slice(0, 60);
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
        setSummary(res.data);
        setSummaryLedger(res.ledger ?? null);
        return res.data;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to load on-chain account summary";
        setSummaryError(msg);
        return null;
      } finally {
        setSummaryLoading(false);
      }
    },
    [activeAccount?.contractId]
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
      void refreshSummary(activeAccount.contractId);
    } else {
      setSummary(null);
      setSummaryLedger(null);
      setSummaryError(null);
    }
  }, [activeAccount?.contractId, refreshSummary]);

  const updateActiveAccount = useCallback(
    (
      patch:
        | Partial<ActiveSmartAccount>
        | ((prev: ActiveSmartAccount) => ActiveSmartAccount)
    ) => {
      setActiveAccountState((prev) => {
        if (!prev) return prev;
        const next = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
        if (typeof window !== "undefined") {
          try {
            window.localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(next));
          } catch {
            // Non-fatal
          }
        }
        return next;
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
          label: "Deploy Gasless OpenZeppelin v0.8.0 Smart Account",
          category: "account",
          ledger: deployed.ledger,
          sponsorMode: deployed.sponsorMode,
        });

        const nextAccount: ActiveSmartAccount = {
          contractId: deployed.contractId,
          mode: "ed25519",
          label: options?.label ?? "Testnet Smart Account",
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
            label: `Fund ${fundResult.usdcAmount} REAL Circle USDC (Friendbot -> SDEX -> SAC)`,
            category: "faucet",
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
    async (userName = "meridian-passkey") => {
      setAccountActionBusy(true);
      try {
        const deployed = await deployPasskeySmartAccount(userName, contracts);
        recordSessionTx({
          hash: deployed.txHash,
          explorerUrl: deployed.explorerUrl,
          label: "Deploy WebAuthn Passkey Smart Account",
          category: "account",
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
        persistAccount(nextAccount);
        await refreshSummary(deployed.contractId);
        return { account: nextAccount, deployTxHash: deployed.txHash };
      } finally {
        setAccountActionBusy(false);
      }
    },
    [contracts, persistAccount, recordSessionTx, refreshSummary]
  );

  const connectPasskeyAccount = useCallback(async () => {
    setAccountActionBusy(true);
    try {
      const connected = await connectPasskeySmartAccount(contracts);
      if (!connected) return null;
      const nextAccount: ActiveSmartAccount = {
        contractId: connected.contractId,
        mode: "passkey",
        label: "Connected Passkey Smart Account",
        passkeyCredentialId: connected.credentialId,
        createdAt: new Date().toISOString(),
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
      persistAccount(null);
      setSummary(null);
      setSummaryLedger(null);
      setSummaryError(null);
      if (clearTxs) clearSessionTxs();
    },
    [clearSessionTxs, persistAccount]
  );

  const fundActiveAccount = useCallback(
    async (usdcAmount = "15"): Promise<FaucetFundAccountResponse> => {
      if (!activeAccount?.contractId) {
        throw new Error("No active Smart Account selected.");
      }
      setAccountActionBusy(true);
      try {
        const res = await fundAccountFaucet(activeAccount.contractId, usdcAmount);
        recordSessionTx({
          hash: res.transferTx,
          explorerUrl: res.explorerUrls.transfer,
          label: `Fund ${res.usdcAmount} REAL Circle USDC (Friendbot -> SDEX -> SAC)`,
          category: "faucet",
          ledger: res.ledger,
        });
        await refreshSummary(activeAccount.contractId);
        // Follow-up silent sync to absorb 1-ledger Testnet RPC replica lag
        window.setTimeout(() => {
          void refreshSummary(activeAccount.contractId);
          void refreshHealth(true);
        }, 2200);
        return res;
      } finally {
        setAccountActionBusy(false);
      }
    },
    [activeAccount?.contractId, recordSessionTx, refreshHealth, refreshSummary]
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
          "Currently in Read-Only Inspection mode. Create a fresh gasless Testnet Smart Account to sign live transactions."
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
        recordSessionTx({
          hash: result.hash,
          explorerUrl: result.explorerUrl,
          label: params.txLabel,
          category: params.txCategory,
          step: params.step,
          ledger: result.ledger,
          sponsorMode: result.sponsorMode,
        });
        if (!params.skipSummaryRefresh) {
          void refreshSummary(activeAccount.contractId);
          window.setTimeout(() => {
            void refreshSummary(activeAccount.contractId);
            void refreshHealth(true);
          }, 2200);
        }
      }

      return result;
    },
    [activeAccount, contracts, recordSessionTx, refreshHealth, refreshSummary]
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

  const value = useMemo<MeridianContextValue>(
    () => ({
      contracts,
      health,
      healthLedger,
      healthLoading,
      healthError,
      proof,
      activeAccount,
      canSign,
      summary,
      summaryLedger,
      summaryLoading,
      summaryError,
      sessionTxs,
      varialWallet,
      accountActionBusy,
      refreshHealth,
      refreshSummary,
      createFreshAccount,
      createPasskeyAccount,
      connectPasskeyAccount,
      inspectAccount,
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
      activeAccount,
      canSign,
      summary,
      summaryLedger,
      summaryLoading,
      summaryError,
      sessionTxs,
      varialWallet,
      accountActionBusy,
      refreshHealth,
      refreshSummary,
      createFreshAccount,
      createPasskeyAccount,
      connectPasskeyAccount,
      inspectAccount,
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
