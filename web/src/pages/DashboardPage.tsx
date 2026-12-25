import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeftRight,
  ArrowRight,
  Bot,
  CheckCircle2,
  Coins,
  ExternalLink,
  Eye,
  Fingerprint,
  PlayCircle,
  PlusCircle,
  Receipt,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import {
  VERIFIED_BASELINE_ACCOUNTS,
  useMeridian,
} from "../context/MeridianContext";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  PageHeader,
  StatCard,
  StatusBadge,
  TxHashLink,
} from "../components/UiPrimitives";
import {
  accountExplorerUrl,
  contractExplorerUrl,
  isWebAuthnSupported,
} from "../lib/stellar";

const QUICK_ACTIONS = [
  {
    to: "/invoices",
    verb: "Receive",
    title: "CAP-84 Invoices",
    description: "W... payment addresses, SEP-7 QR, and live RPC reconciliation.",
    icon: Receipt,
  },
  {
    to: "/grow",
    verb: "Grow",
    title: "XOXNO Yield Buffer",
    description: "Liquid USDC reserve with 3-oracle guarded XOXNO lending.",
    icon: TrendingUp,
  },
  {
    to: "/pay",
    verb: "Pay",
    title: "Guarded Swap & Pay",
    description: "Atomic USDC → EURC supplier payouts with fail-closed guard.",
    icon: ArrowLeftRight,
  },
  {
    to: "/agents",
    verb: "Agents",
    title: "x402 Session Policy",
    description: "Capped AI agent keys, allowlists, and owner kill-switch.",
    icon: Bot,
  },
] as const;

