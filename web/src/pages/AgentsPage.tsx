import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  Ban,
  Bot,
  CheckCircle2,
  Coins,
  LineChart,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
} from "lucide-react";
import {
  fetchAgentPolicy,
  fetchHealth,
  fetchX402Info,
  type AgentPolicyData,
  type X402AgentPayResponse,
  type X402InfoData,
} from "../lib/api";
import {
  accountExplorerUrl,
  buildAddContextRuleTx,
  buildRemoveContextRuleCall,
  buildRevokeAgentPolicyCall,
  buildUnrevokeAgentPolicyCall,
  buildUpdateAgentPolicyCall,
  contractExplorerUrl,
  createRpcServer,
  executeBrowserSignedX402Pay,
  generateAgentSessionKeypair,
  toStroops,
} from "../lib/stellar";
import {
  computeEditExpiryState,
  evaluateX402EndpointEligibility,
  extractRuleIdFromReturnValue,
  findAgentRuleIdBySignerKey,
  isSameAccount,
  resolveEditPolicyExpiryLedger,
  resolveFreshBaseLedger,
  shouldApplyScopedResponse,
} from "../lib/pageGuards";
import { useMeridian } from "../context/MeridianContext";
import {
  ActionToast,
  ActivityRow,
  AddressPill,
  AlertBanner,
  Button,
  Card,
  DetailRow,
  Disclosure,
  EmptyState,
  Expander,
  PageHeader,
  Segmented,
  Skeleton,
  SkeletonRows,
  SmartAccountRequiredBanner,
  StatusBadge,
  TxHashLink,
  cx,
  type ActionNotice,
} from "../components/UiPrimitives";

function formatUnixTimestamp(ts: number): string {
  if (!ts || ts <= 0) return "—";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return String(ts);
  }
}

function trimUsdcDecimals(formatted: string | undefined, fallback: string): string {
  if (!formatted) return fallback;
  const clean = formatted.replace(/,/g, "").trim();
  if (!clean) return fallback;
  if (!clean.includes(".")) return clean;
  const stripped = clean.replace(/0+$/, "").replace(/\.$/, "");
  return stripped || "0";
}

