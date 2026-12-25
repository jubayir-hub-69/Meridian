import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  Ban,
  Bot,
  CheckCircle2,
  KeyRound,
  Play,
  Receipt,
  RefreshCw,
  RotateCcw,
  Terminal,
} from "lucide-react";
import {
  fetchAgentPolicy,
  fetchX402Info,
  type AgentPolicyData,
  type X402AgentPayResponse,
  type X402InfoData,
} from "../lib/api";
import {
  accountExplorerUrl,
  buildAddContextRuleTx,
  buildRevokeAgentPolicyCall,
  buildUnrevokeAgentPolicyCall,
  contractExplorerUrl,
  executeBrowserSignedX402Pay,
  generateAgentSessionKeypair,
  toStroops,
} from "../lib/stellar";
import { useMeridian } from "../context/MeridianContext";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  EmptyState,
  PageHeader,
  SectionDivider,
  SmartAccountRequiredBanner,
  Spinner,
  StatusBadge,
  TxHashLink,
} from "../components/UiPrimitives";

interface ActionNotice {
  tone: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  txHash?: string;
  explorerUrl?: string;
}

function extractRuleIdFromReturnValue(val: unknown): number | null {
  if (typeof val === "number" && Number.isInteger(val) && val >= 0) return val;
  if (typeof val === "bigint" && val >= 0n) return Number(val);
  if (val && typeof val === "object" && "id" in val) {
    const rawId = (val as { id: unknown }).id;
    if (typeof rawId === "number" && Number.isInteger(rawId) && rawId >= 0) {
      return rawId;
    }
    if (typeof rawId === "bigint" && rawId >= 0n) return Number(rawId);
  }
  return null;
}

