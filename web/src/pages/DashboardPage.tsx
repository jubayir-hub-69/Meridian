import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  ExternalLink,
  Eye,
  Fingerprint,
  Plus,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import {
  VERIFIED_BASELINE_ACCOUNTS,
  useMeridian,
} from "../context/MeridianContext";
import {
  ActivityRow,
  AlertBanner,
  AnimatedNumber,
  Button,
  Card,
  DetailRow,
  EmptyState,
  Skeleton,
  SkeletonRows,
  Spinner,
  Toast,
  TxHashLink,
  cx,
  truncateMiddle,
} from "../components/UiPrimitives";
import { ACTIVITY_ICONS } from "../components/activityIcons";
import {
  classifyBalanceDisplay,
  isActiveAccountMatch,
  isBalanceUnavailable,
} from "../lib/accountGuards";
import { accountExplorerUrl, isWebAuthnSupported } from "../lib/stellar";

const PAGE_SIZE = 8;

const ACTION_CLASS =
  "group flex flex-col items-center gap-1.5 text-xs font-medium text-ink disabled:opacity-50 sm:flex-row sm:gap-2 sm:rounded-full sm:border sm:border-line-strong sm:py-2 sm:pr-4 sm:pl-2 sm:text-sm sm:transition-colors sm:hover:bg-sunken";

const ACTION_ICON_CLASS =
  "flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent transition-transform group-active:scale-90 sm:h-7 sm:w-7";

interface UnifiedActivityItem {
  id: string;
  hash: string;
  explorerUrl: string;
  title: string;
  meta: string;
  icon: ReactNode;
  sortTs: number;
  sortLedger: number;
}