export function AgentsPage() {
  const {
    contracts,
    healthLedger,
    activeAccount,
    canSign,
    summary,
    summaryLedger,
    accountActionBusy,
    createFreshAccount,
    updateAccountById,
    getAgentSessionForRule,
    removeAgentSessionForRule,
    executeSmartAccountCall,
    recordSessionTx,
    refreshSummary,
    refreshSummaryAfterTx,
    verifyRuleRemovedOnChain,
  } = useMeridian();

  const [x402Info, setX402Info] = useState<X402InfoData | null>(null);
  const [x402Loading, setX402Loading] = useState<boolean>(true);
  const [x402Error, setX402Error] = useState<string | null>(null);

  // Policy config form state (new agent key)
  const [maxPerTxUsdc, setMaxPerTxUsdc] = useState<string>("0.015");
  const [dailyLimitUsdc, setDailyLimitUsdc] = useState<string>("0.05");
  const [lifetimeLedgers, setLifetimeLedgers] = useState<string>("1000");
  const [merchantOverride, setMerchantOverride] = useState<string>("");
  const [removePreviousRule, setRemovePreviousRule] = useState<boolean>(false);

  // Selected on-chain rule & live policy telemetry
  const [selectedRuleId, setSelectedRuleId] = useState<number | null>(null);
  const [policy, setPolicy] = useState<AgentPolicyData | null>(null);
  const [policyLoading, setPolicyLoading] = useState<boolean>(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const policyReqSeqRef = useRef<number>(0);

  // Track rules just removed/created in this session so 1-ledger RPC lag never causes UI flicker
  const [recentlyRemovedRuleIds, setRecentlyRemovedRuleIds] = useState<number[]>([]);
  const [justCreatedRuleId, setJustCreatedRuleId] = useState<number | null>(null);

  // Inline Edit Limits & Remove Rule state on selected Agent Key card
  const [editingLimits, setEditingLimits] = useState<boolean>(false);
  const [editMaxPerTx, setEditMaxPerTx] = useState<string>("");
  const [editDailyLimit, setEditDailyLimit] = useState<string>("");
  const [editExpiryLedgers, setEditExpiryLedgers] = useState<string>("");
  const [updatingPolicy, setUpdatingPolicy] = useState<boolean>(false);

  const [confirmRemoveRule, setConfirmRemoveRule] = useState<boolean>(false);
  const [removingRule, setRemovingRule] = useState<boolean>(false);

  // Receipts view scope: selected rule vs all on-chain agent rules
  const [receiptsScope, setReceiptsScope] = useState<"selected" | "all">("selected");
  const [allRulesReceipts, setAllRulesReceipts] = useState<
    Array<{
      ruleId: number;
      seq: number;
      recipient: string;
      recipientExplorerUrl?: string;
      amountFormatted: string;
      assetSymbol: string;
      ledger: number;
      timestamp: number;
    }>
  >([]);
  const [allReceiptsLoading, setAllReceiptsLoading] = useState<boolean>(false);

  // Action busy flags
  const [installing, setInstalling] = useState<boolean>(false);
  const [togglingRevoke, setTogglingRevoke] = useState<boolean>(false);
  const [runningSlug, setRunningSlug] = useState<string | null>(null);

  // Last x402 negotiation result
  const [lastX402Result, setLastX402Result] = useState<{
    slug: string;
    endpointPath: string;
    response: X402AgentPayResponse;
  } | null>(null);

  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const activeAccountIdRef = useRef<string | null>(activeAccount?.contractId ?? null);
  activeAccountIdRef.current = activeAccount?.contractId ?? null;
  const allReceiptsReqSeqRef = useRef<number>(0);
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  const loadX402Info = useCallback(async (refresh = false) => {
    setX402Loading(true);
    setX402Error(null);
    try {
      const res = await fetchX402Info(refresh);
      setX402Info(res.data);
      if (res.data.payTo) {
        setMerchantOverride((prev) => prev || res.data.payTo || "");
      }
    } catch (err) {
      setX402Error(
        err instanceof Error ? err.message : "Failed to load x402 server status"
      );
    } finally {
      setX402Loading(false);
    }
  }, []);

  useEffect(() => {
    void loadX402Info(false);
  }, [loadX402Info]);

  // Clear stale policy, notice, receipts, edit forms & selection immediately whenever the active account changes
  useEffect(() => {
    policyReqSeqRef.current += 1;
    allReceiptsReqSeqRef.current += 1;
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      noticeAccountRef.current = currId;
    }
    setSelectedRuleId(activeAccount?.agentSession?.ruleId ?? null);
    setPolicy(null);
    setPolicyError(null);
    setPolicyLoading(false);
    setLastX402Result(null);
    setReceiptsScope("selected");
    setAllRulesReceipts([]);
    setAllReceiptsLoading(false);
    setRecentlyRemovedRuleIds([]);
    setJustCreatedRuleId(null);
    setEditingLimits(false);
    setConfirmRemoveRule(false);
    setRemovePreviousRule(false);
    setInstalling(false);
    setUpdatingPolicy(false);
    setRemovingRule(false);
    setTogglingRevoke(false);
    setRunningSlug(null);
  }, [activeAccount?.contractId]);

  // Close inline Edit/Remove drawers when switching selected rule
  useEffect(() => {
    setEditingLimits(false);
    setConfirmRemoveRule(false);
  }, [selectedRuleId]);

  // Discover all agent session rule IDs from live summary + multi-rule local sessions
  const summaryAgentRulesMap = useMemo(() => {
    const map = new Map<number, { active: boolean; revoked: boolean; expired: boolean }>();
    for (const r of summary?.smartAccount.agentSessionRules ?? []) {
      map.set(r.id, {
        active: Boolean(r.active),
        revoked: Boolean(r.agentPolicy?.revoked),
        expired: Boolean(r.expired),
      });
    }
    return map;
  }, [summary?.smartAccount.agentSessionRules]);

  const removedSet = useMemo(
    () => new Set(recentlyRemovedRuleIds),
    [recentlyRemovedRuleIds]
  );

  // Drop IDs from recentlyRemovedRuleIds once live summary confirms they are gone
  useEffect(() => {
    if (!summary || recentlyRemovedRuleIds.length === 0) return;
    const liveIds = new Set(
      (summary.smartAccount.agentSessionRules ?? []).map((r) => r.id)
    );
    const stillPending = recentlyRemovedRuleIds.filter((id) => liveIds.has(id));
    if (stillPending.length !== recentlyRemovedRuleIds.length) {
      setRecentlyRemovedRuleIds(stillPending);
    }
  }, [summary, recentlyRemovedRuleIds]);

  const availableAgentRules = useMemo(() => {
    const ids = new Set<number>();
    const summaryRules = summary?.smartAccount.agentSessionRules ?? [];
    for (const r of summaryRules) {
      ids.add(r.id);
    }
    // Before summary finishes loading, include all locally stored multi-rule sessions
    if (!summary) {
      if (activeAccount?.agentSessionsByRule) {
        for (const rawKey of Object.keys(activeAccount.agentSessionsByRule)) {
          const parsed = Number.parseInt(rawKey, 10);
          if (Number.isInteger(parsed) && parsed > 0) ids.add(parsed);
        }
      }
      if (activeAccount?.agentSession?.ruleId !== undefined) {
        ids.add(activeAccount.agentSession.ruleId);
      }
    }
    if (justCreatedRuleId !== null) {
      ids.add(justCreatedRuleId);
    }
    for (const removedId of removedSet) {
      ids.delete(removedId);
    }
    return Array.from(ids).sort((a, b) => b - a);
  }, [
    summary,
    activeAccount?.agentSessionsByRule,
    activeAccount?.agentSession?.ruleId,
    justCreatedRuleId,
    removedSet,
  ]);

  // Identify an existing active agent rule to offer optional cleanup when creating a replacement key
  const previousActiveRuleId = useMemo(() => {
    if (
      selectedRuleId !== null &&
      !removedSet.has(selectedRuleId) &&
      (summaryAgentRulesMap.get(selectedRuleId)?.active ||
        (policy?.installed && policy.ruleId === selectedRuleId && Boolean(policy.active)))
    ) {
      return selectedRuleId;
    }
    for (const id of availableAgentRules) {
      if (summaryAgentRulesMap.get(id)?.active) {
        return id;
      }
    }
    return null;
  }, [availableAgentRules, policy, removedSet, selectedRuleId, summaryAgentRulesMap]);

  useEffect(() => {
    if (!activeAccount) {
      setSelectedRuleId(null);
      setPolicy(null);
      return;
    }
    if (
      selectedRuleId !== null &&
      availableAgentRules.includes(selectedRuleId)
    ) {
      return;
    }
    const firstActive = availableAgentRules.find(
      (id) => summaryAgentRulesMap.get(id)?.active
    );
    if (firstActive !== undefined) {
      setSelectedRuleId(firstActive);
    } else if (
      activeAccount.agentSession?.ruleId !== undefined &&
      availableAgentRules.includes(activeAccount.agentSession.ruleId)
    ) {
      setSelectedRuleId(activeAccount.agentSession.ruleId);
    } else if (availableAgentRules.length > 0) {
      setSelectedRuleId(availableAgentRules[0]);
    } else {
      setSelectedRuleId(null);
      setPolicy(null);
    }
  }, [activeAccount, availableAgentRules, selectedRuleId, summaryAgentRulesMap]);

  const loadAgentPolicy = useCallback(
    async (contractIdOverride?: string, ruleIdOverride?: number | null) => {
      const saId =
        contractIdOverride ?? activeAccountIdRef.current ?? activeAccount?.contractId;
      const rId =
        ruleIdOverride !== undefined ? ruleIdOverride : selectedRuleId;
      const reqSeq = ++policyReqSeqRef.current;

      if (!saId || rId === null) {
        if (!saId || isSameAccount(saId, activeAccountIdRef.current)) {
          setPolicy(null);
          setPolicyError(null);
          setPolicyLoading(false);
        }
        return null;
      }

      if (isSameAccount(saId, activeAccountIdRef.current)) {
        setPolicy((prev) =>
          prev && prev.ruleId === rId && prev.smartAccountId === saId ? prev : null
        );
        setPolicyLoading(true);
        setPolicyError(null);
      }

      try {
        const res = await fetchAgentPolicy(saId, rId);
        if (
          !shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: policyReqSeqRef.current,
            targetAccountId: saId,
            activeAccountId: activeAccountIdRef.current,
          })
        ) {
          return res.data;
        }
        setPolicy(res.data);
        return res.data;
      } catch (err) {
        if (
          shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: policyReqSeqRef.current,
            targetAccountId: saId,
            activeAccountId: activeAccountIdRef.current,
          })
        ) {
          setPolicyError(
            err instanceof Error
              ? err.message
              : "Failed to read MeridianAgentPolicy telemetry"
          );
        }
        return null;
      } finally {
        if (
          shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: policyReqSeqRef.current,
            targetAccountId: saId,
            activeAccountId: activeAccountIdRef.current,
          })
        ) {
          setPolicyLoading(false);
        }
      }
    },
    [activeAccount?.contractId, selectedRuleId]
  );

  useEffect(() => {
    void loadAgentPolicy();
  }, [loadAgentPolicy]);

  // Load merged on-chain receipts across all agent rules when user selects "All Rules"
  const loadAllRulesReceipts = useCallback(async () => {
    const saId = activeAccount?.contractId;
    const reqSeq = ++allReceiptsReqSeqRef.current;
    if (!saId || availableAgentRules.length === 0) {
      setAllRulesReceipts([]);
      return;
    }

    const fromSummary = new Map<number, AgentPolicyData>();
    for (const rule of summary?.smartAccount.agentSessionRules ?? []) {
      if (rule.agentPolicy && Array.isArray(rule.agentPolicy.receipts)) {
        fromSummary.set(rule.id, rule.agentPolicy);
      }
    }

    const missingIds = availableAgentRules.filter((id) => !fromSummary.has(id));
    if (missingIds.length > 0) {
      setAllReceiptsLoading(true);
    }

    try {
      if (missingIds.length > 0) {
        const fetched = await Promise.allSettled(
          missingIds.map(async (rId) => {
            const res = await fetchAgentPolicy(saId, rId);
            return { ruleId: rId, data: res.data };
          })
        );
        for (const item of fetched) {
          if (item.status === "fulfilled" && item.value.data) {
            fromSummary.set(item.value.ruleId, item.value.data);
          }
        }
      }

      if (
        !shouldApplyScopedResponse({
          requestSeq: reqSeq,
          latestSeq: allReceiptsReqSeqRef.current,
          targetAccountId: saId,
          activeAccountId: activeAccountIdRef.current,
        })
      ) {
        return;
      }

      const merged: Array<{
        ruleId: number;
        seq: number;
        recipient: string;
        recipientExplorerUrl?: string;
        amountFormatted: string;
        assetSymbol: string;
        ledger: number;
        timestamp: number;
      }> = [];
      for (const ruleId of availableAgentRules) {
        const data = fromSummary.get(ruleId);
        const ruleReceipts = data?.receipts;
        if (!ruleReceipts) continue;
        for (const rcp of ruleReceipts) {
          merged.push({
            ruleId,
            seq: rcp.seq,
            recipient: rcp.recipient,
            recipientExplorerUrl: rcp.recipientExplorerUrl,
            amountFormatted: rcp.amountFormatted,
            assetSymbol: data.assetSymbol ?? "USDC",
            ledger: rcp.ledger,
            timestamp: rcp.timestamp,
          });
        }
      }
      merged.sort((a, b) => b.ledger - a.ledger || b.ruleId - a.ruleId || b.seq - a.seq);
      setAllRulesReceipts(merged);
    } finally {
      if (
        shouldApplyScopedResponse({
          requestSeq: reqSeq,
          latestSeq: allReceiptsReqSeqRef.current,
          targetAccountId: saId,
          activeAccountId: activeAccountIdRef.current,
        })
      ) {
        setAllReceiptsLoading(false);
      }
    }
  }, [activeAccount?.contractId, availableAgentRules, summary?.smartAccount.agentSessionRules]);

  useEffect(() => {
    if (receiptsScope === "all") {
      void loadAllRulesReceipts();
    }
  }, [receiptsScope, loadAllRulesReceipts]);

  const handleCreateAndFund = async () => {
    setNotice(null);
    try {
      const { account, deployTxHash } = await createFreshAccount({
        fundUsdc: "15",
      });
      noticeAccountRef.current = account.contractId;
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

  const handleInstallPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !canSign) return;

    const targetMerchant = (merchantOverride || x402Info?.payTo || "").trim();
    if (
      !targetMerchant ||
      (!StrKey.isValidEd25519PublicKey(targetMerchant) &&
        !StrKey.isValidContract(targetMerchant))
    ) {
      setNotice({
        tone: "error",
        title: "Valid x402 merchant address required",
        message:
          "Wait for GET /api/x402/info to load the live merchant address or enter a valid Stellar G.../C... address.",
      });
      return;
    }

    let maxPerTxStroops: bigint;
    let dailyLimitStroops: bigint;
    const lifetime = Number.parseInt(lifetimeLedgers, 10);
    try {
      maxPerTxStroops = toStroops(maxPerTxUsdc, 7);
      dailyLimitStroops = toStroops(dailyLimitUsdc, 7);
      if (maxPerTxStroops <= 0n || dailyLimitStroops < maxPerTxStroops) {
        throw new Error(
          "Daily limit must be greater than or equal to per-transaction cap (> 0)."
        );
      }
      if (!Number.isInteger(lifetime) || lifetime < 20) {
        throw new Error("Session lifetime must be at least 20 ledgers.");
      }
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invalid policy limits",
        message:
          err instanceof Error ? err.message : "Check your policy limit inputs.",
      });
      return;
    }

    const targetAccountId = activeAccount.contractId;
    const ruleIdToRemoveAfter = removePreviousRule ? previousActiveRuleId : null;

    setInstalling(true);
    setNotice(null);
    setLastX402Result(null);

    try {
      const sessionKp = generateAgentSessionKeypair();
      const baseLedger = await resolveFreshBaseLedger({
        getLatestLedger: () => createRpcServer(contracts).getLatestLedger(),
        fetchHealthLedger: () => fetchHealth(),
        fallbackLedgers: [summaryLedger, healthLedger],
      });
      const validUntilLedger = baseLedger + lifetime;

      const call = buildAddContextRuleTx({
        mode: "agent",
        smartAccountId: targetAccountId,
        agentPublicKey: sessionKp.publicKey,
        allowedMerchants: [targetMerchant],
        maxPerTxStroops,
        dailyLimitStroops,
        validUntilLedger,
        periodLedgers: 17_280,
        ruleName: "x402-agent-session",
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        txLabel: `Install x402 Agent Policy (max $${maxPerTxUsdc}/tx)`,
        txCategory: "agent",
        skipSummaryRefresh: true,
        skipRecordTx: true,
      });

      let assignedRuleId = extractRuleIdFromReturnValue(res.returnValue);
      let refreshedSummary = await refreshSummary(targetAccountId);

      // Match ONLY by exact newly generated Ed25519 signer public key if returnValue was unavailable.
      // NEVER guess via max(id) or contextRulesCount - 1, which can overwrite an existing rule.
      if (assignedRuleId === null) {
        assignedRuleId = findAgentRuleIdBySignerKey(
          refreshedSummary?.smartAccount.agentSessionRules,
          sessionKp.publicKey
        );
      }

      for (let attempt = 1; attempt <= 4 && assignedRuleId === null; attempt += 1) {
        await new Promise((r) => setTimeout(r, 1200));
        refreshedSummary = await refreshSummary(targetAccountId);
        assignedRuleId = findAgentRuleIdBySignerKey(
          refreshedSummary?.smartAccount.agentSessionRules,
          sessionKp.publicKey
        );
      }

      if (assignedRuleId === null) {
        recordSessionTx({
          hash: res.hash,
          explorerUrl: res.explorerUrl,
          label: `Install x402 Agent Policy (max $${maxPerTxUsdc}/tx)`,
          category: "agent",
          accountId: targetAccountId,
          ledger: res.ledger,
          sponsorMode: res.sponsorMode,
        });
        if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
          setNotice({
            tone: "warning",
            title: "Agent key submitted — rule ID pending RPC indexing",
            message: `Transaction confirmed on-chain for key ${sessionKp.publicKey.slice(0, 8)}..., but RPC has not indexed the new rule ID yet. Existing local keys were left untouched so no rule is overwritten — click Refresh once indexed.`,
            txHash: res.hash,
            explorerUrl: res.explorerUrl,
          });
        }
        return;
      }

      recordSessionTx({
        hash: res.hash,
        explorerUrl: res.explorerUrl,
        label: `Install x402 Agent Policy Rule #${assignedRuleId} (max $${maxPerTxUsdc}/tx)`,
        category: "agent",
        accountId: targetAccountId,
        ledger: res.ledger,
        sponsorMode: res.sponsorMode,
      });

      // Account-scoped update preserves older rules in `agentSessionsByRule` and never mutates a switched account
      updateAccountById(targetAccountId, {
        agentSession: {
          secret: sessionKp.secret,
          publicKey: sessionKp.publicKey,
          ruleId: assignedRuleId,
          merchantAddress: targetMerchant,
          maxPerTxUsdc,
          dailyLimitUsdc,
          validUntilLedger,
        },
      });

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

      setJustCreatedRuleId(assignedRuleId);
      setSelectedRuleId(assignedRuleId);
      if (selectedRuleId === assignedRuleId) {
        void loadAgentPolicy(targetAccountId, assignedRuleId);
      }

      // Optionally remove the previous active rule cleanly on-chain if user checked the box
      if (
        ruleIdToRemoveAfter !== null &&
        ruleIdToRemoveAfter !== 0 &&
        ruleIdToRemoveAfter !== assignedRuleId
      ) {
        try {
          const removeCall = buildRemoveContextRuleCall({
            smartAccountId: targetAccountId,
            contextRuleId: ruleIdToRemoveAfter,
          });
          const removeRes = await executeSmartAccountCall({
            contractId: removeCall.contractId,
            method: removeCall.method,
            args: removeCall.args,
            ruleId: 0,
            txLabel: `Remove Previous Agent Rule #${ruleIdToRemoveAfter}`,
            txCategory: "agent",
            skipSummaryRefresh: true,
          });
          removeAgentSessionForRule(ruleIdToRemoveAfter, targetAccountId);
          void refreshSummaryAfterTx(targetAccountId, removeRes.ledger);
          if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
            setRecentlyRemovedRuleIds((prev) =>
              prev.includes(ruleIdToRemoveAfter)
                ? prev
                : [...prev, ruleIdToRemoveAfter]
            );
            setNotice({
              tone: "success",
              title: `Agent Rule #${assignedRuleId} Installed · Rule #${ruleIdToRemoveAfter} Removed`,
              message: `Key ${sessionKp.publicKey.slice(0, 8)}... locked to USDC · max $${maxPerTxUsdc}/tx · $${dailyLimitUsdc}/day. Previous Rule #${ruleIdToRemoveAfter} was deleted on-chain.`,
              txHash: res.hash,
              explorerUrl: res.explorerUrl,
            });
          }
        } catch (removeErr) {
          const confirmedRemoved = await verifyRuleRemovedOnChain(
            ruleIdToRemoveAfter,
            targetAccountId
          );
          if (confirmedRemoved) {
            removeAgentSessionForRule(ruleIdToRemoveAfter, targetAccountId);
            if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
              setRecentlyRemovedRuleIds((prev) =>
                prev.includes(ruleIdToRemoveAfter)
                  ? prev
                  : [...prev, ruleIdToRemoveAfter]
              );
              setNotice({
                tone: "success",
                title: `Agent Rule #${assignedRuleId} Installed · Rule #${ruleIdToRemoveAfter} Removed`,
                message: `Key ${sessionKp.publicKey.slice(0, 8)}... locked to USDC · max $${maxPerTxUsdc}/tx · $${dailyLimitUsdc}/day. Confirmed on-chain that previous Rule #${ruleIdToRemoveAfter} was removed.`,
                txHash: res.hash,
                explorerUrl: res.explorerUrl,
              });
            }
          } else if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
            setNotice({
              tone: "warning",
              title: `Agent Rule #${assignedRuleId} Installed (Previous Rule #${ruleIdToRemoveAfter} Still Active)`,
              message: `New rule is active, but removing Rule #${ruleIdToRemoveAfter} failed: ${removeErr instanceof Error ? removeErr.message : "unknown error"}. Local session key for Rule #${ruleIdToRemoveAfter} was preserved — you can remove it manually from the Agent key card.`,
              txHash: res.hash,
              explorerUrl: res.explorerUrl,
            });
          }
        }
      } else if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "success",
          title: `Agent Session Rule #${assignedRuleId} Installed`,
          message: `Key ${sessionKp.publicKey.slice(0, 8)}... locked to USDC · max $${maxPerTxUsdc}/tx · $${dailyLimitUsdc}/day. Previous local keys remain available in the rule selector.`,
          txHash: res.hash,
          explorerUrl: res.explorerUrl,
        });
      }
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: "Failed to install agent policy",
          message:
            err instanceof Error
              ? err.message
              : "Could not attach MeridianAgentPolicy to Smart Account.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setInstalling(false);
      }
    }
  };

  const handleOpenEditLimits = () => {
    if (!policy?.installed) return;
    if (editingLimits) {
      setEditingLimits(false);
      return;
    }
    setConfirmRemoveRule(false);
    setEditMaxPerTx(trimUsdcDecimals(policy.maxPerTxFormatted, "0.015"));
    setEditDailyLimit(trimUsdcDecimals(policy.dailyLimitFormatted, "0.05"));
    // Leave blank by default so cap-only edits preserve existing `policy.expiryLedger`
    // and never pre-fill a <10 ledger value that blocks Save limits near rule expiry.
    setEditExpiryLedgers("");
    setEditingLimits(true);
  };

  const handleUpdatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !canSign || selectedRuleId === null || !policy?.installed) {
      return;
    }

    const targetAccountId = activeAccount.contractId;
    const targetRuleId = selectedRuleId;

    let maxPerTxStroops: bigint;
    let dailyLimitStroops: bigint;
    let nextExpiryLedger = 0;

    try {
      maxPerTxStroops = toStroops(editMaxPerTx, 7);
      dailyLimitStroops = toStroops(editDailyLimit, 7);
      if (maxPerTxStroops <= 0n || dailyLimitStroops < maxPerTxStroops) {
        throw new Error(
          "Daily limit must be greater than or equal to per-payment cap (> 0)."
        );
      }

      const baseLedger =
        policy.currentLedger || summaryLedger || healthLedger || 6_400_000;
      nextExpiryLedger = resolveEditPolicyExpiryLedger({
        editExpiryLedgers,
        existingExpiryLedger: policy.expiryLedger ?? 0,
        currentLedger: baseLedger,
        ruleValidUntil: policy.ruleValidUntil ?? null,
        ruleId: targetRuleId,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invalid limit values",
        message:
          err instanceof Error ? err.message : "Check your updated policy inputs.",
      });
      return;
    }

    const allowedMerchants =
      policy.allowedMerchants && policy.allowedMerchants.length > 0
        ? policy.allowedMerchants
        : [merchantOverride || x402Info?.payTo || ""].filter(Boolean);

    if (allowedMerchants.length === 0) {
      setNotice({
        tone: "error",
        title: "Allowed merchant missing",
        message: "Wait for policy metadata to load before updating limits.",
      });
      return;
    }

    setUpdatingPolicy(true);
    setNotice(null);

    try {
      const call = buildUpdateAgentPolicyCall({
        smartAccountId: targetAccountId,
        ruleId: targetRuleId,
        allowedMerchants,
        maxPerTxStroops,
        dailyLimitStroops,
        expiryLedger: nextExpiryLedger,
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: 0, // Owner Rule #0 updates policy in place
        txLabel: `Update Agent Policy Rule #${targetRuleId} (max $${editMaxPerTx}/tx, $${editDailyLimit}/day)`,
        txCategory: "agent",
      });

      // Keep local session metadata synced strictly on targetAccountId
      const existingLocal = getAgentSessionForRule(targetRuleId, targetAccountId);
      if (existingLocal) {
        const updatedSession = {
          ...existingLocal,
          maxPerTxUsdc: editMaxPerTx.trim(),
          dailyLimitUsdc: editDailyLimit.trim(),
          ...(nextExpiryLedger > 0 ? { validUntilLedger: nextExpiryLedger } : {}),
        };
        updateAccountById(targetAccountId, (prev) => ({
          ...prev,
          agentSession:
            prev.agentSession?.ruleId === targetRuleId
              ? updatedSession
              : prev.agentSession,
          agentSessionsByRule: {
            ...(prev.agentSessionsByRule ?? {}),
            [targetRuleId]: updatedSession,
          },
        }));
      }

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

      setEditingLimits(false);
      await loadAgentPolicy(targetAccountId, targetRuleId);

      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "success",
          title: `Rule #${targetRuleId} limits updated in place`,
          message: `Updated on-chain via MeridianAgentPolicy.update_policy to max $${editMaxPerTx}/tx and $${editDailyLimit}/day without creating a new rule.`,
          txHash: res.hash,
          explorerUrl: res.explorerUrl,
        });
      }
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: "Failed to update policy limits",
          message:
            err instanceof Error
              ? err.message
              : "MeridianAgentPolicy.update_policy failed on-chain.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setUpdatingPolicy(false);
      }
    }
  };

  const handleRemoveSelectedRule = async () => {
    if (!activeAccount || !canSign || selectedRuleId === null || selectedRuleId === 0) {
      return;
    }

    const targetAccountId = activeAccount.contractId;
    const ruleIdToDelete = selectedRuleId;
    setRemovingRule(true);
    setNotice(null);

    const applyRemovedRuleLocally = () => {
      removeAgentSessionForRule(ruleIdToDelete, targetAccountId);
      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }
      setRecentlyRemovedRuleIds((prev) =>
        prev.includes(ruleIdToDelete) ? prev : [...prev, ruleIdToDelete]
      );
      if (justCreatedRuleId === ruleIdToDelete) {
        setJustCreatedRuleId(null);
      }
      setConfirmRemoveRule(false);
      setEditingLimits(false);

      const remaining = availableAgentRules.filter((id) => id !== ruleIdToDelete);
      setSelectedRuleId(remaining[0] ?? null);
      setPolicy(null);
    };

    try {
      const call = buildRemoveContextRuleCall({
        smartAccountId: targetAccountId,
        contextRuleId: ruleIdToDelete,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: 0, // Owner Rule #0 deletes the agent rule on-chain
        txLabel: `Remove Agent Session Rule #${ruleIdToDelete}`,
        txCategory: "agent",
        skipSummaryRefresh: true,
      });

      applyRemovedRuleLocally();
      await refreshSummaryAfterTx(targetAccountId, res.ledger);

      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "success",
          title: `Agent Rule #${ruleIdToDelete} removed on-chain`,
          message: `Deleted Rule #${ruleIdToDelete} from your smart account via Rule #0 and cleared its local session key.`,
          txHash: res.hash,
          explorerUrl: res.explorerUrl,
        });
      }
    } catch (err) {
      // Definitive on-chain check: returns true ONLY when GET /api/account/:id/rules/:ruleId confirms "absent".
      // Preserves local session key on "present", "unknown", or timeout/RPC errors.
      const confirmedGone = await verifyRuleRemovedOnChain(
        ruleIdToDelete,
        targetAccountId
      );
      if (confirmedGone) {
        applyRemovedRuleLocally();
        if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
          setNotice({
            tone: "success",
            title: `Agent Rule #${ruleIdToDelete} removed on-chain`,
            message: `Verified on-chain that Rule #${ruleIdToDelete} has been removed from your smart account and cleared its local session key.`,
          });
        }
      } else if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: `Failed to remove Rule #${ruleIdToDelete}`,
          message:
            err instanceof Error
              ? err.message
              : "remove_context_rule failed on-chain.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setRemovingRule(false);
      }
    }
  };

  const handleToggleRevoke = async () => {
    if (!activeAccount || !canSign || selectedRuleId === null || !policy?.installed) {
      return;
    }

    const targetAccountId = activeAccount.contractId;
    const targetRuleId = selectedRuleId;
    const willUnrevoke = Boolean(policy.revoked);
    setTogglingRevoke(true);
    setNotice(null);

    try {
      const call = willUnrevoke
        ? buildUnrevokeAgentPolicyCall({
            smartAccountId: targetAccountId,
            ruleId: targetRuleId,
            contracts,
          })
        : buildRevokeAgentPolicyCall({
            smartAccountId: targetAccountId,
            ruleId: targetRuleId,
            contracts,
          });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: 0, // Owner rule executes kill-switch
        txLabel: willUnrevoke
          ? `Unrevoke Agent Policy Rule #${targetRuleId}`
          : `Instant Kill-Switch: Revoke Agent Policy Rule #${targetRuleId}`,
        txCategory: "agent",
      });

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

      await loadAgentPolicy(targetAccountId, targetRuleId);

      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: willUnrevoke ? "success" : "warning",
          title: willUnrevoke
            ? `Agent Policy Rule #${targetRuleId} Restored (Unrevoked)`
            : `Instant Kill-Switch Triggered — Rule #${targetRuleId} Revoked`,
          message: willUnrevoke
            ? "The session key is active again within its remaining rolling daily budget."
            : "Any further x402 payment attempt by this session key will now fail closed on-chain with #4009 PolicyRevoked.",
          txHash: res.hash,
          explorerUrl: res.explorerUrl,
        });
      }
    } catch (err) {
      const freshPolicy = await loadAgentPolicy(targetAccountId, targetRuleId);
      const alreadyInTargetState =
        Boolean(freshPolicy?.installed) &&
        Boolean(freshPolicy?.revoked) === !willUnrevoke;
      if (alreadyInTargetState) {
        await refreshSummary(targetAccountId);
        if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
          setNotice({
            tone: willUnrevoke ? "success" : "warning",
            title: willUnrevoke
              ? `Agent Policy Rule #${targetRuleId} Restored (Unrevoked)`
              : `Instant Kill-Switch Confirmed — Rule #${targetRuleId} Revoked`,
            message: willUnrevoke
              ? "Verified on-chain that the session key is active again."
              : "Verified on-chain that this session key is revoked and will fail closed with #4009 PolicyRevoked.",
          });
        }
      } else if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: willUnrevoke ? "Unrevoke failed" : "Kill-switch revoke failed",
          message:
            err instanceof Error
              ? err.message
              : "Owner kill-switch transaction failed.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setTogglingRevoke(false);
      }
    }
  };

  const selectedRuleSession = useMemo(
    () =>
      selectedRuleId !== null && activeAccount
        ? getAgentSessionForRule(selectedRuleId, activeAccount.contractId)
        : null,
    [
      selectedRuleId,
      getAgentSessionForRule,
      activeAccount?.contractId,
      activeAccount?.agentSessionsByRule,
      activeAccount?.agentSession,
    ]
  );

  const hasLocalSessionForSelectedRule = Boolean(selectedRuleSession);

  const handlePayX402 = async (slug: "fx-brief" | "yield-brief", path: string) => {
    if (!activeAccount) {
      setNotice({
        tone: "warning",
        title: "Create an account first",
        message:
          "Create a Testnet smart account and install a session key to try live x402 payments.",
      });
      return;
    }

    const sessionToUse =
      selectedRuleSession ?? activeAccount.agentSession ?? null;

    if (!sessionToUse) {
      setNotice({
        tone: "warning",
        title: "Install a session key first",
        message:
          "Configure limits and create an expiring session key so your browser can sign x402 Smart Account auth entries.",
      });
      return;
    }

    const targetAccountId = activeAccount.contractId;
    const ruleIdToUse = selectedRuleId ?? sessionToUse.ruleId;
    const matchedSession = getAgentSessionForRule(ruleIdToUse, targetAccountId);
    if (!matchedSession) {
      const localRuleIds = Object.keys(activeAccount.agentSessionsByRule ?? {})
        .map(Number)
        .filter((id) => Number.isInteger(id))
        .sort((a, b) => b - a);
      const hint =
        localRuleIds.length > 0
          ? `This browser holds local keys for Rule ${localRuleIds.map((id) => `#${id}`).join(", ")}. Select one of those or create a new key.`
          : "Create a new session key in this browser to sign x402 requests.";
      setNotice({
        tone: "warning",
        title: `No local session key for Rule #${ruleIdToUse}`,
        message: hint,
      });
      return;
    }

    setRunningSlug(slug);
    setNotice(null);

    try {
      const response = await executeBrowserSignedX402Pay({
        endpoint: slug,
        smartAccountId: targetAccountId,
        contextRuleId: ruleIdToUse,
        agentSecret: matchedSession.secret,
        contracts,
      });

      if (response.ok && response.txHash) {
        recordSessionTx({
          hash: response.txHash,
          explorerUrl: response.explorerUrl,
          label: `x402 Paid API (${slug} · ${response.amountUsdc ?? ""} USDC · Rule #${ruleIdToUse})`,
          category: "x402",
          accountId: targetAccountId,
        });
      }

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        if (response.ok && response.txHash) {
          void refreshSummaryAfterTx(targetAccountId);
        }
        return;
      }

      setLastX402Result({ slug, endpointPath: path, response });

      if (response.ok && response.txHash) {
        await Promise.all([
          loadAgentPolicy(targetAccountId, ruleIdToUse),
          refreshSummaryAfterTx(targetAccountId),
        ]);
        window.setTimeout(() => {
          if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
            void loadAgentPolicy(targetAccountId, ruleIdToUse);
          }
        }, 2500);
      } else {
        await loadAgentPolicy(targetAccountId, ruleIdToUse);
      }
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: `x402 call to ${path} failed`,
          message:
            err instanceof Error
              ? err.message
              : "Browser-signed x402 payment failed.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setRunningSlug(null);
      }
    }
  };

  // Compute progress bar percentage safely
  const spentPercent = useMemo(() => {
    if (!policy?.installed || !policy.dailyLimit || policy.dailyLimit <= 0) {
      return 0;
    }
    const rawPct = ((policy.spentInPeriod ?? 0) / policy.dailyLimit) * 100;
    return Math.min(100, Math.max(0, rawPct));
  }, [policy]);

  const paidEndpoints = useMemo(() => {
    if (x402Info?.endpoints?.length) return x402Info.endpoints;
    return [
      {
        slug: "fx-brief",
        method: "GET",
        relativePath: "/fx-brief",
        path: "/api/x402/paid/fx-brief",
        priceUsd: "$0.01",
        priceUsdc: "0.0100000",
        amountStroops: "100000",
        asset: contracts.usdcSac,
        assetSymbol: "USDC",
        network: "stellar:testnet",
        maxTimeoutSeconds: 60,
        description:
          "Live 3-oracle Stellar Testnet FX brief from OracleGuard (USDC & XLM: Reflector CEX + RedStone + Chainlink Proxy; EURC: Reflector CEX + Reflector FX + Chainlink Proxy).",
        payTo: x402Info?.payTo ?? null,
      },
      {
        slug: "yield-brief",
        method: "GET",
        relativePath: "/yield-brief",
        path: "/api/x402/paid/yield-brief",
        priceUsd: "$0.02",
        priceUsdc: "0.0200000",
        amountStroops: "200000",
        asset: contracts.usdcSac,
        assetSymbol: "USDC",
        network: "stellar:testnet",
        maxTimeoutSeconds: 60,
        description:
          "Live XOXNO Stellar Testnet lending supply/borrow APYs & spoke liquidity utilization.",
        payTo: x402Info?.payTo ?? null,
      },
    ];
  }, [x402Info, contracts.usdcSac]);

  const refreshing = x402Loading || policyLoading;
  const receipts =
    receiptsScope === "all"
      ? allRulesReceipts
      : [...(policy?.installed ? policy.receipts ?? [] : [])].reverse().map((r) => ({
          ...r,
          ruleId: selectedRuleId ?? 0,
          assetSymbol: policy?.assetSymbol ?? "USDC",
        }));

  const isPolicyRevoked = Boolean(policy?.installed && policy.revoked);
  const isPolicyExpired = Boolean(policy?.installed && policy.expired);
  const isPolicyInactive = isPolicyRevoked || isPolicyExpired;

  const policyState =
    isPolicyRevoked && isPolicyExpired
      ? { label: "Revoked · Expired", variant: "rose" as const }
      : isPolicyRevoked
        ? { label: "Revoked", variant: "rose" as const }
        : isPolicyExpired
          ? { label: "Expired", variant: "amber" as const }
          : { label: "Active", variant: "emerald" as const };

  const expiryText = !policy?.installed
    ? ""
    : isPolicyExpired || isPolicyRevoked
      ? policy.effectiveExpiryLedger
        ? `Ledger ${policy.effectiveExpiryLedger.toLocaleString()}${isPolicyExpired ? " (expired)" : ""}`
        : "—"
      : policy.ledgersUntilExpiry !== null && policy.ledgersUntilExpiry !== undefined
        ? `${policy.ledgersUntilExpiry.toLocaleString()} ledgers left`
        : "Never";

  const ruleBusy = togglingRevoke || updatingPolicy || removingRule;

  const {
    maxRuleRemainingLedgers,
    editExpiryDisabled,
    editExpiryExceedsRuleCap,
    editExpiryTooShort,
  } = computeEditExpiryState({
    editExpiryLedgers,
    currentLedger: policy?.currentLedger ?? 0,
    ruleValidUntil: policy?.installed ? (policy.ruleValidUntil ?? null) : null,
  });

  useEffect(() => {
    if (editExpiryDisabled && editExpiryLedgers !== "") {
      setEditExpiryLedgers("");
    }
  }, [editExpiryDisabled, editExpiryLedgers]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Agents"
        subtitle="Set on-chain USDC limits for a scoped session key and test live paid API requests."
        actions={
          <Button
            variant="outline"
            size="sm"
            loading={refreshing}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => {
              void loadX402Info(true);
              void loadAgentPolicy();
            }}
          >
            Refresh
          </Button>
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="agent session keys"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      <ActionToast notice={notice} onDismiss={() => setNotice(null)} />

      {x402Error ? (
        <AlertBanner tone="error" title="Couldn't reach the payment server">
          {x402Error}
        </AlertBanner>
      ) : null}
      {x402Info && !x402Info.ready ? (
        <AlertBanner tone="warning" title="Payments are unavailable">
          The x402 facilitator isn't ready, so agent payments will fail for now.
        </AlertBanner>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        {/* Current agent */}
        <Card
          title="Agent key"
          headerAction={
            availableAgentRules.length > 1 ? (
              <select
                aria-label="Choose agent rule"
                value={selectedRuleId ?? availableAgentRules[0]}
                onChange={(e) => setSelectedRuleId(Number(e.target.value))}
                className="field !h-8 !w-auto !text-xs"
              >
                {availableAgentRules.map((id, idx) => {
                  const meta = summaryAgentRulesMap.get(id);
                  const tag =
                    meta?.revoked && meta?.expired
                      ? "Revoked · Expired"
                      : meta?.revoked
                        ? "Revoked"
                        : meta?.expired
                          ? "Expired"
                          : meta?.active
                            ? "Active"
                            : "Installed";
                  const hasKey = Boolean(getAgentSessionForRule(id));
                  return (
                    <option key={id} value={id}>
                      Rule #{id} · {tag}
                      {idx === 0 ? " (latest)" : ""}
                      {hasKey ? " · this browser" : ""}
                    </option>
                  );
                })}
              </select>
            ) : null
          }
        >
          {policyError ? (
            <AlertBanner tone="error" title="Couldn't read the policy">
              {policyError}
            </AlertBanner>
          ) : policyLoading && !policy ? (
            <div role="status" className="space-y-4">
              <span className="sr-only">Loading agent policy</span>
              <Skeleton className="h-6 w-24 rounded-full" />
              <Skeleton className="h-12 w-40 rounded-xl" />
              <Skeleton className="h-2.5 w-full rounded-full" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : !activeAccount || selectedRuleId === null || !policy?.installed ? (
            <EmptyState
              icon={<Bot className="h-5 w-5" />}
              title="No agent key yet"
              description="Set limits and create a scoped session key. It can only spend within them."
              className="!py-12"
            />
          ) : (
            <div key={policy.ruleId} className="animate-fade">
              <div className="flex items-center gap-2">
                <StatusBadge variant={policyState.variant} dot>
                  {policyState.label}
                </StatusBadge>
                <span className="text-xs text-subtle">
                  Rule #{policy.ruleId}
                  {hasLocalSessionForSelectedRule ? "" : " · key not in this browser"}
                </span>
              </div>

              <p className="mt-4 text-[40px] leading-none font-semibold tracking-[-0.03em] tabular-nums text-ink">
                {isPolicyInactive
                  ? "0.00"
                  : trimUsdcDecimals(policy.remainingDailyBudgetFormatted, "0.00")}
                <span className="ml-2 text-base font-medium tracking-normal text-subtle">
                  {policy.assetSymbol ?? "USDC"}{" "}
                  {isPolicyInactive ? "available" : "left today"}
                </span>
              </p>
              {isPolicyInactive ? (
                <p className="mt-1.5 text-xs text-subtle">
                  {isPolicyRevoked && isPolicyExpired
                    ? "Revoked and expired — create a new key or remove this rule."
                    : isPolicyExpired
                      ? "Expired — create a new key or remove this rule."
                      : "Revoked — restore access to resume spending within today's remaining limit."}
                </p>
              ) : null}
              <div
                className="mt-4 h-2.5 overflow-hidden rounded-full bg-sunken"
                role="progressbar"
                aria-valuenow={Math.round(spentPercent)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Daily budget used"
              >
                <div
                  className={cx(
                    "h-full rounded-full transition-[width] duration-700 ease-out-soft",
                    isPolicyInactive
                      ? "bg-bad"
                      : spentPercent >= 85
                        ? "bg-warn"
                        : "bg-accent"
                  )}
                  style={{ width: `${spentPercent}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs tabular-nums text-subtle">
                {trimUsdcDecimals(policy.spentInPeriodFormatted, "0")} of{" "}
                {trimUsdcDecimals(policy.dailyLimitFormatted, "0")} {policy.assetSymbol ?? "USDC"}{" "}
                spent{isPolicyInactive ? " before deactivation" : ""}
              </p>

              <div className="mt-3 divide-y divide-line border-t border-line">
                <DetailRow label="Per payment, at most">
                  <span className="tabular-nums">
                    {trimUsdcDecimals(policy.maxPerTxFormatted, "0")}{" "}
                    {policy.assetSymbol ?? "USDC"}
                  </span>
                </DetailRow>
                <DetailRow label={isPolicyExpired || isPolicyRevoked ? "Valid until" : "Expires"}>
                  <span className="tabular-nums">{expiryText}</span>
                </DetailRow>
              </div>

              <div className="mt-3 space-y-2">
                {isPolicyExpired ? (
                  <p className="rounded-xl bg-sunken px-3 py-2 text-center text-xs text-subtle">
                    Rule expired on-chain and cannot be restored. Remove it or create a new key.
                  </p>
                ) : (
                  <Button
                    variant={isPolicyRevoked ? "emerald" : "danger"}
                    fullWidth
                    loading={togglingRevoke}
                    disabled={!canSign || ruleBusy}
                    icon={
                      isPolicyRevoked ? (
                        <RotateCcw className="h-4 w-4" />
                      ) : (
                        <Ban className="h-4 w-4" />
                      )
                    }
                    onClick={() => void handleToggleRevoke()}
                  >
                    {isPolicyRevoked ? "Restore access" : "Revoke access now"}
                  </Button>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canSign || ruleBusy || isPolicyExpired}
                    icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
                    onClick={handleOpenEditLimits}
                  >
                    {editingLimits ? "Close editor" : "Edit limits"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canSign || ruleBusy || selectedRuleId === 0}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={() => {
                      setEditingLimits(false);
                      setConfirmRemoveRule((v) => !v);
                    }}
                  >
                    Remove rule
                  </Button>
                </div>
              </div>

              {/* Inline Edit Limits form (`MeridianAgentPolicy.update_policy` via Rule #0) */}
              <Expander open={editingLimits}>
                <form
                  onSubmit={handleUpdatePolicy}
                  className="mt-3 space-y-3 rounded-xl bg-sunken p-3.5"
                >
                  <p className="text-xs font-semibold text-ink">
                    Edit Rule #{policy.ruleId} limits in place
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="min-w-0">
                      <label htmlFor="edit-agent-max-tx" className="field-label">
                        Per payment (USDC)
                      </label>
                      <input
                        id="edit-agent-max-tx"
                        type="text"
                        inputMode="decimal"
                        required
                        value={editMaxPerTx}
                        onChange={(e) => setEditMaxPerTx(e.target.value)}
                        className="field mono-num !h-9"
                      />
                    </div>
                    <div className="min-w-0">
                      <label htmlFor="edit-agent-daily" className="field-label">
                        Per day (USDC)
                      </label>
                      <input
                        id="edit-agent-daily"
                        type="text"
                        inputMode="decimal"
                        required
                        value={editDailyLimit}
                        onChange={(e) => setEditDailyLimit(e.target.value)}
                        className="field mono-num !h-9"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="edit-agent-expiry" className="field-label">
                      {policy.ruleValidUntil
                        ? "Shorten expiry (optional, ledgers from now)"
                        : "Policy expiry (ledgers from now)"}
                    </label>
                    <input
                      id="edit-agent-expiry"
                      type="number"
                      min={0}
                      max={maxRuleRemainingLedgers ?? 100000}
                      disabled={editExpiryDisabled}
                      value={editExpiryDisabled ? "" : editExpiryLedgers}
                      onChange={(e) => setEditExpiryLedgers(e.target.value)}
                      placeholder={
                        editExpiryDisabled
                          ? "Immutable rule cap (< 10 ledgers left)"
                          : policy.ruleValidUntil
                            ? `Max ${maxRuleRemainingLedgers?.toLocaleString() ?? ""} (leave blank to keep)`
                            : "0 = no policy-level expiry"
                      }
                      className="field mono-num !h-9 disabled:opacity-55"
                    />
                    {editExpiryExceedsRuleCap && maxRuleRemainingLedgers !== null ? (
                      <p className="mt-1 text-[11px] leading-relaxed text-bad">
                        Cannot extend beyond Rule #{policy.ruleId}&apos;s immutable on-chain cap (
                        {maxRuleRemainingLedgers.toLocaleString()} ledgers left, ledger{" "}
                        {policy.ruleValidUntil?.toLocaleString()}). Enter ≤{" "}
                        {maxRuleRemainingLedgers.toLocaleString()} to shorten it, or create a new
                        agent key for a longer lifetime.
                      </p>
                    ) : editExpiryTooShort ? (
                      <p className="mt-1 text-[11px] leading-relaxed text-bad">
                        Enter at least 10 ledgers from now, or leave blank to keep the current cap.
                      </p>
                    ) : (
                    <p className="mt-1 text-[11px] leading-relaxed text-subtle">
                        {policy.ruleValidUntil
                          ? `Outer Rule #${policy.ruleId} expiry (ledger ${policy.ruleValidUntil.toLocaleString()}, ~${maxRuleRemainingLedgers?.toLocaleString() ?? 0} ledgers left) is immutable on-chain — leave blank to keep current expiry${policy.expiryLedger && policy.expiryLedger > 0 ? ` (policy expiry ledger ${policy.expiryLedger.toLocaleString()})` : ""}, enter a smaller value to shorten, or create a new key to extend.`
                          : "Enter ledgers from now (min 10), leave blank to keep current expiry, or enter 0 to clear policy-level expiry."}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="submit"
                      size="sm"
                      loading={updatingPolicy}
                      disabled={!canSign || editExpiryExceedsRuleCap || editExpiryTooShort}
                    >
                      Save limits
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={updatingPolicy}
                      onClick={() => setEditingLimits(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              </Expander>

              {/* Inline Remove Rule confirmation (`remove_context_rule` via Rule #0) */}
              <Expander open={confirmRemoveRule}>
                <div className="mt-3 space-y-2.5 rounded-xl bg-bad-soft p-3.5 text-xs">
                  <p className="font-semibold text-ink">
                    Remove Rule #{policy.ruleId} on-chain?
                  </p>
                  <p className="leading-relaxed text-muted">
                    Calls <span className="mono-num">remove_context_rule({policy.ruleId})</span>{" "}
                    via Rule #0 to delete this agent rule and uninstall its policy on-chain.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="danger"
                      size="sm"
                      loading={removingRule}
                      disabled={!canSign}
                      onClick={() => void handleRemoveSelectedRule()}
                    >
                      Remove
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={removingRule}
                      onClick={() => setConfirmRemoveRule(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              </Expander>

              <p className="mt-2.5 text-center text-xs text-subtle">
                Only you (Rule #0) can revoke, edit, or remove this rule. The session key can&apos;t.
              </p>
            </div>
          )}
        </Card>

        {/* New agent key */}
        <Card title="Create new agent key">
          <form onSubmit={handleInstallPolicy} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor="agent-max-tx" className="field-label">
                  Per payment (USDC)
                </label>
                <input
                  id="agent-max-tx"
                  type="text"
                  inputMode="decimal"
                  required
                  value={maxPerTxUsdc}
                  onChange={(e) => setMaxPerTxUsdc(e.target.value)}
                  className="field mono-num"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="agent-daily-limit" className="field-label">
                  Per day (USDC)
                </label>
                <input
                  id="agent-daily-limit"
                  type="text"
                  inputMode="decimal"
                  required
                  value={dailyLimitUsdc}
                  onChange={(e) => setDailyLimitUsdc(e.target.value)}
                  className="field mono-num"
                />
              </div>
            </div>
            <p className="text-xs text-subtle">
              The default $0.015 cap allows the $0.01 request below and blocks the $0.02 one.
            </p>
            <div>
              <label htmlFor="agent-lifetime" className="field-label">
                Key expires after (ledgers)
              </label>
              <input
                id="agent-lifetime"
                type="number"
                min={20}
                max={100000}
                required
                value={lifetimeLedgers}
                onChange={(e) => setLifetimeLedgers(e.target.value)}
                className="field mono-num"
              />
              <p className="mt-1 text-xs text-subtle">1,000 ledgers is about 83 minutes.</p>
            </div>
            <details>
              <summary className="text-[13px] font-medium text-muted hover:text-ink">
                Allowed merchant
              </summary>
              <input
                id="agent-merchant"
                type="text"
                aria-label="Allowed merchant address"
                value={merchantOverride}
                onChange={(e) => setMerchantOverride(e.target.value)}
                placeholder="Filled in from the payment server"
                className="field mono-num mt-2 !text-xs"
              />
            </details>

            {previousActiveRuleId !== null ? (
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-sunken px-3 py-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={removePreviousRule}
                  onChange={(e) => setRemovePreviousRule(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-line-strong"
                />
                <span className="min-w-0">
                  <span className="block font-medium text-ink">
                    Remove previous Rule #{previousActiveRuleId} after creating the new key
                  </span>
                  <span className="mt-0.5 block leading-relaxed text-subtle">
                    Deletes Rule #{previousActiveRuleId} on-chain in a second Rule #0 transaction.
                    Leave unchecked to keep both rules; older keys stay saved in this browser.
                  </span>
                </span>
              </label>
            ) : null}

            <Button type="submit" fullWidth loading={installing} disabled={!canSign}>
              {installing ? "Creating key…" : "Create agent key"}
            </Button>
          </form>
        </Card>
      </div>

      {/* Paid APIs */}
      <Card
        title="Try a paid request"
        subtitle="UI-triggered calls to Meridian's live HTTP 402 endpoints (no background LLM). Signed in your browser."
        padding="none"
      >
        <ul className="divide-y divide-line">
          {paidEndpoints.map((ep) => {
            const slug = ep.slug === "yield-brief" ? "yield-brief" : "fx-brief";
            const eligibility = evaluateX402EndpointEligibility({
              policy,
              endpoint: ep,
              serverPayTo: x402Info?.payTo ?? null,
            });
            const Icon = slug === "fx-brief" ? Coins : TrendingUp;

            return (
              <li key={ep.slug} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sunken text-muted">
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">
                    {slug === "fx-brief" ? "Exchange rate report" : "Lending rate report"}
                  </p>
                  <p className="text-xs text-subtle">
                    <span className="mono-num">{ep.path}</span>
                    {policy?.installed ? (
                      <span
                        className={cx(
                          "ml-2",
                          eligibility.willBeRefused ? "text-bad" : "text-ok"
                        )}
                      >
                        {eligibility.statusLabel}
                      </span>
                    ) : null}
                  </p>
                </div>
                <Button
                  variant={eligibility.willBeRefused ? "outline" : "primary"}
                  size="sm"
                  loading={runningSlug === slug}
                  disabled={!hasLocalSessionForSelectedRule || runningSlug !== null}
                  onClick={() => void handlePayX402(slug, ep.path)}
                >
                  {eligibility.buttonLabel}
                </Button>
              </li>
            );
          })}
        </ul>

        <Expander open={Boolean(lastX402Result) || runningSlug !== null}>
          <div className="border-t border-line p-5">
            {runningSlug !== null ? (
              <div role="status" className="space-y-3">
                <p className="text-[13px] text-subtle">Requesting, signing and settling…</p>
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-24 w-full rounded-xl" />
              </div>
            ) : lastX402Result ? (
              <div className="animate-rise space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {lastX402Result.response.ok ? (
                    <CheckCircle2 className="h-5 w-5 text-ok" />
                  ) : (
                    <ShieldCheck className="h-5 w-5 text-bad" />
                  )}
                  <p className="text-sm font-semibold text-ink">
                    {lastX402Result.response.ok
                      ? `Paid ${lastX402Result.response.amountUsdc} USDC`
                      : `Refused on-chain${lastX402Result.response.errorCode ? ` #${lastX402Result.response.errorCode}` : ""} ${lastX402Result.response.errorName ?? ""}`}
                  </p>
                  <span className="text-xs text-subtle">
                    HTTP {lastX402Result.response.ok ? 200 : lastX402Result.response.status} ·{" "}
                    {lastX402Result.endpointPath}
                  </span>
                </div>
                <p className="text-xs text-subtle">
                  402 payment required → signed in browser →{" "}
                  {lastX402Result.response.ok
                    ? `settled by ${lastX402Result.response.facilitatorMode || "x402"} → data returned`
                    : "blocked by the policy"}
                </p>
                {lastX402Result.response.ok ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      {lastX402Result.response.txHash ? (
                        <TxHashLink
                          hash={lastX402Result.response.txHash}
                          explorerUrl={lastX402Result.response.explorerUrl}
                        />
                      ) : null}
                      {lastX402Result.response.payTo ? (
                        <AddressPill label="To" address={lastX402Result.response.payTo} />
                      ) : null}
                    </div>
                    {lastX402Result.response.paidData ? (
                      <details>
                        <summary className="text-[13px] font-medium text-muted hover:text-ink">
                          View the data you paid for
                        </summary>
                        <pre className="meridian-scroll mt-2 max-h-72 overflow-auto rounded-xl bg-sunken p-4 text-xs leading-relaxed text-ink">
                          {JSON.stringify(lastX402Result.response.paidData, null, 2)}
                        </pre>
                      </details>
                    ) : null}
                  </>
                ) : (
                  <>
                    <p className="text-[13px] leading-relaxed text-muted">
                      {lastX402Result.response.message ||
                        "The policy blocked this payment. No USDC moved and no data was released."}
                    </p>
                    {lastX402Result.response.diagnostics?.length ? (
                      <details>
                        <summary className="text-[13px] font-medium text-muted hover:text-ink">
                          Soroban diagnostics
                        </summary>
                        <pre className="meridian-scroll mt-2 max-h-48 overflow-auto rounded-xl bg-sunken p-3 text-[11px] text-muted">
                          {lastX402Result.response.diagnostics.join("\n")}
                        </pre>
                      </details>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </div>
        </Expander>
      </Card>

      <Card
        title="Payments made"
        padding="none"
        headerAction={
          availableAgentRules.length > 1 ? (
            <Segmented
              ariaLabel="Receipt rule scope"
              value={receiptsScope}
              onChange={setReceiptsScope}
              options={[
                { value: "selected", label: `Rule #${selectedRuleId ?? availableAgentRules[0]}` },
                { value: "all", label: "All rules" },
              ]}
            />
          ) : null
        }
      >
        {(receiptsScope === "all" && allReceiptsLoading) || (policyLoading && !policy) ? (
          <SkeletonRows rows={3} label="Loading receipts" className="px-5" />
        ) : receipts.length === 0 ? (
          <EmptyState
            icon={<Receipt className="h-5 w-5" />}
            title="No payments yet"
            description="Settled agent payments are recorded on-chain and listed here."
          />
        ) : (
          <ul key={receiptsScope} className="stagger divide-y divide-line">
            {receipts.map((rcp) => (
              <ActivityRow
                key={`${rcp.ruleId}-${rcp.seq}-${rcp.ledger}`}
                icon={<LineChart className="h-4 w-4" />}
                title={
                  <span className="tabular-nums">
                    {rcp.amountFormatted} {rcp.assetSymbol}
                  </span>
                }
                meta={`Rule #${rcp.ruleId} · payment ${rcp.seq} · ${formatUnixTimestamp(rcp.timestamp)} · ledger ${rcp.ledger.toLocaleString()}`}
                trailing={<AddressPill address={rcp.recipient} explorerUrl={rcp.recipientExplorerUrl} />}
              />
            ))}
          </ul>
        )}
      </Card>

      <Disclosure title="How this is wired">
        <div className="divide-y divide-line">
          <DetailRow label="Facilitator">
            {x402Info?.facilitator.mode === "openzeppelin_channels"
              ? "OZ Channels Testnet"
              : x402Info?.facilitator.mode || "Checking…"}
          </DetailRow>
          <DetailRow label="Fees sponsored">
            {x402Info?.facilitator.areFeesSponsored ? "Yes, 0 XLM" : "Pending"}
          </DetailRow>
          <DetailRow label="Policy events in enforce()">None</DetailRow>
          <DetailRow label="Policy contract">
            <AddressPill
              address={contracts.agentPolicyId}
              explorerUrl={contractExplorerUrl(contracts.agentPolicyId)}
            />
          </DetailRow>
          {x402Info?.payTo ? (
            <DetailRow label="Server merchant">
              <AddressPill address={x402Info.payTo} explorerUrl={x402Info.merchant?.explorerUrl} />
            </DetailRow>
          ) : null}
          {policy?.installed
            ? (policy.allowedMerchants ?? []).map((merchant) => (
                <DetailRow key={merchant} label="Allowed merchant">
                  <AddressPill address={merchant} explorerUrl={accountExplorerUrl(merchant)} />
                </DetailRow>
              ))
            : null}
          {selectedRuleSession?.publicKey ? (
            <DetailRow label="Session public key">
              <AddressPill address={selectedRuleSession.publicKey} />
            </DetailRow>
          ) : null}
        </div>
        <Link to="/docs" className="link mt-3 inline-block text-[13px]">
          x402 and policy specification
        </Link>
      </Disclosure>
    </div>
  );
}

export default AgentsPage;
