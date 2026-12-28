import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Coins,
  Copy,
  Download,
  Fingerprint,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
} from "lucide-react";
import { createSupplierFaucet } from "../lib/api";
import {
  clearRemovedRuleFromAccount,
  extractRuleIdFromReturnValue,
  findMlDsaRuleIdByKeyHash,
  isActiveAccountMatch,
  isBalanceUnavailable,
  shouldClearMlDsaForRemovedRule,
} from "../lib/accountGuards";
import {
  MLDSA_CONTEXT,
  accountExplorerUrl,
  buildAddContextRuleTx,
  buildRemoveContextRuleCall,
  buildUsdcTransferCall,
  contractExplorerUrl,
  formatPasskeyError,
  fromStroops,
  generateMlDsa65Keypair,
  isWebAuthnCancelError,
  isWebAuthnSupported,
  toStroops,
  type MlDsaKeypairHex,
} from "../lib/stellar";
import { useMeridian } from "../context/MeridianContext";
import {
  ActionToast,
  AddressPill,
  Button,
  Card,
  DetailRow,
  Disclosure,
  EmptyState,
  Expander,
  PageHeader,
  Segmented,
  SkeletonRows,
  SmartAccountRequiredBanner,
  Spinner,
  StatusBadge,
  TxHashLink,
  cx,
  truncateMiddle,
  useCopy,
  type ActionNotice,
} from "../components/UiPrimitives";

function Step({
  number,
  title,
  description,
  done,
  active,
  last = false,
  children,
}: {
  number: number;
  title: string;
  description: ReactNode;
  done: boolean;
  active: boolean;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="relative flex gap-4">
      {!last ? (
        <span
          aria-hidden="true"
          className={cx(
            "absolute top-9 bottom-1 left-[15px] w-px transition-colors duration-500",
            done ? "bg-ok" : "bg-line"
          )}
        />
      ) : null}
      <span
        className={cx(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold transition-colors duration-300",
          done ? "bg-ok-soft text-ok" : active ? "bg-primary text-white" : "bg-sunken text-subtle"
        )}
      >
        {done ? <Check className="h-4 w-4 animate-pop" /> : number}
      </span>
      <div className={cx("min-w-0 flex-1", !last && "pb-7")}>
        <p className={cx("pt-1 text-sm font-semibold", active || done ? "text-ink" : "text-subtle")}>
          {title}
        </p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-subtle">{description}</p>
        {children}
      </div>
    </li>
  );
}

function ruleCategoryBadge(category: string) {
  switch (category) {
    case "pq_recovery":
      return (
        <StatusBadge variant="indigo" dot>
          ML-DSA-65 PQ Signer
        </StatusBadge>
      );
    case "agent_session":
      return (
        <StatusBadge variant="amber" dot>
          x402 Agent Session
        </StatusBadge>
      );
    case "passkey_owner":
      return (
        <StatusBadge variant="emerald" dot>
          Passkey Owner
        </StatusBadge>
      );
    case "owner_default":
      return (
        <StatusBadge variant="neutral" dot>
          Owner Default
        </StatusBadge>
      );
    default:
      return <StatusBadge variant="neutral">Scoped Rule</StatusBadge>;
  }
}