function formatUnixTimestamp(ts: number): string {
  if (!ts || ts <= 0) return "—";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return String(ts);
  }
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
    updateActiveAccount,
    executeSmartAccountCall,
    recordSessionTx,
    refreshSummary,
    refreshSummaryAfterTx,
  } = useMeridian();

  const [x402Info, setX402Info] = useState<X402InfoData | null>(null);
  const [x402Loading, setX402Loading] = useState<boolean>(true);
  const [x402Error, setX402Error] = useState<string | null>(null);

  // Policy config form state
  const [maxPerTxUsdc, setMaxPerTxUsdc] = useState<string>("0.015");
  const [dailyLimitUsdc, setDailyLimitUsdc] = useState<string>("0.05");
  const [lifetimeLedgers, setLifetimeLedgers] = useState<string>("1000");
  const [merchantOverride, setMerchantOverride] = useState<string>("");

  // Selected on-chain rule & live policy telemetry
  const [selectedRuleId, setSelectedRuleId] = useState<number | null>(null);
  const [policy, setPolicy] = useState<AgentPolicyData | null>(null);
  const [policyLoading, setPolicyLoading] = useState<boolean>(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const policyReqSeqRef = useRef<number>(0);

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

  // Clear stale policy, notice, receipts & selection immediately whenever the active account changes
  useEffect(() => {
    policyReqSeqRef.current += 1;
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      noticeAccountRef.current = currId;
    }
    setSelectedRuleId(activeAccount?.agentSession?.ruleId ?? null);
    setPolicy(null);
    setPolicyError(null);
    setLastX402Result(null);
    setReceiptsScope("selected");
    setAllRulesReceipts([]);
  }, [activeAccount?.contractId]);

  // Discover all agent session rule IDs from live summary + local session state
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

  const availableAgentRules = useMemo(() => {
    const rules = summary?.smartAccount.agentSessionRules ?? [];
    const ids = new Set<number>(rules.map((r) => r.id));
    if (activeAccount?.agentSession?.ruleId !== undefined) {
      ids.add(activeAccount.agentSession.ruleId);
    }
    return Array.from(ids).sort((a, b) => b - a);
  }, [summary?.smartAccount.agentSessionRules, activeAccount?.agentSession?.ruleId]);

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
    if (activeAccount.agentSession?.ruleId !== undefined) {
      setSelectedRuleId(activeAccount.agentSession.ruleId);
    } else if (availableAgentRules.length > 0) {
      const firstActive = availableAgentRules.find(
        (id) => summaryAgentRulesMap.get(id)?.active
      );
      setSelectedRuleId(firstActive ?? availableAgentRules[0]);
    } else {
      setSelectedRuleId(null);
      setPolicy(null);
    }
  }, [activeAccount, availableAgentRules, selectedRuleId, summaryAgentRulesMap]);

  const loadAgentPolicy = useCallback(
    async (contractIdOverride?: string, ruleIdOverride?: number | null) => {
      const saId = contractIdOverride ?? activeAccount?.contractId;
      const rId =
        ruleIdOverride !== undefined ? ruleIdOverride : selectedRuleId;
      const reqSeq = ++policyReqSeqRef.current;

      if (!saId || rId === null) {
        setPolicy(null);
        setPolicyError(null);
        setPolicyLoading(false);
        return null;
      }

      setPolicy((prev) => (prev && prev.ruleId === rId ? prev : null));
      setPolicyLoading(true);
      setPolicyError(null);
      try {
        const res = await fetchAgentPolicy(saId, rId);
        if (policyReqSeqRef.current !== reqSeq) {
          return res.data;
        }
        setPolicy(res.data);
        return res.data;
      } catch (err) {
        if (policyReqSeqRef.current !== reqSeq) {
          return null;
        }
        setPolicyError(
          err instanceof Error
            ? err.message
            : "Failed to read MeridianAgentPolicy telemetry"
        );
        return null;
      } finally {
        if (policyReqSeqRef.current === reqSeq) {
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
  // Reads directly from already-loaded `summary.smartAccount.agentSessionRules` first for 0ms instant display,
  // fetching `/api/agents/:sa/:ruleId` only for any rule whose policy wasn't attached in summary.
  const loadAllRulesReceipts = useCallback(async () => {
    const saId = activeAccount?.contractId;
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
      setAllReceiptsLoading(false);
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

    setInstalling(true);
    setNotice(null);
    setLastX402Result(null);

    try {
      const prevMaxRuleId = availableAgentRules.reduce(
        (max, id) => (id > max ? id : max),
        -1
      );
      const sessionKp = generateAgentSessionKeypair();
      const baseLedger = summaryLedger ?? healthLedger ?? 6_400_000;
      const validUntilLedger = baseLedger + lifetime;

      const call = buildAddContextRuleTx({
        mode: "agent",
        smartAccountId: activeAccount.contractId,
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
      let refreshedSummary = await refreshSummary(activeAccount.contractId);

      // If returnValue was unavailable and RPC replica lagged 1 ledger, poll briefly for the new rule ID
      for (let attempt = 1; attempt <= 3 && assignedRuleId === null; attempt += 1) {
        const agentRules = refreshedSummary?.smartAccount.agentSessionRules ?? [];
        const newestRule = agentRules.reduce(
          (max, r) => (r.id > max ? r.id : max),
          -1
        );
        if (newestRule > prevMaxRuleId) {
          assignedRuleId = newestRule;
          break;
        }
        await new Promise((r) => setTimeout(r, 1200));
        refreshedSummary = await refreshSummary(activeAccount.contractId);
      }

      if (assignedRuleId === null) {
        const agentRules = refreshedSummary?.smartAccount.agentSessionRules ?? [];
        if (agentRules.length > 0) {
          assignedRuleId = agentRules.reduce(
            (max, r) => (r.id > max ? r.id : max),
            agentRules[0].id
          );
        } else {
          assignedRuleId =
            (refreshedSummary?.smartAccount.contextRulesCount ?? 2) - 1;
        }
      }

      recordSessionTx({
        hash: res.hash,
        explorerUrl: res.explorerUrl,
        label: `Install x402 Agent Policy Rule #${assignedRuleId} (max $${maxPerTxUsdc}/tx)`,
        category: "agent",
        accountId: activeAccount.contractId,
        ledger: res.ledger,
        sponsorMode: res.sponsorMode,
      });

      updateActiveAccount({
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

      setSelectedRuleId(assignedRuleId);
      // If selectedRuleId was already equal to assignedRuleId, load directly;
      // otherwise let the selectedRuleId effect run a single non-cancelled fetch.
      if (selectedRuleId === assignedRuleId) {
        void loadAgentPolicy(activeAccount.contractId, assignedRuleId);
      }

      setNotice({
        tone: "success",
        title: `Agent Session Rule #${assignedRuleId} Installed`,
        message: `Key ${sessionKp.publicKey.slice(0, 8)}... locked to USDC · max $${maxPerTxUsdc}/tx · $${dailyLimitUsdc}/day.`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Failed to install agent policy",
        message:
          err instanceof Error
            ? err.message
            : "Could not attach MeridianAgentPolicy to Smart Account.",
      });
    } finally {
      setInstalling(false);
    }
  };

  const handleToggleRevoke = async () => {
    if (!activeAccount || !canSign || selectedRuleId === null || !policy?.installed) {
      return;
    }

    const willUnrevoke = Boolean(policy.revoked);
    setTogglingRevoke(true);
    setNotice(null);

    try {
      const call = willUnrevoke
        ? buildUnrevokeAgentPolicyCall({
            smartAccountId: activeAccount.contractId,
            ruleId: selectedRuleId,
            contracts,
          })
        : buildRevokeAgentPolicyCall({
            smartAccountId: activeAccount.contractId,
            ruleId: selectedRuleId,
            contracts,
          });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        ruleId: 0, // Owner rule executes kill-switch
        txLabel: willUnrevoke
          ? `Unrevoke Agent Policy Rule #${selectedRuleId}`
          : `Instant Kill-Switch: Revoke Agent Policy Rule #${selectedRuleId}`,
        txCategory: "agent",
      });

      await loadAgentPolicy(activeAccount.contractId, selectedRuleId);

      setNotice({
        tone: willUnrevoke ? "success" : "warning",
        title: willUnrevoke
          ? `Agent Policy Rule #${selectedRuleId} Restored (Unrevoked)`
          : `Instant Kill-Switch Triggered — Rule #${selectedRuleId} Revoked`,
        message: willUnrevoke
          ? "The agent session key is active again within its remaining rolling daily budget."
          : "Any further x402 payment attempt by this agent key will now fail closed on-chain with #4009 PolicyRevoked.",
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: willUnrevoke ? "Unrevoke failed" : "Kill-switch revoke failed",
        message:
          err instanceof Error
            ? err.message
            : "Owner kill-switch transaction failed.",
      });
    } finally {
      setTogglingRevoke(false);
    }
  };

  const hasLocalSessionForSelectedRule = Boolean(
    activeAccount?.agentSession &&
      selectedRuleId !== null &&
      activeAccount.agentSession.ruleId === selectedRuleId
  );

  const handlePayX402 = async (slug: "fx-brief" | "yield-brief", path: string) => {
    if (!activeAccount || !activeAccount.agentSession) {
      setNotice({
        tone: "warning",
        title: "Install an Agent Session first",
        message:
          "Configure and install an expiring Agent Session Key on the left so the agent can sign x402 Smart Account auth entries.",
      });
      return;
    }

    const ruleIdToUse = selectedRuleId ?? activeAccount.agentSession.ruleId;
    if (activeAccount.agentSession.ruleId !== ruleIdToUse) {
      setNotice({
        tone: "warning",
        title: `No local session key for Rule #${ruleIdToUse}`,
        message: `Your browser holds the Ed25519 agent key for Rule #${activeAccount.agentSession.ruleId}. Select Rule #${activeAccount.agentSession.ruleId} or install a fresh agent session.`,
      });
      return;
    }

    setRunningSlug(slug);
    setNotice(null);

    try {
      const response = await executeBrowserSignedX402Pay({
        endpoint: slug,
        smartAccountId: activeAccount.contractId,
        contextRuleId: ruleIdToUse,
        agentSecret: activeAccount.agentSession.secret,
        contracts,
      });

      setLastX402Result({ slug, endpointPath: path, response });

      if (response.ok && response.txHash) {
        recordSessionTx({
          hash: response.txHash,
          explorerUrl: response.explorerUrl,
          label: `x402 Paid API (${slug} · ${response.amountUsdc ?? ""} USDC · Rule #${ruleIdToUse})`,
          category: "x402",
        });
        await Promise.all([
          loadAgentPolicy(activeAccount.contractId, ruleIdToUse),
          refreshSummaryAfterTx(activeAccount.contractId),
        ]);
        window.setTimeout(() => {
          void loadAgentPolicy(activeAccount.contractId, ruleIdToUse);
        }, 2500);
      } else {
        await loadAgentPolicy(activeAccount.contractId, ruleIdToUse);
      }
    } catch (err) {
      setNotice({
        tone: "error",
        title: `x402 call to ${path} failed`,
        message:
          err instanceof Error
            ? err.message
            : "Browser-signed x402 payment failed.",
      });
    } finally {
      setRunningSlug(null);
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

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Agents · x402 Protocol"
        title="AI Agent Sessions & Paid APIs"
        subtitle="Bounded agent keys with per-tx caps, rolling daily limits, allowlists, and owner kill-switch."
        badge={
          x402Info ? (
            <StatusBadge variant={x402Info.ready ? "emerald" : "rose"} dot>
              {x402Info.ready
                ? `x402 Live (${x402Info.facilitator.mode})`
                : "x402 Facilitator Unavailable"}
            </StatusBadge>
          ) : null
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            loading={x402Loading || policyLoading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => {
              void loadX402Info(true);
              void loadAgentPolicy();
            }}
          >
            Refresh Telemetry
          </Button>
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="x402 Agent Policies & Paid APIs"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      {notice ? (
        <AlertBanner
          tone={notice.tone}
          title={notice.title}
          onDismiss={() => setNotice(null)}
          action={
            notice.txHash ? (
              <TxHashLink
                hash={notice.txHash}
                explorerUrl={notice.explorerUrl}
                label="Testnet Tx"
              />
            ) : undefined
          }
        >
          {notice.message}
        </AlertBanner>
      ) : null}

      {x402Error ? (
        <AlertBanner tone="error" title="x402 Server Telemetry Error">
          {x402Error}
        </AlertBanner>
      ) : null}

      {/* Live x402 Facilitator & Merchant Banner */}
      <Card padding="sm" className="bg-slate-50/70">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <StatusBadge variant={x402Info?.ready ? "emerald" : "amber"} dot>
              Facilitator:{" "}
              {x402Info?.facilitator.mode === "openzeppelin_channels"
                ? "OZ Channels Testnet"
                : x402Info?.facilitator.mode || "Checking..."}
            </StatusBadge>
            <StatusBadge variant="indigo">
              Fees Sponsored: {x402Info?.facilitator.areFeesSponsored ? "Yes (0 XLM)" : "Pending"}
            </StatusBadge>
            <StatusBadge variant="neutral">Zero Events in enforce()</StatusBadge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {x402Info?.payTo ? (
              <AddressPill
                label="x402 Merchant"
                address={x402Info.payTo}
                explorerUrl={x402Info.merchant?.explorerUrl}
              />
            ) : null}
            <AddressPill
              label="Policy"
              address={contracts.agentPolicyId}
              explorerUrl={contractExplorerUrl(contracts.agentPolicyId)}
            />
          </div>
        </div>
      </Card>

      {/* Section 1: Configure & Install Policy + Live Telemetry */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Configure & Install */}
        <div className="min-w-0 lg:col-span-5">
          <Card
            title="1. Install Agent Policy"
            subtitle="Creates an expiring Ed25519 key scoped to Circle USDC."
          >
            <form onSubmit={handleInstallPolicy} className="space-y-4">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="min-w-0">
                  <label
                    htmlFor="agent-max-tx"
                    className="mb-1.5 block text-xs font-medium text-slate-700"
                  >
                    Per-Tx Cap (USDC)
                  </label>
                  <input
                    id="agent-max-tx"
                    type="text"
                    inputMode="decimal"
                    required
                    value={maxPerTxUsdc}
                    onChange={(e) => setMaxPerTxUsdc(e.target.value)}
                    className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A]"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    $0.015 passes $0.01 fx-brief and refuses $0.02 yield-brief
                    (#4019).
                  </p>
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="agent-daily-limit"
                    className="mb-1.5 block text-xs font-medium text-slate-700"
                  >
                    Daily Limit (USDC)
                  </label>
                  <input
                    id="agent-daily-limit"
                    type="text"
                    inputMode="decimal"
                    required
                    value={dailyLimitUsdc}
                    onChange={(e) => setDailyLimitUsdc(e.target.value)}
                    className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A]"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Rolling 24h window (17,280 ledgers).
                  </p>
                </div>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor="agent-lifetime"
                  className="mb-1.5 block text-xs font-medium text-slate-700"
                >
                  Session Expiry (Ledgers from now)
                </label>
                <input
                  id="agent-lifetime"
                  type="number"
                  min={20}
                  max={100000}
                  required
                  value={lifetimeLedgers}
                  onChange={(e) => setLifetimeLedgers(e.target.value)}
                  className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A]"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  1,000 ledgers ≈ 83 minutes on Stellar Testnet.
                </p>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor="agent-merchant"
                  className="mb-1.5 block text-xs font-medium text-slate-700"
                >
                  Allowlisted Merchant (payTo)
                </label>
                <input
                  id="agent-merchant"
                  type="text"
                  required
                  value={merchantOverride}
                  onChange={(e) => setMerchantOverride(e.target.value)}
                  placeholder="Loaded automatically from GET /api/x402/info"
                  className="mono-num w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-800 focus:border-[#1E3A8A] focus:bg-white"
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                fullWidth
                loading={installing}
                disabled={!canSign}
                icon={<KeyRound className="h-4 w-4" />}
              >
                Create Session Key & Install Policy
              </Button>
            </form>
          </Card>
        </div>

        {/* Live Policy Telemetry & Kill-Switch */}
        <div className="min-w-0 lg:col-span-7">
          <Card
            title="2. Policy Telemetry & Kill-Switch"
            subtitle="Live on-chain caps, rolling spend, and owner revoke control."
            headerAction={
              availableAgentRules.length > 0 ? (
                <StatusBadge variant="neutral">
                  {availableAgentRules.length === 1
                    ? `Rule #${availableAgentRules[0]}`
                    : `${availableAgentRules.length} On-Chain Rules`}
                </StatusBadge>
              ) : null
            }
          >
            {/* Compact Rule Switcher Bar (prevents header squeeze/overlap even with 10+ historical rules) */}
            {availableAgentRules.length > 1 ? (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs">
                <label
                  htmlFor="agent-rule-selector"
                  className="font-medium text-slate-600"
                >
                  Inspecting Agent Rule
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    id="agent-rule-selector"
                    value={selectedRuleId ?? availableAgentRules[0]}
                    onChange={(e) => setSelectedRuleId(Number(e.target.value))}
                    className="mono-num rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-900 focus:border-[#1E3A8A]"
                  >
                    {availableAgentRules.map((id, idx) => {
                      const meta = summaryAgentRulesMap.get(id);
                      const statusTag = meta?.revoked
                        ? "Revoked"
                        : meta?.expired
                          ? "Expired"
                          : meta?.active
                            ? "Active"
                            : "Installed";
                      const isLocal = activeAccount?.agentSession?.ruleId === id;
                      return (
                        <option key={id} value={id}>
                          Rule #{id} · {statusTag}
                          {idx === 0 ? " (Latest)" : ""}
                          {isLocal ? " · Browser Key" : ""}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>
            ) : null}
            {policyError ? (
              <AlertBanner tone="error" title="Policy read error">
                {policyError}
              </AlertBanner>
            ) : policyLoading && !policy ? (
              <div className="flex items-center justify-center gap-3 py-10 text-sm text-slate-500">
                <Spinner size="md" />
                <span>Reading live MeridianAgentPolicy state from Stellar Testnet...</span>
              </div>
            ) : !activeAccount || selectedRuleId === null || !policy?.installed ? (
              <EmptyState
                icon={<Bot className="h-5 w-5" />}
                title="No Agent Policy Installed Yet"
                description="Install an expiring Ed25519 Agent Session on the left to attach MeridianAgentPolicy on-chain and unlock live x402 API calls."
              />
            ) : (
              <div className="space-y-5">
                {/* Status Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mono-num rounded-md bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-800">
                      Context Rule #{policy.ruleId}
                    </span>
                    {policy.revoked ? (
                      <StatusBadge variant="rose" dot>
                        Revoked (Kill-Switch Active)
                      </StatusBadge>
                    ) : policy.expired ? (
                      <StatusBadge variant="amber" dot>
                        Session Expired
                      </StatusBadge>
                    ) : (
                      <StatusBadge variant="emerald" dot>
                        Active & Enforcing
                      </StatusBadge>
                    )}
                    {hasLocalSessionForSelectedRule ? (
                      <StatusBadge
                        variant={
                          policy.revoked || policy.expired ? "neutral" : "indigo"
                        }
                      >
                        {policy.revoked
                          ? "Browser Session Key (Revoked)"
                          : policy.expired
                            ? "Browser Session Key (Expired)"
                            : "Browser Session Key Ready"}
                      </StatusBadge>
                    ) : (
                      <StatusBadge variant="neutral">
                        Read-Only Rule (Key Not in Browser)
                      </StatusBadge>
                    )}
                  </div>
                  <span className="mono-num text-xs text-slate-500">
                    {policy.revoked
                      ? policy.effectiveExpiryLedger
                        ? `Revoked · validUntil #${policy.effectiveExpiryLedger.toLocaleString()}`
                        : "Revoked by owner"
                      : policy.expired
                        ? policy.effectiveExpiryLedger
                          ? `Expired at ledger #${policy.effectiveExpiryLedger.toLocaleString()}`
                          : "Expired"
                        : policy.ledgersUntilExpiry !== null &&
                            policy.ledgersUntilExpiry !== undefined
                          ? `Expires in ${policy.ledgersUntilExpiry.toLocaleString()} ledgers${
                              policy.effectiveExpiryLedger
                                ? ` (#${policy.effectiveExpiryLedger.toLocaleString()})`
                                : ""
                            }`
                          : "No ledger expiry"}
                  </span>
                </div>

                {/* Visual Daily Spend Progress Bar */}
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-slate-600">
                      Rolling Daily Spend Window
                    </span>
                    <span className="mono-num text-sm font-semibold text-slate-900">
                      {policy.spentInPeriodFormatted} / {policy.dailyLimitFormatted}{" "}
                      {policy.assetSymbol ?? "USDC"}{" "}
                      <span className="text-xs font-normal text-slate-500">
                        ({spentPercent.toFixed(1)}%)
                      </span>
                    </span>
                  </div>
                  <div
                    className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200"
                    role="progressbar"
                    aria-valuenow={Math.round(spentPercent)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Rolling daily spend utilization"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        policy.revoked
                          ? "bg-rose-500"
                          : spentPercent >= 85
                            ? "bg-amber-500"
                            : "bg-[#1E3A8A]"
                      }`}
                      style={{ width: `${spentPercent}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <span className="mono-num">
                      Remaining:{" "}
                      <strong className="text-slate-900">
                        {policy.remainingDailyBudgetFormatted} USDC
                      </strong>
                    </span>
                    <span className="mono-num">
                      Per-Tx Cap:{" "}
                      <strong className="text-slate-900">
                        {policy.maxPerTxFormatted} USDC
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Allowlisted Merchants & Local Session Key */}
                <div className="space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-500">
                      Allowlisted Merchant(s)
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(policy.allowedMerchants ?? []).map((merchant) => (
                        <AddressPill
                          key={merchant}
                          address={merchant}
                          explorerUrl={accountExplorerUrl(merchant)}
                        />
                      ))}
                    </div>
                  </div>
                  {hasLocalSessionForSelectedRule &&
                  activeAccount.agentSession?.publicKey ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-500">
                        {policy.revoked
                          ? "Revoked Session Signer (Ed25519)"
                          : policy.expired
                            ? "Expired Session Signer (Ed25519)"
                            : "Active Session Signer (Ed25519)"}
                      </span>
                      <AddressPill
                        address={activeAccount.agentSession.publicKey}
                      />
                    </div>
                  ) : null}
                </div>

                {/* Instant Kill-Switch Row */}
                <div className="flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs leading-relaxed text-slate-500">
                    Owner-only control (Rule #0). The agent session key cannot revoke or unrevoke itself.
                  </p>
                  {policy.revoked ? (
                    <Button
                      variant="emerald"
                      size="sm"
                      loading={togglingRevoke}
                      disabled={!canSign}
                      icon={<RotateCcw className="h-3.5 w-3.5" />}
                      onClick={() => void handleToggleRevoke()}
                    >
                      Owner Unrevoke (Rule #0)
                    </Button>
                  ) : (
                    <Button
                      variant="danger"
                      size="sm"
                      loading={togglingRevoke}
                      disabled={!canSign}
                      icon={<Ban className="h-3.5 w-3.5" />}
                      onClick={() => void handleToggleRevoke()}
                    >
                      Owner Kill-Switch (Revoke)
                    </Button>
                  )}
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* Section 2: Live x402 Paid API Runner */}
      <div className="space-y-4">
        <div>
          <h2 className="border-l-2 border-[#1E3A8A] pl-2.5 text-base font-semibold tracking-tight text-slate-900">
            3. x402 Paid API Runner
          </h2>
          <p className="mt-0.5 pl-3 text-xs text-slate-500">
            Local browser AuthEntry signing (zero secret sent) with live Circle USDC settlement.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {paidEndpoints.map((ep) => {
            const slug = ep.slug === "yield-brief" ? "yield-brief" : "fx-brief";
            const epCost = Number(ep.priceUsdc);
            const perTxCap = policy?.installed ? (policy.maxPerTx ?? 0) : null;
            const willExceedCap =
              perTxCap !== null && epCost > perTxCap && !policy?.revoked;
            const isRevoked = Boolean(policy?.installed && policy.revoked);

            return (
              <Card
                key={ep.slug}
                padding="md"
                className={
                  isRevoked || willExceedCap
                    ? "border-amber-200/90"
                    : "border-slate-200"
                }
              >
                <div className="flex h-full flex-col justify-between gap-4">
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <code className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-800">
                        {ep.method} {ep.path}
                      </code>
                      <StatusBadge variant="indigo">
                        {ep.priceUsd} Circle USDC
                      </StatusBadge>
                    </div>
                    <h3 className="text-base font-semibold text-slate-900">
                      {slug === "fx-brief"
                        ? "Live 3-Oracle FX Brief"
                        : "Live XOXNO Yield Brief"}
                    </h3>
                    <p className="text-xs leading-relaxed text-slate-600">
                      {slug === "fx-brief"
                        ? "Live USDC, EURC, and XLM median quotes from OracleGuard."
                        : "Live XOXNO Testnet USDC supply/borrow APY and pool stats."}
                    </p>

                    {policy?.installed ? (
                      <div className="pt-1">
                        {isRevoked ? (
                          <StatusBadge variant="rose" dot>
                            Policy Revoked → Expects #4009 Refusal
                          </StatusBadge>
                        ) : willExceedCap ? (
                          <StatusBadge variant="rose" dot>
                            Exceeds ${policy.maxPerTx?.toFixed(3)} Cap → Expects
                            #4019 Refusal
                          </StatusBadge>
                        ) : (
                          <StatusBadge variant="emerald" dot>
                            Within Cap → Eligible for Live Settlement
                          </StatusBadge>
                        )}
                      </div>
                    ) : null}
                  </div>

                  <Button
                    variant={isRevoked || willExceedCap ? "outline" : "primary"}
                    fullWidth
                    loading={runningSlug === slug}
                    disabled={
                      !hasLocalSessionForSelectedRule || runningSlug !== null
                    }
                    icon={<Play className="h-3.5 w-3.5" />}
                    onClick={() => void handlePayX402(slug, ep.path)}
                  >
                    Pay via Agent (x402 · {ep.priceUsd})
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>

        {/* Live x402 Negotiation Result & Trace */}
        {lastX402Result ? (
          <Card
            title={`x402 Negotiation Result — ${lastX402Result.endpointPath}`}
            subtitle="Real HTTP 402 protocol exchange executed via Smart Account agent session key."
            headerAction={
              <StatusBadge
                variant={lastX402Result.response.ok ? "emerald" : "rose"}
                dot
              >
                {lastX402Result.response.ok
                  ? "HTTP 200 OK · Settled On-Chain"
                  : `HTTP ${lastX402Result.response.status} · Fail-Closed Refused`}
              </StatusBadge>
            }
          >
            <div className="space-y-4">
              {/* Protocol Step Pills */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <StatusBadge variant="neutral">
                  1. HTTP 402 PAYMENT-REQUIRED
                </StatusBadge>
                <span className="text-slate-400">→</span>
                <StatusBadge variant="indigo">
                  2. Browser-Signed AuthEntry (Zero Secret Sent)
                </StatusBadge>
                <span className="text-slate-400">→</span>
                {lastX402Result.response.ok ? (
                  <>
                    <StatusBadge variant="emerald">
                      3. Facilitator Settled (
                      {lastX402Result.response.facilitatorMode || "x402"})
                    </StatusBadge>
                    <span className="text-slate-400">→</span>
                    <StatusBadge variant="emerald" dot>
                      4. HTTP 200 Paid Payload
                    </StatusBadge>
                  </>
                ) : (
                  <StatusBadge variant="rose" dot>
                    3. On-Chain Policy Refused (
                    {lastX402Result.response.errorCode
                      ? `#${lastX402Result.response.errorCode} `
                      : ""}
                    {lastX402Result.response.errorName || "Rejected"})
                  </StatusBadge>
                )}
              </div>

              {lastX402Result.response.ok ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span className="font-semibold">
                      Settled {lastX402Result.response.amountUsdc} Circle USDC
                    </span>
                    {lastX402Result.response.txHash ? (
                      <TxHashLink
                        hash={lastX402Result.response.txHash}
                        explorerUrl={lastX402Result.response.explorerUrl}
                        label="Stellar Expert Tx"
                      />
                    ) : null}
                    {lastX402Result.response.payTo ? (
                      <AddressPill
                        label="Paid To"
                        address={lastX402Result.response.payTo}
                      />
                    ) : null}
                  </div>

                  {lastX402Result.response.paidData ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                        <Terminal className="h-3.5 w-3.5" />
                        <span>Real Paid JSON Response Payload</span>
                      </div>
                      <pre className="meridian-scroll max-h-80 overflow-x-auto rounded-xl border border-slate-200 bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">
                        {JSON.stringify(
                          lastX402Result.response.paidData,
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  ) : null}
                </div>
              ) : (
                <AlertBanner
                  tone="error"
                  title={
                    lastX402Result.response.errorCode
                      ? `Fail-Closed Refusal: #${lastX402Result.response.errorCode} ${lastX402Result.response.errorName ?? ""}`
                      : `Fail-Closed Refusal: ${lastX402Result.response.errorName ?? "Policy Rejected"}`
                  }
                >
                  <p>
                    {lastX402Result.response.message ||
                      "MeridianAgentPolicy blocked this agent payment on-chain. Zero Circle USDC left your Smart Account and zero paid data was released."}
                  </p>
                  {lastX402Result.response.diagnostics?.length ? (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs font-medium hover:underline">
                        View on-chain Soroban diagnostics
                      </summary>
                      <pre className="meridian-scroll mt-2 overflow-x-auto rounded-lg bg-rose-950/95 p-2.5 text-[11px] text-rose-100">
                        {lastX402Result.response.diagnostics.join("\n")}
                      </pre>
                    </details>
                  ) : null}
                </AlertBanner>
              )}
            </div>
          </Card>
        ) : null}
      </div>

      <SectionDivider label="On-Chain Audit Trail" />

      {/* Section 3: On-Chain Agent Receipts Table */}
      <Card
        title={
          receiptsScope === "all"
            ? `On-Chain Agent Receipts — All Rules (${availableAgentRules.length})`
            : selectedRuleId !== null
              ? `On-Chain Agent Receipts — Rule #${selectedRuleId}`
              : "On-Chain Agent Receipts"
        }
        subtitle="Persistent receipts written silently inside enforce() (0 policy events)."
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            {availableAgentRules.length > 1 ? (
              <div
                role="tablist"
                aria-label="Receipt rule scope"
                className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-medium"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={receiptsScope === "selected"}
                  onClick={() => setReceiptsScope("selected")}
                  className={`rounded-md px-2 py-0.5 transition-colors ${
                    receiptsScope === "selected"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  Rule #{selectedRuleId ?? availableAgentRules[0]} (
                  {policy?.receipts?.length ?? 0})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={receiptsScope === "all"}
                  onClick={() => setReceiptsScope("all")}
                  className={`rounded-md px-2 py-0.5 transition-colors ${
                    receiptsScope === "all"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  All Rules ({availableAgentRules.length})
                </button>
              </div>
            ) : (
              <StatusBadge variant="neutral">
                {policy?.receipts?.length ?? 0} Receipt(s)
              </StatusBadge>
            )}
          </div>
        }
      >
        {receiptsScope === "all" ? (
          allReceiptsLoading ? (
            <div className="flex items-center justify-center gap-2.5 py-8 text-xs text-slate-500">
              <Spinner size="sm" />
              <span>
                Loading on-chain receipts across {availableAgentRules.length}{" "}
                agent rules...
              </span>
            </div>
          ) : allRulesReceipts.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-slate-500">
              <Receipt className="h-5 w-5 text-slate-400" />
              <p>No settled agent receipts recorded across these rules yet.</p>
            </div>
          ) : (
            <div className="meridian-table-region meridian-scroll">
              <table className="meridian-responsive-table w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 pr-4">Rule / Seq</th>
                    <th className="py-2.5 pr-4">Recipient (Merchant)</th>
                    <th className="py-2.5 pr-4">Amount</th>
                    <th className="py-2.5 pr-4">Ledger</th>
                    <th className="py-2.5">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allRulesReceipts.map((rcp) => (
                    <tr
                      key={`all-${rcp.ruleId}-${rcp.seq}-${rcp.ledger}`}
                      className="hover:bg-slate-50/70"
                    >
                      <td data-label="Rule / Seq" className="mono-num py-3 pr-4 font-semibold text-slate-700 whitespace-nowrap">
                        Rule #{rcp.ruleId} · #{rcp.seq}
                      </td>
                      <td data-label="Recipient" className="py-3 pr-4">
                        <AddressPill
                          address={rcp.recipient}
                          explorerUrl={rcp.recipientExplorerUrl}
                        />
                      </td>
                      <td data-label="Amount" className="mono-num py-3 pr-4 font-semibold text-emerald-700 whitespace-nowrap">
                        {rcp.amountFormatted} {rcp.assetSymbol}
                      </td>
                      <td data-label="Ledger" className="mono-num py-3 pr-4 text-slate-600 whitespace-nowrap">
                        {rcp.ledger.toLocaleString()}
                      </td>
                      <td data-label="Timestamp" className="py-3 text-slate-500 whitespace-nowrap">
                        {formatUnixTimestamp(rcp.timestamp)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : !policy?.installed || !policy.receipts || policy.receipts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-slate-500">
            <Receipt className="h-5 w-5 text-slate-400" />
            <p>
              No settled agent payments recorded for Rule #{selectedRuleId ?? "—"} yet. Run{" "}
              <code className="rounded bg-slate-100 px-1 py-0.5">$0.01 fx-brief</code>{" "}
              above or switch rules to inspect historical receipts.
            </p>
          </div>
        ) : (
          <div className="meridian-table-region meridian-scroll">
            <table className="meridian-responsive-table w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 pr-4">Seq</th>
                  <th className="py-2.5 pr-4">Recipient (Merchant)</th>
                  <th className="py-2.5 pr-4">Amount</th>
                  <th className="py-2.5 pr-4">Ledger</th>
                  <th className="py-2.5">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {[...policy.receipts].reverse().map((rcp) => (
                  <tr key={`${rcp.seq}-${rcp.ledger}`} className="hover:bg-slate-50/70">
                    <td data-label="Seq" className="mono-num py-3 pr-4 font-semibold text-slate-700">
                      #{rcp.seq}
                    </td>
                    <td data-label="Recipient" className="py-3 pr-4">
                      <AddressPill
                        address={rcp.recipient}
                        explorerUrl={rcp.recipientExplorerUrl}
                      />
                    </td>
                    <td data-label="Amount" className="mono-num py-3 pr-4 font-semibold text-emerald-700 whitespace-nowrap">
                      {rcp.amountFormatted} {policy.assetSymbol ?? "USDC"}
                    </td>
                    <td data-label="Ledger" className="mono-num py-3 pr-4 text-slate-600 whitespace-nowrap">
                      {rcp.ledger.toLocaleString()}
                    </td>
                    <td data-label="Timestamp" className="py-3 text-slate-500 whitespace-nowrap">
                      {formatUnixTimestamp(rcp.timestamp)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="flex justify-end text-xs">
        <Link
          to="/docs"
          className="inline-flex items-center font-medium text-[#1E3A8A] hover:underline"
        >
          x402 &amp; Policy specification in Docs →
        </Link>
      </div>
    </div>
  );
}

export default AgentsPage;
