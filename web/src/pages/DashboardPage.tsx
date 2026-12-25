import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeftRight,
  ArrowRight,
  Bot,
  CheckCircle2,
  Coins,
  Eye,
  ExternalLink,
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
    description:
      "Generate Protocol 30 W... muxed addresses, SEP-7 QR codes, and auto-reconcile incoming USDC.",
    icon: Receipt,
  },
  {
    to: "/grow",
    verb: "Grow",
    title: "XOXNO Yield Buffer",
    description:
      "Keep an operating buffer liquid and supply idle Circle USDC into live XOXNO Lending under 3-oracle guard.",
    icon: TrendingUp,
  },
  {
    to: "/pay",
    verb: "Pay",
    title: "Guarded Swap & Pay",
    description:
      "Convert Circle USDC to EURC and pay suppliers atomically with fail-closed 3-oracle price protection.",
    icon: ArrowLeftRight,
  },
  {
    to: "/agents",
    verb: "Agents",
    title: "x402 Session Policy",
    description:
      "Authorize scoped AI agents with per-tx caps, merchant allowlists, and an instant owner kill-switch.",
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
    sessionTxs,
    accountActionBusy,
    refreshSummary,
    createFreshAccount,
    createPasskeyAccount,
    fundActiveAccount,
    inspectAccount,
  } = useMeridian();

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const handleCreateAndFund = async () => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await createFreshAccount({ fundUsdc: "15" });
      setActionSuccess(
        `Deployed gasless Smart Account ${res.account.contractId.slice(0, 8)}... and funded 15.00 real Circle Testnet USDC.`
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
      setActionSuccess(
        `Deployed WebAuthn Passkey Smart Account ${res.account.contractId.slice(0, 8)}... gaslessly on Stellar Testnet.`
      );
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
      setActionSuccess(
        `Funded +${res.usdcAmount} real Circle Testnet USDC into your Smart Account.`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to fund Circle USDC"
      );
    }
  };

  const baselineProofTxs = proof
    ? Object.values(proof.verifiedProofs).flatMap((group) =>
        group.transactions.slice(0, 3).map((tx) => ({
          ...tx,
          groupLabel: group.label,
        }))
      )
    : [];

  const usdcBalance = summary?.balances.USDC;
  const eurcBalance = summary?.balances.EURC;
  const xlmBalance = summary?.balances.XLM;
  const smartAccount = summary?.smartAccount;
  const yieldInfo = summary?.yield;
  const xoxnoMarket = yieldInfo?.xoxnoUsdcMarket;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Overview · Stellar Testnet (Protocol 30)"
        title="Meridian Money Account"
        subtitle="One programmable Smart Account for cross-border USDC invoicing, oracle-guarded XOXNO yield, fail-closed EURC supplier payments, x402 agent spending policies, and ML-DSA-65 post-quantum recovery."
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
        <AlertBanner tone="warning" title="Live RPC Balance Sync Issue">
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
                  Zero Mocks · Live Stellar Testnet
                </StatusBadge>
                <StatusBadge variant="emerald">0 XLM Gasless Relayer</StatusBadge>
              </div>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                Verify every Protocol 30 feature live in under 5 minutes
              </h2>
              <p className="text-sm leading-relaxed text-slate-600">
                Create a real canonical OpenZeppelin v0.8.0 Smart Account gaslessly,
                acquire real Circle Testnet USDC via Horizon SDEX, or inspect a
                verified baseline account directly on Stellar Testnet RPC.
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
                    ? "WebAuthn Passkey"
                    : "Active Testnet Smart Account"}
              </StatusBadge>
              <AddressPill
                address={activeAccount.contractId}
                label="C-Account"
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
          loading={summaryLoading && !summary}
          value={
            usdcBalance ? `${usdcBalance.amount.toFixed(4)} USDC` : "—"
          }
          subvalue={
            usdcBalance ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <span>Official Circle Testnet SAC</span>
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
              "Create or inspect a Testnet Smart Account to load live RPC balance"
            )
          }
          icon={<Coins className="h-4 w-4" />}
          tone="indigo"
        />

        <StatCard
          label="Circle EURC Balance"
          loading={summaryLoading && !summary}
          value={
            eurcBalance ? `${eurcBalance.amount.toFixed(4)} EURC` : "—"
          }
          subvalue={
            eurcBalance ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <span>Official Circle Testnet SAC</span>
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
              "Live EURC balance read directly from Soroban RPC"
            )
          }
          icon={<ArrowLeftRight className="h-4 w-4" />}
          tone="default"
        />

        <StatCard
          label="Native XLM Balance"
          loading={summaryLoading && !summary}
          value={
            xlmBalance ? `${xlmBalance.amount.toFixed(4)} XLM` : "—"
          }
          subvalue={
            xlmBalance
              ? "0 XLM required — Meridian Relayer sponsors Soroban network fees"
              : "Gasless fee sponsorship active via /api/relayer"
          }
          icon={<Sparkles className="h-4 w-4" />}
          tone="emerald"
        />
      </div>

      {/* Protection Posture & Live XOXNO Yield Position */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card
          title="Account Security & Protection Posture"
          subtitle="Introspected live from OpenZeppelin v0.8.0 context rules on Stellar Testnet"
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
                  OpenZeppelin v0.8.0 Smart Account
                </p>
                <p className="text-xs text-slate-500">
                  {smartAccount?.isSmartAccount
                    ? `${smartAccount.contextRulesCount} active context rule${smartAccount.contextRulesCount === 1 ? "" : "s"} verified on-chain`
                    : "Deploy or inspect a canonical C... Smart Account"}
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
                  Protocol 30 ML-DSA-65 PQ Recovery
                </p>
                <p className="text-xs text-slate-500">
                  FIPS-204 quantum-resistant recovery signer (CAP-87)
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
                  x402 Autonomous Agent Policy
                </p>
                <p className="text-xs text-slate-500">
                  Zero-event MeridianAgentPolicy with per-tx cap & kill-switch
                </p>
              </div>
              {smartAccount?.hasAgentSessionRule ? (
                smartAccount.agentPolicyStatus === "revoked" ||
                (smartAccount.agentSessionRules?.length &&
                  smartAccount.agentSessionRules.every(
                    (r) => Boolean(r.agentPolicy?.revoked)
                  )) ? (
                  <StatusBadge variant="amber" dot>
                    Installed (Revoked)
                  </StatusBadge>
                ) : smartAccount.agentPolicyStatus === "expired" ? (
                  <StatusBadge variant="neutral" dot>
                    Installed (Expired)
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
                  Gasless Relayer & 3-Oracle Guard
                </p>
                <p className="text-xs text-slate-500">
                  {health?.relayer.ozChannelsConfigured
                    ? "OZ Channels + Server Sponsor fallback ready"
                    : health?.relayer.sponsorConfigured
                      ? "Server-side Testnet fee sponsor active"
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
          subtitle="Real Circle USDC lending on XOXNO Testnet (Hub 1 Core), protected by 3-Oracle Guard"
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
              <p className="mono-num mt-1 text-xl font-semibold text-slate-900">
                {yieldInfo
                  ? `${yieldInfo.totalCollateralUsdc.amount.toFixed(4)} USDC`
                  : "—"}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {yieldInfo?.activePosition?.active
                  ? `XOXNO Position NFT #${yieldInfo.activePosition.xoxnoAccountId}`
                  : "No active lending balance"}
              </p>
            </div>

            <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3.5">
              <p className="text-xs font-medium text-slate-500">
                Live XOXNO USDC Supply APY
              </p>
              <p className="mono-num mt-1 text-xl font-semibold text-emerald-700">
                {xoxnoMarket
                  ? `${xoxnoMarket.supplyApyPercent.toFixed(2)}%`
                  : "—"}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {xoxnoMarket
                  ? `Live from testnet-api.xoxno.com (${xoxnoMarket.hubName})`
                  : "Select or create account to view live market"}
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs">
            <span className="text-slate-600">Configured Liquid Buffer</span>
            <span className="mono-num font-semibold text-slate-900">
              {yieldInfo?.activePosition?.buffer
                ? `${yieldInfo.activePosition.buffer.amount.toFixed(2)} USDC`
                : "Not set"}
            </span>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              Zero-admin custody: funds return directly from XOXNO to your Smart
              Account.
            </p>
            <Link
              to="/grow"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#1E3A8A] hover:underline"
            >
              <span>Manage buffer & yield</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </Card>
      </div>

      {/* Quick Actions — 4 Verbs */}
      <div>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Core Account Flows
          </h2>
          <span className="text-xs text-slate-500">
            Every button submits real Stellar Testnet transactions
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

      {/* Live Session & Verified On-Chain Activity Feed */}
      <Card
        title={
          sessionTxs.length > 0
            ? `Your Live Session Transactions (${sessionTxs.length})`
            : "Verified On-Chain Baseline Proofs (Stellar Testnet)"
        }
        subtitle={
          sessionTxs.length > 0
            ? "Every real transaction executed from this browser session on Stellar Testnet"
            : "No transactions executed in this browser yet — showing live verified baseline proofs loaded from /api/proof"
        }
        headerAction={
          <Link
            to="/proof"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A] hover:underline"
          >
            <span>Full Proof Manifest</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        }
        padding="none"
      >
        {sessionTxs.length > 0 ? (
          <ul className="divide-y divide-slate-100">
            {sessionTxs.slice(0, 12).map((tx) => (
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
        ) : baselineProofTxs.length > 0 ? (
          <ul className="divide-y divide-slate-100">
            {baselineProofTxs.map((tx) => (
              <li
                key={tx.txHash}
                className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span className="text-sm font-medium text-slate-900">
                      {tx.proof}
                    </span>
                  </div>
                  <p className="truncate text-xs text-slate-500">
                    {tx.groupLabel}
                  </p>
                </div>
                <div className="shrink-0">
                  <TxHashLink hash={tx.txHash} explorerUrl={tx.explorerUrl} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="px-5 py-8 text-center text-sm text-slate-500">
            Loading live verified Stellar Testnet proofs...
          </div>
        )}
      </Card>
    </div>
  );
}

export default DashboardPage;