export function RecoveryPage() {
  const {
    contracts,
    activeAccount,
    canSign,
    summary,
    summaryLoading,
    accountActionBusy,
    createFreshAccount,
    createPasskeyAccount,
    connectPasskeyAccount,
    fundActiveAccount,
    updateAccountById,
    getAgentSessionForRule,
    removeAgentSessionForRule,
    exportAccountBackupJson,
    importAccountBackupJson,
    executeSmartAccountCall,
    refreshSummary,
    refreshSummaryAfterTx,
    verifyRuleRemovedOnChain,
    pushGlobalNotice,
    recordSessionTx,
  } = useMeridian();

  // Local fallback ML-DSA-65 keypair when generated before account creation
  const [ephemeralMlDsa, setEphemeralMlDsa] = useState<MlDsaKeypairHex | null>(
    null
  );
  // Safe key rotation state: candidate keypair held separately until on-chain registration succeeds
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState<boolean>(false);
  const [backupDownloadedBeforeRotate, setBackupDownloadedBeforeRotate] =
    useState<boolean>(false);
  const [pendingMldsaKeypair, setPendingMldsaKeypair] =
    useState<MlDsaKeypairHex | null>(null);
  const [previousRotatedRuleId, setPreviousRotatedRuleId] = useState<
    number | null
  >(null);

  const { copied, copy } = useCopy();
  const [openRuleId, setOpenRuleId] = useState<number | null>(null);
  const [confirmRemoveRuleId, setConfirmRemoveRuleId] = useState<number | null>(
    null
  );
  const [removingRuleId, setRemovingRuleId] = useState<number | null>(null);
  const [recentlyRemovedRuleIds, setRecentlyRemovedRuleIds] = useState<
    number[]
  >([]);

  // Registration & PQ transfer form state
  const [registeringPq, setRegisteringPq] = useState<boolean>(false);
  const [pqRecipient, setPqRecipient] = useState<string>("");
  const [pqAmountUsdc, setPqAmountUsdc] = useState<string>("0.25");
  const [creatingRecipient, setCreatingRecipient] = useState<boolean>(false);
  const [sendingPqTx, setSendingPqTx] = useState<boolean>(false);
  const [lastPqTransfer, setLastPqTransfer] = useState<{
    txHash: string;
    explorerUrl: string;
    recipient: string;
    amountUsdc: string;
    ruleId: number;
    sponsorMode: string;
  } | null>(null);

  // Passkey & rules filter state
  const [passkeyName, setPasskeyName] = useState<string>("meridian-owner");
  const [passkeyBusy, setPasskeyBusy] = useState<
    "create" | "connect" | "fund" | null
  >(null);
  const passkeyBusyRef = useRef<"create" | "connect" | "fund" | null>(null);
  passkeyBusyRef.current = passkeyBusy;
  const [passkeyStatus, setPasskeyStatus] = useState<string | null>(null);
  const [ruleView, setRuleView] = useState<"active" | "all">("active");

  // Backup & restore file input ref
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const noticeAccountRef = useRef<string | null>(
    activeAccount?.contractId ?? null
  );
  const activeAccountIdRef = useRef<string | null>(
    activeAccount?.contractId ?? null
  );
  activeAccountIdRef.current = activeAccount?.contractId ?? null;

  // Track which account owns an in-flight async operation so switching accounts
  // never leaves another account stuck busy or lets a late `finally` clear its spinner.
  const registeringAccountRef = useRef<string | null>(null);
  const removingRuleOpRef = useRef<{ accountId: string; ruleId: number } | null>(
    null
  );
  const sendingPqAccountRef = useRef<string | null>(null);

  const webAuthnSupported = useMemo(() => isWebAuthnSupported(), []);
  const mldsaKeypair = activeAccount?.mldsaKeypair ?? ephemeralMlDsa;

  // Always refresh live on-chain signer & policy statuses when entering /recovery,
  // and clear stale notices/receipts/rotation state whenever the user switches accounts.
  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      if (passkeyBusyRef.current === null) {
        setPasskeyStatus(null);
      }
      setEphemeralMlDsa(null);
      setLastPqTransfer(null);
      setRotateConfirmOpen(false);
      setBackupDownloadedBeforeRotate(false);
      setPendingMldsaKeypair(null);
      setPreviousRotatedRuleId(null);
      setOpenRuleId(null);
      setConfirmRemoveRuleId(null);
      setRemovingRuleId(
        removingRuleOpRef.current?.accountId === currId
          ? removingRuleOpRef.current.ruleId
          : null
      );
      setRegisteringPq(registeringAccountRef.current === currId);
      setSendingPqTx(sendingPqAccountRef.current === currId);
      setRecentlyRemovedRuleIds([]);
      noticeAccountRef.current = currId;
    }
    if (currId) {
      void refreshSummary(currId);
    }
  }, [activeAccount?.contractId, refreshSummary]);

  // Filter out rules just removed in this session to prevent 1-ledger RPC replica flicker
  const rules = useMemo(() => {
    const raw = summary?.smartAccount.rules ?? [];
    if (recentlyRemovedRuleIds.length === 0) return raw;
    const removed = new Set(recentlyRemovedRuleIds);
    return raw.filter((r) => !removed.has(r.id));
  }, [summary?.smartAccount.rules, recentlyRemovedRuleIds]);

  // Match local ML-DSA keypair against live on-chain rules to detect registered rule ID
  const matchedOnChainPqRule = useMemo(() => {
    if (!mldsaKeypair) return null;
    const expectedHash = mldsaKeypair.keyHashHex.toLowerCase();
    for (const rule of rules) {
      const hasMatch = rule.signers.some(
        (s) =>
          s.role === "pq_recovery" &&
          s.keyDataHex?.toLowerCase() === expectedHash
      );
      if (hasMatch) return rule;
    }
    return null;
  }, [rules, mldsaKeypair]);

  const onChainRuleForStoredId = useMemo(() => {
    if (activeAccount?.mldsaRuleId === undefined) return null;
    return rules.find((r) => r.id === activeAccount.mldsaRuleId) ?? null;
  }, [rules, activeAccount?.mldsaRuleId]);

  const effectiveMldsaRuleId =
    matchedOnChainPqRule?.id ??
    (summary
      ? onChainRuleForStoredId?.id ?? null
      : activeAccount?.mldsaRuleId ?? null);

  const isLocalKeyRegisteredOnChain = Boolean(
    matchedOnChainPqRule ||
      (activeAccount?.mldsaKeypair &&
        activeAccount?.mldsaRuleId !== undefined &&
        (!summary || Boolean(onChainRuleForStoredId)))
  );

  // Clear post-rotation removal banner and recently-removed IDs once live summary catches up
  useEffect(() => {
    if (!summary) return;
    const liveIds = new Set(summary.smartAccount.rules.map((r) => r.id));
    if (previousRotatedRuleId !== null && !liveIds.has(previousRotatedRuleId)) {
      setPreviousRotatedRuleId(null);
    }
    if (recentlyRemovedRuleIds.length > 0) {
      const stillPending = recentlyRemovedRuleIds.filter((id) =>
        liveIds.has(id)
      );
      if (stillPending.length !== recentlyRemovedRuleIds.length) {
        setRecentlyRemovedRuleIds(stillPending);
      }
    }
  }, [previousRotatedRuleId, recentlyRemovedRuleIds, summary]);

  const handleCreateAndFund = async () => {
    const capturedEphemeral = ephemeralMlDsa;
    setNotice(null);
    try {
      const { account, deployTxHash } = await createFreshAccount({
        fundUsdc: "15",
      });
      noticeAccountRef.current = account.contractId;
      if (capturedEphemeral) {
        updateAccountById(account.contractId, {
          mldsaKeypair: capturedEphemeral,
        });
        setEphemeralMlDsa(null);
      }
      setNotice({
        tone: "success",
        title: "Smart Account deployed & funded (15 USDC)",
        message: `Account ${account.contractId.slice(0, 8)}... is live on Stellar Testnet.`,
        txHash: deployTxHash,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Account creation failed",
        message:
          err instanceof Error
            ? err.message
            : "Unable to deploy and fund Smart Account.",
      });
    }
  };

  const handleDownloadBackup = (fromRotationWarning = false) => {
    setNotice(null);
    try {
      const json = exportAccountBackupJson();
      const shortId = activeAccount
        ? activeAccount.contractId.slice(0, 8).toLowerCase()
        : "account";
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `meridian-testnet-backup-${shortId}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      if (fromRotationWarning) {
        setBackupDownloadedBeforeRotate(true);
      }
      setNotice({
        tone: "success",
        title: "Testnet account backup downloaded",
        message: `Saved meridian-testnet-backup-${shortId}.json with your current Testnet keys.`,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Backup export failed",
        message:
          err instanceof Error
            ? err.message
            : "Unable to export Testnet account backup.",
      });
    }
  };

  const handleRestoreBackupFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setNotice(null);
    try {
      const raw = await file.text();
      const restored = importAccountBackupJson(raw);
      noticeAccountRef.current = restored.contractId;
      setRotateConfirmOpen(false);
      setPendingMldsaKeypair(null);
      setPreviousRotatedRuleId(null);
      setNotice({
        tone: "success",
        title: "Testnet account restored",
        message: `Loaded "${restored.label}" (${truncateMiddle(restored.contractId, 6, 4)}) and refreshed on-chain rules.`,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Could not restore backup",
        message:
          err instanceof Error
            ? err.message
            : "Select a valid Meridian Testnet JSON backup file.",
      });
    }
  };

  const handleRequestMlDsaKeygen = () => {
    setNotice(null);

    // Audit #1: Never overwrite an already-registered ML-DSA keypair without explicit confirmation.
    if (isLocalKeyRegisteredOnChain) {
      setBackupDownloadedBeforeRotate(false);
      setRotateConfirmOpen(true);
      return;
    }

    try {
      const kp = generateMlDsa65Keypair();
      setEphemeralMlDsa(kp);
      if (activeAccount) {
        updateAccountById(activeAccount.contractId, {
          mldsaKeypair: kp,
          mldsaRuleId: undefined,
        });
      }
      setLastPqTransfer(null);
      setNotice({
        tone: "info",
        title: "FIPS-204 ML-DSA-65 Keypair Generated in Browser",
        message: `Generated a 1,952-byte ML-DSA-65 public key and 32-byte sha256(pk) commitment (${kp.keyHashHex.slice(0, 14)}...) using @noble/post-quantum.`,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "ML-DSA-65 key generation failed",
        message:
          err instanceof Error ? err.message : "Unexpected cryptographic error.",
      });
    }
  };

  const handleConfirmGenerateCandidateKey = () => {
    setNotice(null);
    try {
      const kp = generateMlDsa65Keypair();
      // Hold the candidate key in local component state only;
      // activeAccount.mldsaKeypair and activeAccount.mldsaRuleId stay untouched until on-chain registration succeeds.
      setPendingMldsaKeypair(kp);
      setRotateConfirmOpen(false);
      setNotice({
        tone: "info",
        title: "Candidate ML-DSA-65 Key Ready to Register",
        message: `Your existing Rule #${effectiveMldsaRuleId ?? "?"} key is untouched. Register the new candidate (${kp.keyHashHex.slice(0, 12)}...) on-chain to switch over.`,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "ML-DSA-65 key generation failed",
        message:
          err instanceof Error ? err.message : "Unexpected cryptographic error.",
      });
    }
  };

  const handleRegisterPqRule = async (
    keypairOverride?: MlDsaKeypairHex,
    options?: { isRotation?: boolean; previousRuleId?: number | null }
  ) => {
    const targetKeypair = keypairOverride ?? mldsaKeypair;
    if (!activeAccount || !canSign || !targetKeypair) return;
    const targetAccountId = activeAccount.contractId;

    registeringAccountRef.current = targetAccountId;
    setRegisteringPq(true);
    setNotice(null);

    try {
      const call = buildAddContextRuleTx({
        mode: "mldsa",
        smartAccountId: targetAccountId,
        mldsaKeyHashHex: targetKeypair.keyHashHex,
        ruleName: "pq-recovery",
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: 0,
        txLabel: options?.isRotation
          ? "Rotate Protocol 30 ML-DSA-65 Post-Quantum Signer Rule"
          : "Register Protocol 30 ML-DSA-65 Post-Quantum Signer Rule",
        txCategory: "recovery",
        skipSummaryRefresh: true,
      });

      let assignedRuleId = extractRuleIdFromReturnValue(res.returnValue);
      let refreshedSummary = await refreshSummaryAfterTx(
        targetAccountId,
        res.ledger
      );
      const expected = targetKeypair.keyHashHex.toLowerCase();
      for (let attempt = 1; attempt <= 3 && assignedRuleId === null; attempt += 1) {
        assignedRuleId = findMlDsaRuleIdByKeyHash(
          refreshedSummary?.smartAccount.rules,
          expected
        );
        if (assignedRuleId !== null) {
          break;
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 1200));
          refreshedSummary = await refreshSummary(targetAccountId);
        }
      }

      // Persist ONLY to targetAccountId (never activeAccount) so switching accounts mid-flight
      // keeps A's recovery key on A and leaves B untouched. Never fabricate a rule ID if unresolved.
      updateAccountById(targetAccountId, {
        mldsaKeypair: targetKeypair,
        mldsaRuleId: assignedRuleId ?? undefined,
      });

      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setEphemeralMlDsa(null);

        if (options?.isRotation) {
          setPendingMldsaKeypair(null);
          setRotateConfirmOpen(false);
          setLastPqTransfer(null);
          if (
            options.previousRuleId !== null &&
            options.previousRuleId !== undefined &&
            options.previousRuleId !== assignedRuleId
          ) {
            setPreviousRotatedRuleId(options.previousRuleId);
          }
        }

        if (assignedRuleId !== null) {
          setNotice({
            tone: "success",
            title: options?.isRotation
              ? `New ML-DSA-65 Signer Active (Rule #${assignedRuleId})`
              : `ML-DSA-65 Post-Quantum Signer Registered (Rule #${assignedRuleId})`,
            message: options?.isRotation
              ? `Switched your active local ML-DSA-65 key to Rule #${assignedRuleId}. You can remove the previous rule on-chain if you no longer need it.`
              : `Attached Signer::External(MeridianMlDsaVerifier, sha256(pk)) alongside Rule #0 via gasless relayer. You can now authorize real Circle USDC transfers with ML-DSA-65.`,
            txHash: res.hash,
            explorerUrl: res.explorerUrl,
          });
        } else {
          setNotice({
            tone: "info",
            title: options?.isRotation
              ? "New ML-DSA-65 Signer Submitted (Awaiting Rule ID Confirmation)"
              : "ML-DSA-65 Signer Submitted (Awaiting Rule ID Confirmation)",
            message:
              "Transaction confirmed on-chain and your local ML-DSA-65 key was saved, but RPC has not returned the new rule ID yet. Click Refresh to detect the confirmed rule ID before signing.",
            txHash: res.hash,
            explorerUrl: res.explorerUrl,
          });
        }
      }
    } catch (err) {
      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setNotice({
          tone: "error",
          title: options?.isRotation
            ? "Failed to register new ML-DSA-65 key"
            : "Failed to register ML-DSA-65 signer",
          message:
            err instanceof Error
              ? err.message
              : "add_context_rule failed on-chain. Your existing key was not modified.",
        });
      }
    } finally {
      if (registeringAccountRef.current === targetAccountId) {
        registeringAccountRef.current = null;
      }
      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setRegisteringPq(false);
      }
    }
  };

  const handleRemoveRuleById = async (ruleId: number) => {
    if (!activeAccount || !canSign || ruleId === 0) return;
    const targetAccountId = activeAccount.contractId;
    const capturedAccount = activeAccount;
    const capturedEphemeral = ephemeralMlDsa;
    const ruleFromSummary =
      summary?.smartAccount.rules.find((r) => r.id === ruleId) ?? null;

    removingRuleOpRef.current = { accountId: targetAccountId, ruleId };
    setRemovingRuleId(ruleId);
    setNotice(null);

    const cleanupRemovedRuleLocally = () => {
      updateAccountById(targetAccountId, (prev) =>
        clearRemovedRuleFromAccount(prev, ruleId, ruleFromSummary)
      );

      if (getAgentSessionForRule(ruleId, targetAccountId)) {
        removeAgentSessionForRule(ruleId, targetAccountId);
      }

      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        const matchesActiveLocalMldsa =
          shouldClearMlDsaForRemovedRule(
            capturedAccount,
            ruleId,
            ruleFromSummary
          ) ||
          Boolean(
            capturedEphemeral &&
              ruleFromSummary?.signers.some(
                (s) =>
                  s.role === "pq_recovery" &&
                  s.keyDataHex?.toLowerCase() ===
                    capturedEphemeral.keyHashHex.toLowerCase()
              )
          );

        if (matchesActiveLocalMldsa) {
          setEphemeralMlDsa(null);
          setLastPqTransfer(null);
          setRotateConfirmOpen(false);
        }

        setPreviousRotatedRuleId((prev) => (prev === ruleId ? null : prev));
        setConfirmRemoveRuleId((prev) => (prev === ruleId ? null : prev));
        setOpenRuleId((prev) => (prev === ruleId ? null : prev));
        setRecentlyRemovedRuleIds((prev) =>
          prev.includes(ruleId) ? prev : [...prev, ruleId]
        );
      }
    };

    try {
      const call = buildRemoveContextRuleCall({
        smartAccountId: targetAccountId,
        contextRuleId: ruleId,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: 0,
        txLabel: `Remove Smart Account Rule #${ruleId}`,
        txCategory: "recovery",
        skipSummaryRefresh: true,
      });

      cleanupRemovedRuleLocally();
      await refreshSummaryAfterTx(targetAccountId, res.ledger);

      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setNotice({
          tone: "success",
          title: `Rule #${ruleId} removed on-chain`,
          message: `Removed Rule #${ruleId} from your smart account via Rule #0 and cleaned up any matching local key reference.`,
          txHash: res.hash,
          explorerUrl: res.explorerUrl,
        });
      }
    } catch (err) {
      // Only clear local ML-DSA / agent state if direct on-chain presence read
      // definitively returns `status: "absent"` (never on `"present"`, `"unknown"`, or timeout).
      const confirmedGone = await verifyRuleRemovedOnChain(
        ruleId,
        targetAccountId
      );
      if (confirmedGone) {
        cleanupRemovedRuleLocally();
        if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
          setNotice({
            tone: "success",
            title: `Rule #${ruleId} removed on-chain`,
            message: `Verified on-chain that Rule #${ruleId} is no longer present on your smart account and refreshed your rules.`,
          });
        }
      } else if (
        isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)
      ) {
        setNotice({
          tone: "error",
          title: `Failed to remove Rule #${ruleId}`,
          message:
            err instanceof Error
              ? err.message
              : "remove_context_rule failed on-chain.",
        });
      }
    } finally {
      if (
        removingRuleOpRef.current?.accountId === targetAccountId &&
        removingRuleOpRef.current?.ruleId === ruleId
      ) {
        removingRuleOpRef.current = null;
      }
      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setRemovingRuleId(null);
      }
    }
  };

  const handleCreateRecipient = async () => {
    const targetAccountId = activeAccount?.contractId ?? null;
    setCreatingRecipient(true);
    setNotice(null);
    try {
      const res = await createSupplierFaucet(false);
      if (res.trustlineTx) {
        recordSessionTx({
          hash: res.trustlineTx,
          explorerUrl: res.explorerUrls.trustline ?? undefined,
          label: "Provision Real Testnet USDC Recovery Recipient",
          category: "faucet",
          accountId: targetAccountId ?? undefined,
        });
      }
      if (activeAccountIdRef.current === targetAccountId) {
        setPqRecipient(res.publicKey);
        setNotice({
          tone: "success",
          title: "Real Testnet USDC Recipient Ready",
          message: `Created ${res.publicKey.slice(0, 8)}... with an official Circle Testnet USDC trustline for your ML-DSA-65 transfer.`,
          txHash: res.trustlineTx ?? res.friendbotTx ?? undefined,
        });
      }
    } catch (err) {
      if (activeAccountIdRef.current === targetAccountId) {
        setNotice({
          tone: "error",
          title: "Could not provision Testnet recipient",
          message:
            err instanceof Error
              ? err.message
              : "POST /api/faucet/create-supplier failed.",
        });
      }
    } finally {
      setCreatingRecipient(false);
    }
  };