function SecurityRow({
  to,
  label,
  detail,
  state,
  loading,
}: {
  to: string;
  label: string;
  detail: string;
  state: "on" | "attention" | "off";
  loading: boolean;
}) {
  return (
    <li>
      <Link to={to} className="group -mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-sunken">
        {loading ? (
          <Skeleton className="h-6 w-6 rounded-full" />
        ) : (
          <span
            className={cx(
              "flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
              state === "on" && "bg-ok-soft text-ok",
              state === "attention" && "bg-warn-soft text-warn",
              state === "off" && "border border-dashed border-line-strong text-subtle"
            )}
          >
            {state === "on" ? (
              <Check className="h-3.5 w-3.5" />
            ) : state === "attention" ? (
              <span className="text-xs font-bold">!</span>
            ) : (
              <Plus className="h-3 w-3" />
            )}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-ink">{label}</span>
          {loading ? (
            <Skeleton className="mt-1.5 h-3 w-32" />
          ) : (
            <span className="block text-xs text-subtle">{detail}</span>
          )}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}

function Welcome({
  busy,
  onCreate,
  onPasskey,
  onDemo,
}: {
  busy: boolean;
  onCreate: () => void;
  onPasskey: () => void;
  onDemo: () => void;
}) {
  return (
    <section className="rounded-3xl border border-line bg-surface px-6 py-12 text-center shadow-card sm:px-12 sm:py-16">
      <img
        src="/meridian-logo.png"
        alt="Meridian"
        width={72}
        height={72}
        fetchPriority="high"
        className="mx-auto mb-5 h-[72px] w-[72px] rounded-2xl shadow-card"
      />
      <h1 className="mx-auto max-w-lg text-3xl font-semibold tracking-[-0.03em] text-balance text-ink sm:text-4xl">
        One account to get paid, earn, and pay on Stellar
      </h1>
      <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-subtle">
        Start with a free test account and 15 USDC. You never need XLM for fees.
      </p>
      <div className="mt-8 flex flex-col items-center justify-center gap-2.5 sm:flex-row">
        <Button size="lg" loading={busy} icon={<Plus className="h-4 w-4" />} onClick={onCreate}>
          Create test account
        </Button>
        {isWebAuthnSupported() ? (
          <Button
            variant="outline"
            size="lg"
            disabled={busy}
            icon={<Fingerprint className="h-4 w-4" />}
            onClick={onPasskey}
          >
            Use a passkey
          </Button>
        ) : null}
        <Button variant="ghost" size="lg" icon={<Eye className="h-4 w-4" />} onClick={onDemo}>
          View demo account
        </Button>
      </div>
      <p className="mt-8 text-[13px] text-subtle">
        Judging or exploring?{" "}
        <Link to="/tour" className="link">
          Run every feature live
        </Link>
      </p>
    </section>
  );
}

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
  const [activityLimit, setActivityLimit] = useState<number>(PAGE_SIZE);
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  // Clear cross-account banners & reset pagination when switching or disconnecting accounts
  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setActionError(null);
      setActionSuccess(null);
      noticeAccountRef.current = currId;
    }
    setActivityLimit(PAGE_SIZE);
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
    const targetAccountId = activeAccount?.contractId ?? null;
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fundActiveAccount("15");
      if (isActiveAccountMatch(noticeAccountRef.current, targetAccountId)) {
        setActionSuccess(
          `Funded +${res.usdcAmount} real Circle Testnet USDC into your Smart Account.`
        );
      }
    } catch (err) {
      if (isActiveAccountMatch(noticeAccountRef.current, targetAccountId)) {
        setActionError(
          err instanceof Error ? err.message : "Failed to fund Circle USDC"
        );
      }
    }
  };

  // Merge browser-recorded account transactions with live on-chain USDC/EURC transfer events
  // from Soroban RPC (deduplicated by tx hash) so external & incoming payments appear live.
  const mergedActivity = useMemo<UnifiedActivityItem[]>(() => {
    const items: UnifiedActivityItem[] = [];
    const seenHashes = new Set<string>();

    for (const tx of accountTxs) {
      const key = tx.hash.toLowerCase();
      seenHashes.add(key);
      const Icon = ACTIVITY_ICONS[tx.category] ?? ShieldCheck;
      const parsedTs = Date.parse(tx.timestamp);
      items.push({
        id: tx.id,
        hash: tx.hash,
        explorerUrl: tx.explorerUrl,
        title: tx.label,
        meta: `${tx.ledger ? `Ledger ${tx.ledger.toLocaleString()} · ` : ""}${new Date(tx.timestamp).toLocaleString()}`,
        icon: <Icon className="h-4 w-4" />,
        sortTs: Number.isFinite(parsedTs) ? parsedTs : 0,
        sortLedger: tx.ledger ?? 0,
      });
    }

    for (const transfer of summary?.recentTransfers ?? []) {
      const key = transfer.txHash.toLowerCase();
      if (seenHashes.has(key)) continue;
      seenHashes.add(key);

      const numericAmt = Number(transfer.amountFormatted);
      const amtText = Number.isFinite(numericAmt)
        ? numericAmt.toFixed(2)
        : transfer.amountFormatted;
      const isIncoming = transfer.direction === "in";
      const parsedTs = transfer.timestamp ? Date.parse(transfer.timestamp) : NaN;
      const counterpartyShort = transfer.counterparty
        ? truncateMiddle(transfer.counterparty, 5, 4)
        : "unknown";
      const timeSegment =
        transfer.timestamp && Number.isFinite(parsedTs)
          ? ` · ${new Date(parsedTs).toLocaleString()}`
          : "";

      items.push({
        id: `onchain-${transfer.txHash}-${transfer.direction}-${transfer.ledger}`,
        hash: transfer.txHash,
        explorerUrl: transfer.explorerUrl,
        title: isIncoming
          ? `Received +${amtText} ${transfer.assetSymbol}${transfer.muxedId ? ` (Invoice #${transfer.muxedId})` : ""}`
          : `Sent -${amtText} ${transfer.assetSymbol}`,
        meta: `${isIncoming ? "From" : "To"} ${counterpartyShort} · Ledger ${transfer.ledger.toLocaleString()}${timeSegment} · On-chain`,
        icon: isIncoming ? (
          <ArrowDownLeft className="h-4 w-4 text-ok" />
        ) : (
          <ArrowUpRight className="h-4 w-4" />
        ),
        sortTs: Number.isFinite(parsedTs) ? parsedTs : 0,
        sortLedger: transfer.ledger ?? 0,
      });
    }

    items.sort((a, b) => {
      if (a.sortTs !== b.sortTs) return b.sortTs - a.sortTs;
      return b.sortLedger - a.sortLedger;
    });
    return items;
  }, [accountTxs, summary?.recentTransfers]);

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

  const syncing = Boolean(activeAccount && summaryLoading && !summary);

  const usdc = summary?.balances.USDC;
  const eurc = summary?.balances.EURC;
  const xlm = summary?.balances.XLM;
  const usdcDisplay = classifyBalanceDisplay(usdc);
  const usdcUnavailable = isBalanceUnavailable(usdc);
  const eurcUnavailable = isBalanceUnavailable(eurc);
  const xlmUnavailable = isBalanceUnavailable(xlm);
  const smartAccount = summary?.smartAccount;
  const yieldInfo = summary?.yield;
  const market = yieldInfo?.xoxnoUsdcMarket;
  const buffer = yieldInfo?.activePosition?.buffer;

  const relayerDown = Boolean(
    health && !health.relayer.ozChannelsConfigured && !health.relayer.sponsorConfigured
  );

  const activeRuleCount =
    smartAccount?.activeContextRulesCount ??
    smartAccount?.rules.filter((r) => r.active).length ??
    0;

  let agent: { state: "on" | "attention" | "off"; detail: string } = {
    state: "off",
    detail: "Let an AI agent pay, within limits you set",
  };
  if (smartAccount?.hasAgentSessionRule) {
    const allRevoked = Boolean(
      smartAccount.agentSessionRules?.length &&
        smartAccount.agentSessionRules.every((r) => Boolean(r.agentPolicy?.revoked))
    );
    if (smartAccount.agentPolicyStatus === "unknown") {
      agent = { state: "attention", detail: "Status unavailable" };
    } else if (smartAccount.agentPolicyStatus === "revoked" || allRevoked) {
      agent = { state: "attention", detail: "Revoked" };
    } else if (smartAccount.agentPolicyStatus === "expired") {
      agent = { state: "attention", detail: "Expired" };
    } else {
      agent = { state: "on", detail: "Active" };
    }
  }

  const activityCount = mergedActivity.length || matchedBaselineProofs.length;

  let activity: ReactNode;
  if (syncing) {
    activity = <SkeletonRows rows={3} label="Loading activity" className="px-5" />;
  } else if (mergedActivity.length > 0) {
    activity = (
      <ul className="stagger divide-y divide-line">
        {mergedActivity.slice(0, activityLimit).map((item) => (
          <ActivityRow
            key={item.id}
            icon={item.icon}
            title={item.title}
            meta={item.meta}
            trailing={<TxHashLink hash={item.hash} explorerUrl={item.explorerUrl} compact />}
          />
        ))}
      </ul>
    );
  } else if (matchedBaselineProofs.length > 0) {
    activity = (
      <ul className="stagger divide-y divide-line">
        {matchedBaselineProofs.slice(0, activityLimit).map((tx) => (
          <ActivityRow
            key={tx.id}
            icon={<ShieldCheck className="h-4 w-4" />}
            title={tx.label}
            meta="Fixed baseline proof · Verified on-chain"
            trailing={<TxHashLink hash={tx.hash} explorerUrl={tx.explorerUrl} compact />}
          />
        ))}
      </ul>
    );
  } else {
    activity = (
      <EmptyState
        title="No activity yet"
        description={
          canSign
            ? "In-browser actions and live on-chain USDC/EURC transfers for this account appear here."
            : "No recent transfers in the current RPC window. Full history is on Stellar Expert."
        }
      />
    );
  }

  return (
    <div className="space-y-5">
      {actionError ? (
        <Toast tone="error" title="Action failed" onDismiss={() => setActionError(null)}>
          {actionError}
        </Toast>
      ) : null}
      {actionSuccess ? (
        <Toast tone="success" title="Confirmed on Stellar Testnet" onDismiss={() => setActionSuccess(null)}>
          {actionSuccess}
        </Toast>
      ) : null}
      {summaryError ? (
        <AlertBanner
          tone="warning"
          title="Couldn't load live balances"
          action={
            <Button variant="outline" size="sm" onClick={() => void refreshSummary()}>
              Try again
            </Button>
          }
        >
          {summaryError}
        </AlertBanner>
      ) : null}
      {relayerDown ? (
        <AlertBanner tone="warning" title="Fee sponsorship is unavailable">
          The relayer isn't configured, so transactions will fail until it is.
        </AlertBanner>
      ) : null}

      {!activeAccount ? (
        <Welcome
          busy={accountActionBusy}
          onCreate={handleCreateAndFund}
          onPasskey={handleCreatePasskey}
          onDemo={() =>
            inspectAccount(VERIFIED_BASELINE_ACCOUNTS[0].id, VERIFIED_BASELINE_ACCOUNTS[0].label)
          }
        />
      ) : (
        <>
          <section className="rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-sm font-medium text-subtle">USDC balance</h1>
                {syncing ? (
                  <div role="status" className="mt-2 space-y-3">
                    <span className="sr-only">Loading balance</span>
                    <Skeleton className="h-12 w-52 rounded-xl sm:h-14" />
                    <Skeleton className="h-4 w-28" />
                  </div>
                ) : usdcUnavailable ? (
                  <div role="status" className="mt-2 space-y-2">
                    <p className="text-2xl leading-tight font-semibold tracking-[-0.02em] text-warn sm:text-3xl">
                      Balance unavailable
                    </p>
                    <p className="text-xs leading-relaxed text-subtle">
                      Couldn&apos;t read live USDC balance from Stellar Testnet RPC
                      {usdcDisplay.status === "unavailable" && usdcDisplay.readError
                        ? ` (${usdcDisplay.readError})`
                        : ""}
                      . Retry to load your real balance.
                    </p>
                    <div className="flex flex-wrap items-center gap-3 pt-0.5">
                      <Button
                        variant="outline"
                        size="sm"
                        loading={summaryLoading}
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                        onClick={() => void refreshSummary()}
                      >
                        Retry balance read
                      </Button>
                      <span className="text-xs text-subtle">
                        {eurcUnavailable ? (
                          "EURC balance unavailable"
                        ) : eurc ? (
                          <>
                            <AnimatedNumber value={eurc.amount} /> EURC
                          </>
                        ) : null}
                        {!xlmUnavailable && xlm && xlm.amount > 0 ? (
                          <> · {xlm.amount.toFixed(2)} XLM</>
                        ) : null}
                      </span>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="mt-1 text-[44px] leading-none font-semibold tracking-[-0.04em] text-ink sm:text-[56px]">
                      {usdc ? <AnimatedNumber value={usdc.amount} /> : "—"}
                    </p>
                    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-subtle">
                      {eurcUnavailable ? (
                        <>
                          <span className="text-warn">EURC balance unavailable</span>
                          <button
                            type="button"
                            disabled={summaryLoading}
                            onClick={() => void refreshSummary()}
                            className="link text-xs"
                          >
                            Retry
                          </button>
                        </>
                      ) : eurc ? (
                        <span>
                          <AnimatedNumber value={eurc.amount} /> EURC
                        </span>
                      ) : null}
                      {!xlmUnavailable && xlm && xlm.amount > 0 ? (
                        <span>· {xlm.amount.toFixed(2)} XLM</span>
                      ) : null}
                    </p>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => void refreshSummary()}
                disabled={summaryLoading}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-subtle transition-colors hover:bg-sunken hover:text-ink"
                aria-label="Refresh balances"
              >
                <RefreshCw className={cx("h-4 w-4", summaryLoading && "animate-spin")} />
              </button>
            </div>

            <div className="mt-7 flex justify-around gap-2 sm:justify-start">
              <Link to="/invoices" className={ACTION_CLASS}>
                <span className={ACTION_ICON_CLASS}>
                  <ArrowDownLeft className="h-5 w-5 sm:h-4 sm:w-4" />
                </span>
                Receive
              </Link>
              <Link to="/pay" className={ACTION_CLASS}>
                <span className={ACTION_ICON_CLASS}>
                  <ArrowUpRight className="h-5 w-5 sm:h-4 sm:w-4" />
                </span>
                Pay
              </Link>
              <Link to="/grow" className={ACTION_CLASS}>
                <span className={ACTION_ICON_CLASS}>
                  <TrendingUp className="h-5 w-5 sm:h-4 sm:w-4" />
                </span>
                Grow
              </Link>
              {canSign ? (
                <button type="button" onClick={handleFundMore} disabled={accountActionBusy} className={ACTION_CLASS}>
                  <span className={ACTION_ICON_CLASS}>
                    {accountActionBusy ? <Spinner size="sm" /> : <Plus className="h-5 w-5 sm:h-4 sm:w-4" />}
                  </span>
                  Add funds
                </button>
              ) : null}
            </div>
          </section>

          {!canSign ? (
            <div className="flex flex-col gap-3 rounded-xl bg-accent-soft py-2.5 pr-2.5 pl-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-center gap-2.5 text-[13px] text-ink">
                <Eye className="h-4 w-4 shrink-0 text-accent" />
                You're viewing a demo account. Create your own to make changes.
              </p>
              <Button size="sm" loading={accountActionBusy} onClick={handleCreateAndFund}>
                Create & Fund 15 USDC
              </Button>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <Card
              title="Earning"
              headerAction={
                <Link to="/grow" className="link text-[13px]">
                  Manage
                </Link>
              }
            >
              {syncing ? (
                <div role="status" className="space-y-3">
                  <span className="sr-only">Loading yield position</span>
                  <Skeleton className="h-8 w-36" />
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-4 w-full" />
                </div>
              ) : (
                <>
                  <p className="text-[28px] leading-tight font-semibold tracking-[-0.02em] text-ink">
                    {yieldInfo ? <AnimatedNumber value={yieldInfo.totalCollateralUsdc.amount} /> : "—"}{" "}
                    <span className="text-base font-medium text-subtle">USDC</span>
                  </p>
                  <p className="mt-1 text-sm">
                    {market ? (
                      <span className="font-medium text-ok">
                        {market.supplyApyPercent.toFixed(2)}% APY
                      </span>
                    ) : null}
                    <span className="text-subtle">
                      {yieldInfo?.activePosition?.active ? " on XOXNO" : " · nothing supplied yet"}
                    </span>
                  </p>
                  <div className="mt-4 border-t border-line pt-1.5">
                    <DetailRow label="Kept ready to spend">
                      <span className="tabular-nums">
                        {buffer && BigInt(buffer.raw) > 0n
                          ? `${buffer.amount.toFixed(2)} USDC`
                          : "Not set"}
                      </span>
                    </DetailRow>
                  </div>
                </>
              )}
            </Card>

            <Card title="Security">
              <ul>
                <SecurityRow
                  to="/recovery"
                  label="Smart account"
                  loading={syncing}
                  state={smartAccount?.isSmartAccount ? "on" : "off"}
                  detail={
                    smartAccount?.isSmartAccount
                      ? `${activeRuleCount} active access rule${activeRuleCount === 1 ? "" : "s"}`
                      : "Not detected"
                  }
                />
                <SecurityRow
                  to="/recovery"
                  label="Quantum-safe key"
                  loading={syncing}
                  state={smartAccount?.hasPqRecoverySigner ? "on" : "off"}
                  detail={smartAccount?.hasPqRecoverySigner ? "Added" : "Add a second key"}
                />
                <SecurityRow
                  to="/agents"
                  label="Agent spending limits"
                  loading={syncing}
                  state={agent.state}
                  detail={agent.detail}
                />
              </ul>
            </Card>
          </div>

          <Card
            title="Activity"
            padding="none"
            headerAction={
              <a
                href={accountExplorerUrl(activeAccount.contractId)}
                target="_blank"
                rel="noopener noreferrer"
                className="link inline-flex items-center gap-1 text-[13px]"
              >
                Stellar Expert
                <ExternalLink className="h-3 w-3" />
              </a>
            }
          >
            {activity}
            {!syncing && activityCount > PAGE_SIZE ? (
              <div className="flex justify-center border-t border-line py-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setActivityLimit((n) => (n < activityCount ? n + 20 : PAGE_SIZE))
                  }
                >
                  {activityLimit < activityCount
                    ? `Show more (${activityCount - activityLimit})`
                    : "Show less"}
                </Button>
              </div>
            ) : null}
          </Card>
        </>
      )}
    </div>
  );
}

export default DashboardPage;