export function DashboardPage() {
  const {
    health,
    proof,
    activeAccount,
    canSign,
    summary,
    summaryLoading,
    summaryError,
    accountTxs,
    accountActionBusy,
    refreshSummary,
    createFreshAccount,
    createPasskeyAccount,
    fundActiveAccount,
    inspectAccount,
  } = useMeridian();

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [activityLimit, setActivityLimit] = useState<number>(12);
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  // Clear cross-account banners & reset pagination when switching or disconnecting accounts
  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setActionError(null);
      setActionSuccess(null);
      noticeAccountRef.current = currId;
    }
    setActivityLimit(12);
  }, [activeAccount?.contractId]);

  const handleCreateAndFund = async () => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await createFreshAccount({ fundUsdc: "15" });
      noticeAccountRef.current = res.account.contractId;
      setActionSuccess(
        `Created Smart Account ${res.account.contractId.slice(0, 8)}... and funded 15.00 real Circle Testnet USDC.`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to deploy Smart Account"
      );
    }
  };

  const handleCreatePasskey = async () => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await createPasskeyAccount("meridian-passkey");
      noticeAccountRef.current = res.account.contractId;
      if (res.fundWarning) {
        setActionSuccess(
          `Created Passkey Smart Account ${res.account.contractId.slice(0, 8)}... (${res.fundWarning})`
        );
      } else {
        setActionSuccess(
          `Created Passkey Smart Account ${res.account.contractId.slice(0, 8)}... and funded ${res.fundResult?.usdcAmount ?? "15"} Circle Testnet USDC.`
        );
      }
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Passkey creation cancelled or unavailable"
      );
    }
  };

  const handleFundMore = async () => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fundActiveAccount("15");
      noticeAccountRef.current = activeAccount?.contractId ?? null;
      setActionSuccess(
        `Funded +${res.usdcAmount} real Circle Testnet USDC into your Smart Account.`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to fund Circle USDC"
      );
    }
  };

  // Match verified baseline on-chain proof txs when inspecting Phase 1 or Phase 2 baseline accounts
  const matchedBaselineProofs = useMemo(() => {
    if (!activeAccount?.contractId || !proof?.verifiedProofs) return [];
    const target = activeAccount.contractId;
    return Object.values(proof.verifiedProofs)
      .filter((group) => group.smartAccountId === target)
      .flatMap((group) =>
        group.transactions.map((tx) => ({
          id: `baseline-${tx.txHash}`,
          hash: tx.txHash,
          explorerUrl: tx.explorerUrl,
          label: tx.proof,
        }))
      );
  }, [activeAccount?.contractId, proof?.verifiedProofs]);

  const isSyncingAccount = Boolean(activeAccount && summaryLoading && !summary);

  const usdcBalance = summary?.balances.USDC;
  const eurcBalance = summary?.balances.EURC;
  const xlmBalance = summary?.balances.XLM;
  const smartAccount = summary?.smartAccount;
  const yieldInfo = summary?.yield;
  const xoxnoMarket = yieldInfo?.xoxnoUsdcMarket;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Overview · Stellar Testnet"
        title="Meridian Money Account"
        subtitle="One 0-XLM Smart Account for USDC invoicing, XOXNO yield, EURC payouts, x402 agents, and ML-DSA-65 recovery."
        actions={
          <>
            <Link
              to="/tour"
              className="inline-flex h-9.5 items-center justify-center gap-2 rounded-lg bg-[#1E3A8A] px-4 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF]"
            >
              <PlayCircle className="h-4 w-4 shrink-0" />
              <span>Start 5-Min Live Tour</span>
            </Link>
            {activeAccount ? (
              <Button
                variant="outline"
                size="md"
                loading={summaryLoading}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={() => void refreshSummary()}
              >
                Refresh
              </Button>
            ) : null}
          </>
        }
      />

      {actionError ? (
        <AlertBanner
          tone="error"
          title="Action Failed"
          onDismiss={() => setActionError(null)}
        >
          {actionError}
        </AlertBanner>
      ) : null}

      {actionSuccess ? (
        <AlertBanner
          tone="success"
          title="Confirmed on Stellar Testnet"
          onDismiss={() => setActionSuccess(null)}
        >
          {actionSuccess}
        </AlertBanner>
      ) : null}

      {summaryError ? (
        <AlertBanner tone="warning" title="Live Balance Sync Issue">
          {summaryError}
        </AlertBanner>
      ) : null}

      {/* Onboarding / Active Account Banner */}
      {!activeAccount ? (
        <Card className="border-indigo-200/90 bg-white">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 max-w-2xl space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge variant="indigo" dot>
                  Live Stellar Testnet
                </StatusBadge>
                <StatusBadge variant="emerald">0 XLM Gasless Account</StatusBadge>
              </div>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                Verify every Meridian flow live in under 5 minutes
              </h2>
              <p className="text-sm leading-relaxed text-slate-600">
                Create a gasless Testnet Smart Account funded with 15 Circle USDC, set up a Passkey, or inspect a baseline account.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0">
              <Button
                variant="primary"
                size="md"
                loading={accountActionBusy}
                icon={<PlusCircle className="h-4 w-4" />}
                onClick={handleCreateAndFund}
              >
                Create & Fund 15 USDC
              </Button>
              {isWebAuthnSupported() ? (
                <Button
                  variant="outline"
                  size="md"
                  loading={accountActionBusy}
                  icon={<Fingerprint className="h-4 w-4" />}
                  onClick={handleCreatePasskey}
                >
                  Passkey Account
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="md"
                icon={<Eye className="h-4 w-4" />}
                onClick={() =>
                  inspectAccount(
                    VERIFIED_BASELINE_ACCOUNTS[0].id,
                    VERIFIED_BASELINE_ACCOUNTS[0].label
                  )
                }
              >
                Inspect Baseline
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <Card padding="sm" className="border-slate-200 bg-white">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <StatusBadge
                variant={
                  activeAccount.mode === "inspect"
                    ? "amber"
                    : activeAccount.mode === "passkey"
                      ? "indigo"
                      : "emerald"
                }
                dot
              >
                {activeAccount.mode === "inspect"
                  ? "Read-Only Baseline"
                  : activeAccount.mode === "passkey"
                    ? "Passkey Account"
                    : "Active Smart Account"}
              </StatusBadge>
              <AddressPill
                address={activeAccount.contractId}
                label="Account"
                explorerUrl={accountExplorerUrl(activeAccount.contractId)}
              />
              {activeAccount.deployTxHash ? (
                <TxHashLink
                  hash={activeAccount.deployTxHash}
                  label="Deploy"
                  compact
                />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
              {canSign ? (
                <Button
                  variant="outline"
                  size="sm"
                  loading={accountActionBusy}
                  icon={<Sparkles className="h-3.5 w-3.5" />}
                  onClick={handleFundMore}
                >
                  +15 Real USDC
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  loading={accountActionBusy}
                  icon={<PlusCircle className="h-3.5 w-3.5" />}
                  onClick={handleCreateAndFund}
                >
                  Create Signing Account
                </Button>
              )}
              <Link
                to="/tour"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 text-xs font-medium text-[#1E3A8A] transition-colors hover:bg-indigo-100/70"
              >
                <PlayCircle className="h-3.5 w-3.5" />
                <span>5-Min Tour</span>
              </Link>
            </div>
          </div>
        </Card>
      )}

      {/* Live Token Balances (Circle USDC / Circle EURC / Stellar XLM) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          label="Circle USDC Balance"
          loading={isSyncingAccount}
          value={
            usdcBalance ? `${usdcBalance.amount.toFixed(4)} USDC` : "—"
          }
          subvalue={
            isSyncingAccount ? (
              "Syncing live balance from Stellar Testnet..."
            ) : usdcBalance ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <span>Circle Testnet USDC</span>
                <a
                  href={contractExplorerUrl(usdcBalance.sac)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mono-num text-[#1E3A8A] hover:underline"
                >
                  {usdcBalance.sac.slice(0, 6)}...
                </a>
              </span>
            ) : (
              "Create or select an account to view live balance"
            )
          }
          icon={<Coins className="h-4 w-4" />}
          tone="indigo"
        />

        <StatCard
          label="Circle EURC Balance"
          loading={isSyncingAccount}
          value={
            eurcBalance ? `${eurcBalance.amount.toFixed(4)} EURC` : "—"
          }
          subvalue={
            isSyncingAccount ? (
              "Syncing live EURC balance..."
            ) : eurcBalance ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <span>Circle Testnet EURC</span>
                <a
                  href={contractExplorerUrl(eurcBalance.sac)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mono-num text-[#1E3A8A] hover:underline"
                >
                  {eurcBalance.sac.slice(0, 6)}...
                </a>
              </span>
            ) : (
              "Live EURC balance read directly on-chain"
            )
          }
          icon={<ArrowLeftRight className="h-4 w-4" />}
          tone="default"
        />

        <StatCard
          label="Native XLM Balance"
          loading={isSyncingAccount}
          value={
            xlmBalance ? `${xlmBalance.amount.toFixed(4)} XLM` : "—"
          }
          subvalue={
            isSyncingAccount
              ? "Syncing live XLM balance..."
              : xlmBalance
                ? "0 XLM required — gas sponsored via relayer"
                : "Gasless fee sponsorship active on Testnet"
          }
          icon={<Sparkles className="h-4 w-4" />}
          tone="emerald"
        />
      </div>

      {/* Protection Posture & Live XOXNO Yield Position */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card
          title="Account Security Posture"
          subtitle="Live signer rules and spending guardrails read from your Smart Account"
          headerAction={
            <Link
              to="/recovery"
              className="text-xs font-medium text-[#1E3A8A] hover:underline"
            >
              Manage rules
            </Link>
          }
        >
          <div className="divide-y divide-slate-100">
            <div className="flex items-center justify-between gap-3 py-3 first:pt-0">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">
                  Programmable Smart Account
                </p>
                <p className="text-xs text-slate-500">
                  {smartAccount?.isSmartAccount
                    ? (() => {
                        const activeCount =
                          smartAccount.activeContextRulesCount ??
                          smartAccount.rules.filter((r) => r.active).length;
                        const totalCount = smartAccount.contextRulesCount;
                        return activeCount === totalCount
                          ? `${activeCount} active access rule${activeCount === 1 ? "" : "s"} verified on-chain`
                          : `${activeCount} active of ${totalCount} access rules verified on-chain`;
                      })()
                    : "Create or inspect a Testnet Smart Account"}
                </p>
              </div>
              <StatusBadge
                variant={smartAccount?.isSmartAccount ? "emerald" : "neutral"}
                dot
              >
                {smartAccount?.isSmartAccount ? "Verified" : "Pending"}
              </StatusBadge>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">
                  Post-Quantum Recovery (ML-DSA-65)
                </p>
                <p className="text-xs text-slate-500">
                  Quantum-resistant recovery signer backed by Stellar Protocol 30
                </p>
              </div>
              {smartAccount?.hasPqRecoverySigner ? (
                <StatusBadge variant="emerald" dot>
                  Protected
                </StatusBadge>
              ) : (
                <Link
                  to="/recovery"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
                >
                  <ShieldAlert className="h-3 w-3" />
                  <span>Add Backup</span>
                </Link>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">
                  AI Agent Spending Policy (x402)
                </p>
                <p className="text-xs text-slate-500">
                  Per-tx cap, merchant allowlist & instant owner kill-switch
                </p>
              </div>
              {smartAccount?.hasAgentSessionRule ? (
                smartAccount.agentPolicyStatus === "unknown" ? (
                  <StatusBadge variant="amber" dot>
                    Status Unavailable
                  </StatusBadge>
                ) : smartAccount.agentPolicyStatus === "revoked" ||
                  (smartAccount.agentSessionRules?.length &&
                    smartAccount.agentSessionRules.every(
                      (r) => Boolean(r.agentPolicy?.revoked)
                    )) ? (
                  <StatusBadge variant="amber" dot>
                    Revoked
                  </StatusBadge>
                ) : smartAccount.agentPolicyStatus === "expired" ? (
                  <StatusBadge variant="neutral" dot>
                    Expired
                  </StatusBadge>
                ) : (
                  <StatusBadge variant="indigo" dot>
                    Active
                  </StatusBadge>
                )
              ) : (
                <Link
                  to="/agents"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <span>Configure</span>
                </Link>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 py-3 last:pb-0">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">
                  Fee Sponsorship & 3-Oracle Guard
                </p>
                <p className="text-xs text-slate-500">
                  {health?.relayer.ozChannelsConfigured
                    ? "Sponsored relayer with fallback ready"
                    : health?.relayer.sponsorConfigured
                      ? "Testnet fee sponsorship active"
                      : "Checking live relayer status"}
                </p>
              </div>
              <StatusBadge
                variant={
                  health?.relayer.ozChannelsConfigured ||
                  health?.relayer.sponsorConfigured
                    ? "emerald"
                    : "amber"
                }
                dot
              >
                {health?.relayer.ozChannelsConfigured ||
                health?.relayer.sponsorConfigured
                  ? "Ready"
                  : "Syncing"}
              </StatusBadge>
            </div>
          </div>
        </Card>

        <Card
          title="Live XOXNO Yield Position"
          subtitle="Real Circle USDC lending on XOXNO Testnet, protected by 3-Oracle Guard"
          headerAction={
            <Link
              to="/grow"
              className="text-xs font-medium text-[#1E3A8A] hover:underline"
            >
              Open Grow
            </Link>
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3.5">
              <p className="text-xs font-medium text-slate-500">
                Supplied Collateral
              </p>
              {summaryLoading && !summary ? (
                <div className="mt-1.5 h-6 w-28 animate-pulse rounded bg-slate-200/80" />
              ) : (
                <p className="mono-num mt-1 text-xl font-semibold text-slate-900">
                  {yieldInfo
                    ? `${yieldInfo.totalCollateralUsdc.amount.toFixed(4)} USDC`
                    : "—"}
                </p>
              )}
              <p className="mt-1 text-[11px] text-slate-500">
                {summaryLoading && !summary
                  ? "Syncing live XOXNO position..."
                  : yieldInfo?.activePosition?.active
                    ? `XOXNO Position #${yieldInfo.activePosition.xoxnoAccountId}`
                    : "No active lending balance"}
              </p>
            </div>

            <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3.5">
              <p className="text-xs font-medium text-slate-500">
                Live XOXNO USDC Supply APY
              </p>
              {summaryLoading && !summary ? (
                <div className="mt-1.5 h-6 w-20 animate-pulse rounded bg-slate-200/80" />
              ) : (
                <p className="mono-num mt-1 text-xl font-semibold text-emerald-700">
                  {xoxnoMarket
                    ? `${xoxnoMarket.supplyApyPercent.toFixed(2)}%`
                    : "—"}
                </p>
              )}
              <p className="mt-1 text-[11px] text-slate-500">
                {summaryLoading && !summary
                  ? "Reading live XOXNO market..."
                  : xoxnoMarket
                    ? `Live XOXNO Testnet (${xoxnoMarket.hubName})`
                    : "Select or create account to view live market"}
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs">
            <span className="text-slate-600">On-Chain Liquid Buffer</span>
            <span className="mono-num font-semibold text-slate-900">
              {isSyncingAccount
                ? "Syncing..."
                : yieldInfo?.activePosition?.buffer &&
                    BigInt(yieldInfo.activePosition.buffer.raw) > 0n
                  ? `${yieldInfo.activePosition.buffer.amount.toFixed(2)} USDC (on-chain)`
                  : activeAccount
                    ? "Not set on-chain (0.00 USDC)"
                    : "—"}
            </span>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              Non-custodial routing — funds return directly to your Smart Account.
            </p>
            <Link
              to="/grow"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#1E3A8A] hover:underline"
            >
              <span>Manage buffer &amp; yield</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </Card>
      </div>

      {/* Quick Actions — 4 Verbs */}
      <div>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="border-l-2 border-[#1E3A8A] pl-2.5 text-[15px] font-semibold tracking-tight text-slate-900">
            Core Account Flows
          </h2>
          <span className="text-xs text-slate-500">
            Live Stellar Testnet
          </span>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {QUICK_ACTIONS.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                className="group flex min-w-0 flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-all hover:border-indigo-300 hover:shadow-sm"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-[#1E3A8A] transition-colors group-hover:bg-[#1E3A8A] group-hover:text-white">
                      <Icon className="h-4.5 w-4.5" />
                    </span>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      {item.verb}
                    </span>
                  </div>
                  <h3 className="mt-3.5 text-sm font-semibold text-slate-900">
                    {item.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    {item.description}
                  </p>
                </div>
                <div className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-[#1E3A8A]">
                  <span>Open {item.verb}</span>
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                </div>
              </Link>
            );
          })}
        </div>
      </div>

      {/* Account-Scoped Recent Activity (Paginated + Verified Baseline Proofs) */}
      <Card
        title={
          accountTxs.length > 0
            ? `Recent Account Activity (${accountTxs.length})`
            : matchedBaselineProofs.length > 0
              ? `Verified Baseline Activity (${matchedBaselineProofs.length})`
              : "Recent Account Activity"
        }
        subtitle={
          accountTxs.length > 0
            ? "Browser-recorded Stellar Testnet transactions for the selected Smart Account."
            : matchedBaselineProofs.length > 0
              ? "Auditable on-chain baseline proofs for this inspected Testnet Smart Account."
              : activeAccount
                ? "Local browser history for the selected Smart Account."
                : "Select or create a Smart Account to track live transactions."
        }
        headerAction={
          <div className="flex flex-wrap items-center gap-3">
            {activeAccount ? (
              <a
                href={accountExplorerUrl(activeAccount.contractId)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#1E3A8A] hover:underline"
              >
                <span>Stellar Expert</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
            <Link
              to="/proof"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A] hover:underline"
            >
              <span>All Proofs →</span>
            </Link>
          </div>
        }
        padding="none"
      >
        {accountTxs.length > 0 ? (
          <div>
            <ul className="divide-y divide-slate-100">
              {accountTxs.slice(0, activityLimit).map((tx) => (
                <li
                  key={tx.id}
                  className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span className="text-sm font-medium text-slate-900">
                        {tx.label}
                      </span>
                      <StatusBadge variant="neutral">{tx.category}</StatusBadge>
                    </div>
                    <p className="text-xs text-slate-500">
                      {tx.ledger ? `Ledger #${tx.ledger.toLocaleString()} · ` : ""}
                      {tx.sponsorMode ? `Sponsor: ${tx.sponsorMode} · ` : ""}
                      {new Date(tx.timestamp).toLocaleTimeString()}
                    </p>
                  </div>
                  <div className="shrink-0">
                    <TxHashLink hash={tx.hash} explorerUrl={tx.explorerUrl} />
                  </div>
                </li>
              ))}
            </ul>
            {accountTxs.length > 12 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-5 py-3 text-xs">
                <span className="text-slate-500">
                  Showing {Math.min(activityLimit, accountTxs.length)} of{" "}
                  {accountTxs.length} recorded transactions
                </span>
                <div className="flex items-center gap-2">
                  {activityLimit < accountTxs.length ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setActivityLimit((prev) =>
                            Math.min(accountTxs.length, prev + 20)
                          )
                        }
                      >
                        Show More (+
                        {Math.min(20, accountTxs.length - activityLimit)})
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setActivityLimit(accountTxs.length)}
                      >
                        Show All ({accountTxs.length})
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setActivityLimit(12)}
                    >
                      Show Latest 12
                    </Button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : matchedBaselineProofs.length > 0 ? (
          <ul className="divide-y divide-slate-100">
            {matchedBaselineProofs.map((tx) => (
              <li
                key={tx.id}
                className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span className="text-sm font-medium text-slate-900">
                    {tx.label}
                  </span>
                  <StatusBadge variant="emerald">Verified Baseline</StatusBadge>
                </div>
                <div className="shrink-0">
                  <TxHashLink hash={tx.hash} explorerUrl={tx.explorerUrl} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-center justify-between gap-3 px-5 py-6 text-center sm:flex-row sm:text-left">
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-slate-700">
                {activeAccount?.mode === "inspect"
                  ? "No local browser transactions recorded for this read-only account"
                  : activeAccount
                    ? "No transactions recorded in this browser yet"
                    : "No active Smart Account selected"}
              </p>
              <p className="text-xs text-slate-500">
                {activeAccount?.mode === "inspect"
                  ? "Inspect full historical on-chain activity directly on Stellar Expert."
                  : "Run the 5-Min Live Tour or any flow above to record receipts here."}
              </p>
            </div>
            {activeAccount ? (
              <a
                href={accountExplorerUrl(activeAccount.contractId)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[#1E3A8A] hover:underline"
              >
                <span>Open on Stellar Expert</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : (
              <Link
                to="/proof"
                className="shrink-0 text-xs font-semibold text-[#1E3A8A] hover:underline"
              >
                View Proofs →
              </Link>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

export default DashboardPage;