function formatPqTransferError(
  err: unknown,
  context: { amountUsdc: string; availableUsdc?: string }
): { title: string; message: string; rawDetails?: string } {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.toLowerCase();

  if (
    /error\(contract,\s*#10\)/i.test(raw) ||
    lower.includes("insufficient balance") ||
    lower.includes("underfunded")
  ) {
    return {
      title: "Insufficient USDC balance",
      message: context.availableUsdc
        ? `Your Smart Account has ${context.availableUsdc} USDC available, which is less than ${context.amountUsdc} USDC. No funds moved.`
        : `Your Smart Account does not have enough USDC for a ${context.amountUsdc} USDC transfer. No funds moved.`,
      rawDetails: raw,
    };
  }

  if (
    /error\(contract,\s*#13\)/i.test(raw) ||
    lower.includes("trustline") ||
    lower.includes("no trust") ||
    lower.includes("accountnotfound") ||
    lower.includes("account not found")
  ) {
    return {
      title: "Recipient cannot receive Testnet USDC",
      message:
        'The recipient address needs an active Stellar Testnet account with an official Circle Testnet USDC trustline. Click "Create a test recipient" to provision one automatically.',
      rawDetails: raw,
    };
  }

  const pqCodeMatch = raw.match(/error\(contract,\s*#(300[1-9])\)/i);
  if (pqCodeMatch || lower.includes("ml_dsa_65")) {
    return {
      title: `ML-DSA-65 signature check failed${pqCodeMatch ? ` (#${pqCodeMatch[1]})` : ""}`,
      message:
        "The on-chain CAP-87 ML-DSA-65 verifier rejected the signature. Verify that this browser's key matches the registered post-quantum rule.",
      rawDetails: raw,
    };
  }

  const genericContractMatch = raw.match(/error\(contract,\s*#(\d+)\)/i);
  if (genericContractMatch || raw.includes("HostError") || raw.includes("diag(")) {
    return {
      title: genericContractMatch
        ? `ML-DSA-65 transfer rejected (#${genericContractMatch[1]})`
        : "ML-DSA-65 transfer rejected on-chain",
      message:
        "Stellar Testnet simulation rejected this post-quantum transfer. No USDC moved. Expand Technical details below to inspect the Soroban trace.",
      rawDetails: raw,
    };
  }

  return {
    title: "ML-DSA-65 transfer failed",
    message:
      raw.length > 220
        ? `${raw.slice(0, 220)}…`
        : raw || "Post-quantum authorized transfer failed.",
    rawDetails: raw.length > 220 ? raw : undefined,
  };
}

  const handleExecutePqTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !activeAccount ||
      !canSign ||
      !mldsaKeypair ||
      effectiveMldsaRuleId === null
    ) {
      return;
    }

    const target = pqRecipient.trim();
    if (
      !target ||
      (!StrKey.isValidEd25519PublicKey(target) &&
        !StrKey.isValidContract(target))
    ) {
      setNotice({
        tone: "error",
        title: "Valid recipient address required",
        message:
          'Enter a valid Stellar G... or C... address with a Circle USDC trustline, or click "Create a test recipient".',
      });
      return;
    }

    let stroops: bigint;
    try {
      stroops = toStroops(pqAmountUsdc, 7);
      if (stroops <= 0n) throw new Error("Amount must be greater than 0");
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invalid USDC amount",
        message:
          err instanceof Error ? err.message : "Enter a valid USDC amount.",
      });
      return;
    }

    const usdcBalance = summary?.balances.USDC;
    const usdcUnavailable = isBalanceUnavailable(usdcBalance);
    const availableUsdcRaw =
      usdcBalance && !usdcUnavailable ? BigInt(usdcBalance.raw) : null;
    if (availableUsdcRaw !== null && stroops > availableUsdcRaw) {
      setNotice({
        tone: "error",
        title: "Insufficient USDC balance",
        message: `You entered ${pqAmountUsdc.trim()} USDC, but your Smart Account currently holds ${Number(usdcBalance?.formatted ?? "0").toFixed(2)} USDC available. No funds moved.`,
      });
      return;
    }

    const targetAccountId = activeAccount.contractId;
    const targetRuleId = effectiveMldsaRuleId;
    const targetKeypair = mldsaKeypair;
    const capturedAmountUsdc = pqAmountUsdc.trim() || "0";
    const capturedAvailableUsdc =
      usdcBalance && !usdcUnavailable
        ? Number(usdcBalance.formatted).toFixed(2)
        : undefined;

    sendingPqAccountRef.current = targetAccountId;
    setSendingPqTx(true);
    setNotice(null);

    try {
      const call = buildUsdcTransferCall({
        from: targetAccountId,
        to: target,
        amountStroops: stroops,
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: targetRuleId,
        signerType: "mldsa",
        mldsaKeypairOverride: targetKeypair,
        cpuLeeway: 2_000_000,
        txLabel: `Post-Quantum ML-DSA-65 Transfer (${capturedAmountUsdc} Circle USDC)`,
        txCategory: "recovery",
      });

      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setLastPqTransfer({
          txHash: res.hash,
          explorerUrl: res.explorerUrl,
          recipient: target,
          amountUsdc: fromStroops(stroops, 7),
          ruleId: targetRuleId,
          sponsorMode: res.sponsorMode,
        });

        setNotice({
          tone: "success",
          title: "Post-Quantum Authorized Circle USDC Transfer Confirmed!",
          message: `Authorized exclusively by a 3,309-byte ML-DSA-65 signature (5,261-byte sigData incl. 1,952-byte public key; context "meridian-mldsa-v1") verified natively on Soroban Protocol 30 (CAP-87).`,
          txHash: res.hash,
          explorerUrl: res.explorerUrl,
        });
      }
    } catch (err) {
      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        const formatted = formatPqTransferError(err, {
          amountUsdc: capturedAmountUsdc,
          availableUsdc: capturedAvailableUsdc,
        });
        setNotice({
          tone: "error",
          title: formatted.title,
          message: formatted.message,
          rawDetails: formatted.rawDetails,
        });
      }
    } finally {
      if (sendingPqAccountRef.current === targetAccountId) {
        sendingPqAccountRef.current = null;
      }
      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setSendingPqTx(false);
      }
    }
  };

  const handleCreatePasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasskeyBusy("create");
    setPasskeyStatus(
      "Waiting for your browser/device Passkey creation prompt..."
    );
    setNotice(null);
    try {
      const { account, deployTxHash, fundResult, fundWarning } =
        await createPasskeyAccount(passkeyName.trim() || "meridian-owner");
      noticeAccountRef.current = account.contractId;
      pushGlobalNotice({
        tone: fundWarning ? "warning" : "success",
        title: fundWarning
          ? "Passkey Smart Account Deployed (Funding Pending)"
          : "Passkey Smart Account Deployed & Funded",
        message: fundWarning
          ? `Account ${account.contractId.slice(0, 8)}... is live. ${fundWarning}`
          : `Account ${account.contractId.slice(0, 8)}... deployed and funded with ${fundResult?.usdcAmount ?? "15"} Testnet USDC.`,
        txHash: deployTxHash,
      });
    } catch (err) {
      const cancelled = isWebAuthnCancelError(err);
      setNotice({
        tone: "warning",
        title: cancelled ? "Passkey cancelled" : "Passkey creation not completed",
        message: formatPasskeyError(
          err,
          "Passkey creation could not be completed in this browser."
        ),
      });
    } finally {
      setPasskeyStatus(null);
      setPasskeyBusy(null);
    }
  };

  const handleFundPasskeyAccount = async () => {
    const targetAccountId = activeAccount?.contractId ?? null;
    setPasskeyBusy("fund");
    setNotice(null);
    try {
      const res = await fundActiveAccount("15");
      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setNotice({
          tone: "success",
          title: `Funded ${res.usdcAmount} Testnet Circle USDC`,
          message: `Added ${res.usdcAmount} Circle Testnet USDC to your active Passkey Smart Account.`,
          txHash: res.transferTx,
          explorerUrl: res.explorerUrls.transfer,
        });
      }
    } catch (err) {
      if (isActiveAccountMatch(activeAccountIdRef.current, targetAccountId)) {
        setNotice({
          tone: "error",
          title: "Testnet USDC funding failed",
          message:
            err instanceof Error
              ? err.message
              : "Could not fund Passkey Smart Account via /api/faucet/fund-account.",
        });
      }
    } finally {
      setPasskeyBusy(null);
    }
  };

  const handleConnectPasskey = async () => {
    setPasskeyBusy("connect");
    setPasskeyStatus(
      "Waiting for your browser/device biometric or PIN Passkey verification..."
    );
    setNotice(null);
    try {
      const connected = await connectPasskeyAccount();
      if (connected) {
        noticeAccountRef.current = connected.contractId;
        // Emit via global toast host in Layout so account-switch effects or navigation cannot dismiss it
        pushGlobalNotice({
          tone: "success",
          title: "Passkey Verified & Connected",
          message: `Verified WebAuthn assertion and connected ${connected.contractId.slice(0, 8)}....`,
        });
      } else {
        setNotice({
          tone: "warning",
          title: "No Passkey selected",
          message:
            "No passkey was returned. Click 'Use an existing passkey' and choose a saved passkey, or create a new one first.",
        });
      }
    } catch (err) {
      const cancelled = isWebAuthnCancelError(err);
      setNotice({
        tone: cancelled ? "warning" : "error",
        title: cancelled ? "Passkey cancelled" : "Passkey verification failed",
        message: formatPasskeyError(err, "Could not verify Passkey."),
      });
    } finally {
      setPasskeyStatus(null);
      setPasskeyBusy(null);
    }
  };

  // Security invariant: NEVER hide active on-chain signers (including all active permanent PQ rules).
  // `activeRules` matches Overview's `activeContextRulesCount` exactly; only revoked/expired rules collapse.
  const { activeRules, inactiveRulesCount } = useMemo(() => {
    const visible = rules.filter((r) => r.active || r.policyStatusUnknown);
    return {
      activeRules: visible,
      inactiveRulesCount: Math.max(0, rules.length - visible.length),
    };
  }, [rules]);

  const displayedRules =
    ruleView === "all" || inactiveRulesCount === 0 ? rules : activeRules;

  const usdcBalanceUnavailable = isBalanceUnavailable(summary?.balances.USDC);
  const activeUsdcBalanceRaw = BigInt(summary?.balances.USDC.raw ?? "0");
  const showPasskeyTopUp = Boolean(
    activeAccount?.mode === "passkey" &&
      summary &&
      !usdcBalanceUnavailable &&
      activeUsdcBalanceRaw === 0n
  );

  const rule0 = useMemo(() => rules.find((r) => r.id === 0) ?? null, [rules]);
  const isRule0Passkey = Boolean(
    rule0
      ? rule0.category === "passkey_owner" ||
          rule0.signers.some((s) => s.role === "passkey")
      : activeAccount?.mode === "passkey"
  );
  const rule0SignerClause = isRule0Passkey
    ? "while Rule #0 remains Passkey (secp256r1)"
    : "while Rule #0 remains Ed25519";

  const step1Done = Boolean(mldsaKeypair);
  const step2Done = step1Done && isLocalKeyRegisteredOnChain;
  const step3Done = Boolean(lastPqTransfer);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Security"
        subtitle="Manage account signers, passkeys, and post-quantum recovery."
        badge={
          summary?.smartAccount.hasPqRecoverySigner ? (
            <StatusBadge variant="emerald" dot>
              ML-DSA-65 rule added
            </StatusBadge>
          ) : null
        }
        actions={
          activeAccount ? (
            <Button
              variant="outline"
              size="sm"
              loading={summaryLoading}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => void refreshSummary(activeAccount.contractId)}
            >
              Refresh
            </Button>
          ) : null
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="an ML-DSA-65 signer rule"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      <ActionToast notice={notice} onDismiss={() => setNotice(null)} />

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-7">
          <Card
            title="Post-quantum signer (ML-DSA-65)"
            subtitle={`Adds a second ML-DSA-65 signing rule alongside Rule #0 (not standalone quantum protection ${rule0SignerClause}).`}
          >
            <ol className="pt-1">
              <Step
                number={1}
                title="Create the key"
                description="Generated in your browser. It stays on this device."
                done={step1Done}
                active={!step1Done}
              >
                <Button
                  variant={mldsaKeypair ? "outline" : "primary"}
                  size="sm"
                  className="mt-3"
                  disabled={Boolean(pendingMldsaKeypair) || registeringPq}
                  icon={<KeyRound className="h-3.5 w-3.5" />}
                  onClick={handleRequestMlDsaKeygen}
                >
                  {mldsaKeypair ? "Make a new key" : "Create key"}
                </Button>

                {rotateConfirmOpen && isLocalKeyRegisteredOnChain ? (
                  <div
                    role="region"
                    aria-label="Confirm ML-DSA key rotation"
                    className="mt-3 animate-rise space-y-2.5 rounded-xl bg-warn-soft p-3.5 text-xs"
                  >
                    <p className="flex items-start gap-2 font-semibold text-ink">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                      <span>Rotate your registered ML-DSA-65 key?</span>
                    </p>
                    <p className="leading-relaxed text-muted">
                      Rule #{effectiveMldsaRuleId} is currently registered on-chain. Rotating creates
                      a new candidate key without touching your existing key until you register the
                      new one on-chain.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <Button
                        variant="outline"
                        size="sm"
                        icon={
                          backupDownloadedBeforeRotate ? (
                            <Check className="h-3.5 w-3.5 text-ok" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )
                        }
                        onClick={() => handleDownloadBackup(true)}
                      >
                        {backupDownloadedBeforeRotate
                          ? "Backup downloaded"
                          : "Download backup first"}
                      </Button>
                      <Button
                        size="sm"
                        icon={<KeyRound className="h-3.5 w-3.5" />}
                        onClick={handleConfirmGenerateCandidateKey}
                      >
                        Generate candidate key
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setRotateConfirmOpen(false)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}

                {pendingMldsaKeypair ? (
                  <div className="mt-3 animate-rise space-y-2.5 rounded-xl border border-line bg-sunken p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-ink">
                        New candidate key (not registered yet)
                      </span>
                      <StatusBadge variant="amber" dot>
                        Pending rotation
                      </StatusBadge>
                    </div>
                    <p className="leading-relaxed text-muted">
                      Your existing key on Rule #{effectiveMldsaRuleId} stays active and untouched
                      until registration succeeds on-chain.
                    </p>
                    <div className="flex items-start gap-2">
                      <p className="mono-num min-w-0 flex-1 break-all text-ink">
                        0x{pendingMldsaKeypair.keyHashHex}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        icon={
                          copied === "pendingKeyHash" ? (
                            <Check className="h-3.5 w-3.5 animate-pop text-ok" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )
                        }
                        onClick={() =>
                          void copy(
                            pendingMldsaKeypair.keyHashHex,
                            "pendingKeyHash"
                          )
                        }
                      >
                        {copied === "pendingKeyHash" ? "Copied" : "Copy"}
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <Button
                        size="sm"
                        loading={registeringPq}
                        disabled={!canSign}
                        onClick={() =>
                          void handleRegisterPqRule(pendingMldsaKeypair, {
                            isRotation: true,
                            previousRuleId: effectiveMldsaRuleId,
                          })
                        }
                      >
                        Register new key
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={registeringPq}
                        onClick={() => setPendingMldsaKeypair(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}

                {mldsaKeypair ? (
                  <details className="mt-3 animate-rise">
                    <summary className="text-[13px] font-medium text-muted hover:text-ink">
                      {pendingMldsaKeypair ? "Current active key details" : "Key details"}
                    </summary>
                    <div className="mt-2 space-y-2 rounded-xl bg-sunken p-3 text-xs">
                      <p className="text-subtle">
                        3,309-byte ML-DSA-65 signature (5,261-byte sigData incl. 1,952-byte public
                        key) · context “{new TextDecoder().decode(MLDSA_CONTEXT)}”
                      </p>
                      <div className="flex items-start gap-2">
                        <p className="mono-num min-w-0 flex-1 break-all text-ink">
                          0x{mldsaKeypair.keyHashHex}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          icon={
                            copied === "keyHash" ? (
                              <Check className="h-3.5 w-3.5 animate-pop text-ok" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                          onClick={() => void copy(mldsaKeypair.keyHashHex, "keyHash")}
                        >
                          {copied === "keyHash" ? "Copied" : "Copy"}
                        </Button>
                      </div>
                      <p className="text-subtle">sha256 of the public key, stored on-chain.</p>
                      <details>
                        <summary className="font-medium text-muted">Full public key</summary>
                        <pre className="meridian-scroll mt-2 max-h-32 overflow-auto break-all whitespace-pre-wrap text-[11px] text-muted">
                          {mldsaKeypair.publicKeyHex}
                        </pre>
                      </details>
                    </div>
                  </details>
                ) : null}
              </Step>

              <Step
                number={2}
                title="Register the key"
                description={
                  step2Done
                    ? `Registered on Rule #${effectiveMldsaRuleId} (Default, no-expiry recovery rule) alongside Rule #0.`
                    : "Adds a Default (full-access, no-expiry) CAP-87 ML-DSA-65 recovery rule via Rule #0. No fee."
                }
                done={step2Done}
                active={step1Done && !step2Done}
              >
                {!step2Done ? (
                  <Button
                    size="sm"
                    className="mt-3"
                    loading={registeringPq}
                    disabled={!canSign || !mldsaKeypair}
                    onClick={() => void handleRegisterPqRule()}
                  >
                    Register key
                  </Button>
                ) : null}

                {previousRotatedRuleId !== null &&
                previousRotatedRuleId !== effectiveMldsaRuleId ? (
                  <div className="mt-3 animate-rise space-y-2 rounded-xl bg-accent-soft p-3.5 text-xs">
                    <p className="font-semibold text-ink">
                      Previous ML-DSA rule (#{previousRotatedRuleId}) is still active on-chain
                    </p>
                    <p className="leading-relaxed text-muted">
                      Your new key is active on Rule #{effectiveMldsaRuleId}. Remove the previous
                      rule via Rule #0 if you no longer want the old key to sign.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <Button
                        variant="danger"
                        size="sm"
                        loading={removingRuleId === previousRotatedRuleId}
                        disabled={!canSign || removingRuleId !== null}
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        onClick={() =>
                          void handleRemoveRuleById(previousRotatedRuleId)
                        }
                      >
                        Remove previous Rule #{previousRotatedRuleId}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={removingRuleId === previousRotatedRuleId}
                        onClick={() => setPreviousRotatedRuleId(null)}
                      >
                        Keep both
                      </Button>
                    </div>
                  </div>
                ) : null}
              </Step>

              <Step
                number={3}
                title="Send a test payment with it"
                description="Signed exclusively by your ML-DSA-65 key (Protocol 30 CAP-87)."
                done={step3Done}
                active={step2Done && !step3Done}
                last
              >
                <Expander open={step2Done}>
                  <form onSubmit={handleExecutePqTransfer} className="space-y-3 pt-3">
                    <div>
                      <label htmlFor="pq-recipient" className="field-label">
                        To
                      </label>
                      <input
                        id="pq-recipient"
                        type="text"
                        value={pqRecipient}
                        onChange={(e) => setPqRecipient(e.target.value)}
                        placeholder="G… or C… address that accepts USDC"
                        className="field mono-num"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="mt-1.5 -ml-3"
                        loading={creatingRecipient}
                        icon={<UserPlus className="h-3.5 w-3.5" />}
                        onClick={() => void handleCreateRecipient()}
                      >
                        Create a test recipient
                      </Button>
                    </div>
                    <div className="flex items-end gap-2">
                      <div className="w-40">
                        <div className="flex items-baseline justify-between gap-2">
                          <label htmlFor="pq-amount" className="field-label">
                            USDC
                          </label>
                          {summary ? (
                            <span className="text-[11px] tabular-nums text-subtle">
                              {usdcBalanceUnavailable
                                ? "Balance unavailable"
                                : `Avail. ${Number(summary.balances.USDC.formatted).toFixed(2)}`}
                            </span>
                          ) : null}
                        </div>
                        <input
                          id="pq-amount"
                          type="text"
                          inputMode="decimal"
                          value={pqAmountUsdc}
                          onChange={(e) => setPqAmountUsdc(e.target.value)}
                          placeholder="0.25"
                          className="field mono-num"
                        />
                      </div>
                      <Button
                        type="submit"
                        loading={sendingPqTx}
                        disabled={!canSign || !step2Done || effectiveMldsaRuleId === null}
                      >
                        Sign and send
                      </Button>
                    </div>
                    <p className="text-xs leading-relaxed text-subtle">
                      Recovery scope: Rule #{effectiveMldsaRuleId} is a Default (full-access,
                      no-expiry) CAP-87 recovery rule with no per-tx cap so it can rescue your full
                      balance if Rule #0 is lost (use <Link to="/agents" className="link">Agents</Link> for
                      capped session keys).
                    </p>
                  </form>
                </Expander>

                {lastPqTransfer ? (
                  <div className="mt-3 animate-rise space-y-2 rounded-xl bg-ok-soft p-3.5 text-xs">
                    <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                      <CheckCircle2 className="h-4 w-4 text-ok" />
                      Sent {lastPqTransfer.amountUsdc} USDC with ML-DSA-65 only
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <AddressPill
                        label="To"
                        address={lastPqTransfer.recipient}
                        explorerUrl={accountExplorerUrl(lastPqTransfer.recipient)}
                        className="bg-surface"
                      />
                      <TxHashLink
                        hash={lastPqTransfer.txHash}
                        explorerUrl={lastPqTransfer.explorerUrl}
                      />
                    </div>
                    <p className="text-muted">
                      Rule #{lastPqTransfer.ruleId} · fees paid by {lastPqTransfer.sponsorMode}
                    </p>
                  </div>
                ) : null}
              </Step>
            </ol>
          </Card>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Card title="Passkey" subtitle="Sign with your fingerprint, face or device PIN.">
            <form onSubmit={handleCreatePasskey} className="space-y-3">
              <div>
                <label htmlFor="passkey-username" className="field-label">
                  Name this account
                </label>
                <input
                  id="passkey-username"
                  type="text"
                  value={passkeyName}
                  onChange={(e) => setPasskeyName(e.target.value)}
                  placeholder="meridian-owner"
                  className="field"
                />
              </div>
              <Button
                type="submit"
                fullWidth
                loading={passkeyBusy === "create"}
                disabled={!webAuthnSupported || passkeyBusy !== null}
                icon={<Fingerprint className="h-4 w-4" />}
              >
                Create passkey account
              </Button>
              <Button
                variant="outline"
                fullWidth
                loading={passkeyBusy === "connect"}
                disabled={!webAuthnSupported || passkeyBusy !== null}
                onClick={() => void handleConnectPasskey()}
              >
                Use an existing passkey
              </Button>
              <p className="text-xs leading-relaxed text-subtle">
                Passkeys are bound to this site&apos;s domain. If you haven&apos;t created one on
                this site yet, create a new passkey first.
              </p>
              {showPasskeyTopUp ? (
                <Button
                  variant="emerald"
                  fullWidth
                  loading={passkeyBusy === "fund"}
                  disabled={passkeyBusy !== null || accountActionBusy}
                  icon={<Coins className="h-4 w-4" />}
                  onClick={() => void handleFundPasskeyAccount()}
                >
                  Add 15 USDC
                </Button>
              ) : null}
              {passkeyStatus ? (
                <p
                  role="status"
                  className="flex animate-rise items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-xs text-ink"
                >
                  <Spinner size="xs" />
                  {passkeyStatus}
                </p>
              ) : null}
              {!webAuthnSupported ? (
                <p className="text-xs text-subtle">
                  This browser doesn&apos;t support passkeys.
                </p>
              ) : null}
            </form>
          </Card>
        </div>
      </div>

      <Card
        title="Who can sign"
        subtitle={
          activeAccount && summary
            ? `${activeRules.length} active access ${activeRules.length === 1 ? "rule" : "rules"} (${rules.length} total on-chain).`
            : "Access rules read live from your smart account."
        }
        padding="none"
        headerAction={
          inactiveRulesCount > 0 ? (
            <Segmented
              ariaLabel="Rule visibility filter"
              value={ruleView}
              onChange={setRuleView}
              options={[
                { value: "active", label: "Active", count: activeRules.length },
                { value: "all", label: "All", count: rules.length },
              ]}
            />
          ) : null
        }
      >
        {!activeAccount ? (
          <EmptyState
            icon={<Shield className="h-5 w-5" />}
            title="No account connected"
            description="Create a test account or a passkey account to see its rules."
          />
        ) : summaryLoading && !summary ? (
          <SkeletonRows rows={3} label="Loading access rules" className="px-5" />
        ) : rules.length === 0 ? (
          <EmptyState
            icon={<Lock className="h-5 w-5" />}
            title="No access rules found"
            description="This address doesn't expose smart account rules."
          />
        ) : (
          <>
            {summary?.smartAccount.rulesComplete === false ? (
              <div
                role="status"
                className="flex items-start gap-2.5 border-b border-line bg-warn-soft px-5 py-3 text-xs text-muted"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                <span>
                  Some on-chain access rules couldn&apos;t be loaded from RPC (
                  {summary.smartAccount.failedRuleReadCount ?? 1} read failed). Click
                  Refresh to retry.
                </span>
              </div>
            ) : null}
            <ul key={ruleView} className="stagger divide-y divide-line">
            {displayedRules.map((rule) => {
              const open = openRuleId === rule.id;
              const confirmingRemove = confirmRemoveRuleId === rule.id;
              const removingThis = removingRuleId === rule.id;
              const RuleIcon =
                rule.category === "agent_session"
                  ? Bot
                  : rule.category === "pq_recovery"
                    ? ShieldCheck
                    : rule.category === "passkey_owner"
                      ? Fingerprint
                      : KeyRound;
              return (
                <li key={rule.id}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => {
                      setOpenRuleId(open ? null : rule.id);
                      if (open && confirmRemoveRuleId === rule.id) {
                        setConfirmRemoveRuleId(null);
                      }
                    }}
                    className="flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-sunken/60"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sunken text-muted">
                      <RuleIcon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {rule.name || "Unnamed rule"}
                      </span>
                      <span className="block truncate text-xs text-subtle">
                        #{rule.id} · {rule.contextType.kind}
                        {rule.contextType.targetLabel ? ` (${rule.contextType.targetLabel})` : ""}
                      </span>
                    </span>
                    <span className="hidden sm:block">{ruleCategoryBadge(rule.category)}</span>
                    <StatusBadge
                      variant={
                        rule.policyStatusUnknown
                          ? "amber"
                          : rule.active
                            ? "emerald"
                            : rule.expired
                              ? "amber"
                              : "rose"
                      }
                      dot
                    >
                      {rule.policyStatusUnknown
                        ? "Unknown"
                        : rule.active
                          ? "Active"
                          : rule.expired
                            ? "Expired"
                            : "Revoked"}
                    </StatusBadge>
                    <ChevronDown
                      className={cx(
                        "h-4 w-4 shrink-0 text-subtle transition-transform duration-300",
                        open && "rotate-180"
                      )}
                    />
                  </button>
                  <Expander open={open}>
                    {open ? (
                      <div className="space-y-3 px-5 pb-4">
                        {rule.signers.map((signer, idx) => (
                          <div
                            key={`${rule.id}-signer-${idx}`}
                            className="rounded-xl bg-sunken px-3.5 py-2.5 text-xs"
                          >
                            <p className="font-medium text-ink">
                              {signer.label || signer.kind}
                              {signer.keyDataLength ? (
                                <span className="ml-2 font-normal text-subtle">
                                  {signer.role === "pq_recovery" && signer.keyDataLength === 32
                                    ? "32-byte sha256(pk) commitment (1,952B ML-DSA-65 pk · 3,309B sig)"
                                    : `${signer.keyDataLength} bytes`}
                                </span>
                              ) : null}
                            </p>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {signer.verifier ? (
                                <AddressPill
                                  label="Verifier"
                                  address={signer.verifier}
                                  explorerUrl={signer.verifierExplorerUrl}
                                  className="bg-surface"
                                />
                              ) : null}
                              {signer.address ? (
                                <AddressPill
                                  label="Delegated"
                                  address={signer.address}
                                  explorerUrl={signer.addressExplorerUrl}
                                  className="bg-surface"
                                />
                              ) : null}
                            </div>
                            {signer.keyDataHex ? (
                              <p
                                className="mono-num mt-1.5 truncate text-subtle"
                                title={signer.keyDataHex}
                              >
                                0x{truncateMiddle(signer.keyDataHex, 10, 8)}
                              </p>
                            ) : null}
                          </div>
                        ))}
                        <div className="divide-y divide-line">
                          <DetailRow label="Valid until ledger">
                            <span className="tabular-nums">
                              {rule.validUntil ? rule.validUntil.toLocaleString() : "No expiry"}
                            </span>
                          </DetailRow>
                          {rule.policies.length > 0 ? (
                            rule.policies.map((pol, idx) => (
                              <DetailRow key={`${rule.id}-pol-${idx}`} label={pol.label}>
                                <AddressPill address={pol.contract} explorerUrl={pol.explorerUrl} />
                              </DetailRow>
                            ))
                          ) : (
                            <DetailRow label="Spending limit">None</DetailRow>
                          )}
                        </div>

                        {rule.id !== 0 ? (
                          <div className="border-t border-line pt-3">
                            {confirmingRemove ? (
                              <div className="animate-rise space-y-2.5 rounded-xl bg-bad-soft p-3 text-xs">
                                <p className="font-medium text-ink">
                                  Remove Rule #{rule.id} on-chain?
                                </p>
                                <p className="leading-relaxed text-muted">
                                  This calls <span className="mono-num">remove_context_rule({rule.id})</span>{" "}
                                  via Rule #0 and immediately revokes this rule&apos;s access.
                                </p>
                                <div className="flex flex-wrap items-center gap-2">
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    loading={removingThis}
                                    disabled={!canSign || removingRuleId !== null}
                                    onClick={() => void handleRemoveRuleById(rule.id)}
                                  >
                                    Remove
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={removingThis}
                                    onClick={() => setConfirmRemoveRuleId(null)}
                                  >
                                    Cancel
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs text-subtle">
                                  Owner Rule #0 can delete this rule on-chain.
                                </span>
                                <Button
                                  variant="danger"
                                  size="sm"
                                  disabled={!canSign || removingRuleId !== null}
                                  icon={<Trash2 className="h-3.5 w-3.5" />}
                                  onClick={() => setConfirmRemoveRuleId(rule.id)}
                                >
                                  Remove rule
                                </Button>
                              </div>
                            )}
                          </div>
                        ) : (
                          <p className="border-t border-line pt-2.5 text-xs text-subtle">
                            Primary owner rule (#0) is protected from removal so your account stays recoverable.
                          </p>
                        )}
                      </div>
                    ) : null}
                  </Expander>
                </li>
              );
            })}
          </ul>
          </>
        )}
      </Card>

      <div
        role="note"
        className="flex items-start gap-2.5 rounded-xl bg-warn-soft px-4 py-3 text-xs leading-relaxed text-muted"
      >
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
        <p>
          <strong className="font-semibold text-ink">Testnet prototype:</strong> demo keys and
          JSON backups are stored in plaintext in browser{" "}
          <code className="mono-num">localStorage</code>. Never use real Mainnet funds.
        </p>
      </div>

      <Disclosure
        title="Backup & restore"
        meta={activeAccount ? "Testnet JSON" : "Restore file"}
      >
        <div className="space-y-3">
          <p className="text-[13px] leading-relaxed text-muted">
            Testnet prototype: demo keys and JSON backups are stored in plaintext in browser{" "}
            <code className="mono-num">localStorage</code>. Download a backup before clearing
            storage or rotating keys. Never use real Mainnet funds.
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              variant="outline"
              size="sm"
              disabled={!activeAccount}
              icon={<Download className="h-3.5 w-3.5" />}
              onClick={() => handleDownloadBackup(false)}
            >
              Download JSON backup
            </Button>
            <Button
              variant="outline"
              size="sm"
              icon={<Upload className="h-3.5 w-3.5" />}
              onClick={() => restoreInputRef.current?.click()}
            >
              Restore from JSON
            </Button>
            <input
              ref={restoreInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              aria-label="Restore Testnet account from JSON backup"
              onChange={(e) => void handleRestoreBackupFile(e)}
            />
          </div>
          <p className="text-xs text-subtle">
            Backups include local Ed25519, ML-DSA-65, and agent session keys saved for the active
            Testnet account.
          </p>
        </div>
      </Disclosure>

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-subtle">
        <span className="flex flex-wrap gap-2">
          <AddressPill
            label="ML-DSA verifier"
            address={contracts.mldsaVerifierId}
            explorerUrl={contractExplorerUrl(contracts.mldsaVerifierId)}
          />
          <AddressPill
            label="Passkey verifier"
            address={contracts.ozWebauthnVerifier}
            explorerUrl={contractExplorerUrl(contracts.ozWebauthnVerifier)}
          />
        </span>
        <Link to="/docs" className="link">
          ML-DSA-65 specification
        </Link>
      </div>
    </div>
  );
}

export default RecoveryPage;
