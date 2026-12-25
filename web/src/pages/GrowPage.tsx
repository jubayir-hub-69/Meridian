import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpRight,
  ExternalLink,
  Landmark,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  fetchAccountSummary,
  fetchOracles,
  type OracleAssetInspection,
  type OraclesResponseData,
  type XoxnoMarketInfo,
} from "../lib/api";
import {
  MAX_I128,
  buildSetBufferCall,
  buildSupplyExcessCall,
  buildWithdrawYieldCall,
  contractExplorerUrl,
  fromStroops,
  toStroops,
} from "../lib/stellar";
import {
  useMeridian,
  VERIFIED_BASELINE_ACCOUNTS,
} from "../context/MeridianContext";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  PageHeader,
  SectionDivider,
  SmartAccountRequiredBanner,
  Spinner,
  StatCard,
  StatusBadge,
  TxHashLink,
} from "../components/UiPrimitives";

const BUFFER_PRESETS = ["2.00", "5.00", "10.00"] as const;

interface ActionNotice {
  tone: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  txHash?: string;
  explorerUrl?: string;
}

function formatAgeSeconds(ageSecs: number): string {
  if (!Number.isFinite(ageSecs) || ageSecs < 0) return "—";
  if (ageSecs < 60) return `${ageSecs}s ago`;
  if (ageSecs < 3600) return `${Math.floor(ageSecs / 60)}m ${ageSecs % 60}s ago`;
  return `${(ageSecs / 3600).toFixed(1)}h ago`;
}

function formatMaxAgeWindow(maxAgeSecs: number): string {
  if (!Number.isFinite(maxAgeSecs) || maxAgeSecs <= 0) return "—";
  if (maxAgeSecs < 3600) return `${Math.round(maxAgeSecs / 60)}m max`;
  return `${Math.round(maxAgeSecs / 3600)}h heartbeat max`;
}

function OracleAssetCard({ asset }: { asset: OracleAssetInspection }) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-slate-900">
              {asset.symbol} / USD
            </span>
            <StatusBadge variant={asset.healthy ? "emerald" : "rose"} dot>
              {asset.healthy ? "Guard Passed" : `Fail-Closed (${asset.failureReason})`}
            </StatusBadge>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Quorum {asset.validSources}/{asset.totalSources} (min {asset.minSources}) ·
            Spread{" "}
            <span className="mono-num font-medium text-slate-700">
              {asset.spreadBps} bps
            </span>{" "}
            / {asset.maxDeviationBps} max · {formatMaxAgeWindow(asset.maxAgeSecs)}
          </p>
        </div>
      </div>

      <div className="mt-3 border-b border-slate-100 pb-3">
        <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
          On-Chain 3-Oracle Median
        </p>
        <p className="mono-num mt-0.5 text-2xl font-semibold tracking-tight text-slate-900">
          ${asset.medianPriceUsd.toFixed(6)}
        </p>
      </div>

      <div className="mt-3 space-y-2">
        {asset.readings.map((reading) => {
          const isHeartbeatFeed = reading.passed && reading.ageSecs >= 3600;
          const badgeLabel = !reading.passed
            ? reading.status
            : isHeartbeatFeed
              ? "In Heartbeat"
              : "Fresh";
          return (
            <div
              key={`${asset.symbol}-${reading.contract}-${reading.provider}`}
              className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-2 text-xs"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-slate-800">
                    {reading.provider}
                  </span>
                  <a
                    href={reading.contractExplorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 text-slate-400 hover:text-[#1E3A8A]"
                    title={`Inspect ${reading.provider} contract on Stellar Expert`}
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <p className="mono-num text-[11px] text-slate-500">
                  {formatAgeSeconds(reading.ageSecs)}
                  {isHeartbeatFeed ? " · 24h push heartbeat" : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="mono-num font-medium text-slate-900">
                  ${reading.normalizedPriceUsd.toFixed(6)}
                </span>
                <StatusBadge
                  variant={
                    !reading.passed
                      ? "rose"
                      : isHeartbeatFeed
                        ? "indigo"
                        : "emerald"
                  }
                  className="px-2 py-0 text-[11px]"
                >
                  {badgeLabel}
                </StatusBadge>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function GrowPage() {
  const {
    contracts,
    activeAccount,
    canSign,
    summary,
    summaryLoading,
    accountActionBusy,
    createFreshAccount,
    executeSmartAccountCall,
    refreshSummary,
  } = useMeridian();

  const [oracles, setOracles] = useState<OraclesResponseData | null>(null);
  const [oraclesLedger, setOraclesLedger] = useState<number | null>(null);
  const [oraclesLoading, setOraclesLoading] = useState<boolean>(true);
  const [oraclesError, setOraclesError] = useState<string | null>(null);
  const [publicXoxnoMarket, setPublicXoxnoMarket] =
    useState<XoxnoMarketInfo | null>(null);

  // Action inputs
  const [bufferInput, setBufferInput] = useState<string>("5.00");
  const [withdrawInput, setWithdrawInput] = useState<string>("1.00");
  const [busyAction, setBusyAction] = useState<
    "buffer" | "supply" | "withdraw_partial" | "withdraw_all" | null
  >(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);

  const loadOracles = useCallback(async () => {
    setOraclesLoading(true);
    setOraclesError(null);
    try {
      const res = await fetchOracles();
      setOracles(res.data);
      setOraclesLedger(res.ledger ?? null);
    } catch (err) {
      setOraclesError(
        err instanceof Error ? err.message : "Failed to inspect live 3-oracle guard"
      );
    } finally {
      setOraclesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOracles();
  }, [loadOracles]);

  // If no account is active yet, still read live XOXNO USDC market APY from Testnet API via summary
  useEffect(() => {
    if (summary?.yield.xoxnoUsdcMarket) {
      setPublicXoxnoMarket(summary.yield.xoxnoUsdcMarket);
      return;
    }
    let active = true;
    fetchAccountSummary(VERIFIED_BASELINE_ACCOUNTS[0].id)
      .then((res) => {
        if (active && res.data.yield.xoxnoUsdcMarket) {
          setPublicXoxnoMarket(res.data.yield.xoxnoUsdcMarket);
        }
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
    };
  }, [summary?.yield.xoxnoUsdcMarket]);

  const primaryPosition = summary?.yield.primary ?? null;
  const xoxnoMarket = summary?.yield.xoxnoUsdcMarket ?? publicXoxnoMarket;

  // Keep buffer input synchronized when a real buffer is loaded on-chain
  useEffect(() => {
    if (primaryPosition?.buffer?.raw && BigInt(primaryPosition.buffer.raw) > 0n) {
      const num = Number(primaryPosition.buffer.formatted);
      if (Number.isFinite(num)) {
        setBufferInput(num.toFixed(2));
      }
    }
  }, [primaryPosition?.buffer?.raw, primaryPosition?.buffer?.formatted]);

  const usdcBalanceRaw = BigInt(summary?.balances.USDC.raw ?? "0");
  const bufferRaw = BigInt(primaryPosition?.buffer?.raw ?? "0");
  const collateralRaw = BigInt(primaryPosition?.currentCollateral?.raw ?? "0");
  const excessRaw = usdcBalanceRaw > bufferRaw ? usdcBalanceRaw - bufferRaw : 0n;

  const usdcOracle = oracles?.assets.USDC ?? null;
  const usdcOracleHealthy = Boolean(usdcOracle?.healthy);

  const handleRefreshAll = async () => {
    await Promise.all([
      loadOracles(),
      activeAccount ? refreshSummary(activeAccount.contractId) : Promise.resolve(null),
    ]);
  };

  const handleCreateAndFund = async () => {
    setNotice(null);
    try {
      const { account, deployTxHash } = await createFreshAccount({
        fundUsdc: "15",
      });
      setNotice({
        tone: "success",
        title: "Smart Account deployed & funded with 15 REAL Circle USDC",
        message: `Your Smart Account (${account.contractId.slice(0, 8)}...) is live on Testnet. Set your liquid buffer (e.g. 5 USDC) and supply excess idle USDC to XOXNO Lending.`,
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

  const handleSetBuffer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !canSign) return;

    let stroops: bigint;
    try {
      stroops = toStroops(bufferInput, 7);
      if (stroops < 0n) throw new Error("Buffer cannot be negative");
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invalid buffer amount",
        message:
          err instanceof Error ? err.message : "Enter a valid USDC amount.",
      });
      return;
    }

    setBusyAction("buffer");
    setNotice(null);
    try {
      const call = buildSetBufferCall({
        smartAccountId: activeAccount.contractId,
        bufferStroops: stroops,
        contracts,
      });
      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        txLabel: `Set Liquid USDC Buffer to ${bufferInput} USDC`,
        txCategory: "yield",
      });

      setNotice({
        tone: "success",
        title: `Liquid Buffer Updated to ${fromStroops(stroops)} USDC`,
        message:
          "Updated your on-chain operating reserve. Only Circle USDC strictly above this buffer can be supplied to XOXNO Lending.",
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Failed to update liquid buffer",
        message:
          err instanceof Error
            ? err.message
            : "MeridianDeFiRouter.set_buffer rejected the call.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSupplyExcess = async () => {
    if (!activeAccount || !canSign) return;
    if (excessRaw <= 0n) {
      setNotice({
        tone: "warning",
        title: "No idle excess above liquid buffer",
        message: `Your Smart Account currently holds ${fromStroops(usdcBalanceRaw)} USDC and your liquid buffer is ${fromStroops(bufferRaw)} USDC. Lower your buffer or fund more Circle USDC first.`,
      });
      return;
    }

    setBusyAction("supply");
    setNotice(null);
    try {
      const call = buildSupplyExcessCall({
        smartAccountId: activeAccount.contractId,
        hubId: 1,
        spokeId: 1,
        contracts,
      });
      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        cpuLeeway: 2_000_000,
        txLabel: `Supply ${fromStroops(excessRaw)} Excess Circle USDC to Live XOXNO Lending`,
        txCategory: "yield",
      });

      setNotice({
        tone: "success",
        title: `Supplied ${fromStroops(excessRaw)} Circle USDC to Live XOXNO Lending`,
        message:
          "OracleGuard verified live 3-oracle USDC consensus before MeridianDeFiRouter supplied your idle surplus into XOXNO Core Hub 1.",
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Supply to XOXNO failed",
        message:
          err instanceof Error
            ? err.message
            : "MeridianDeFiRouter.supply_excess failed.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleWithdraw = async (fullExit: boolean) => {
    if (!activeAccount || !canSign) return;
    if (collateralRaw <= 0n) {
      setNotice({
        tone: "warning",
        title: "No active XOXNO position to withdraw",
        message: "Supply excess Circle USDC to XOXNO Lending first.",
      });
      return;
    }

    let amountStroops = MAX_I128;
    if (!fullExit) {
      try {
        amountStroops = toStroops(withdrawInput, 7);
        if (amountStroops <= 0n) {
          throw new Error("Withdrawal amount must be greater than 0");
        }
        if (amountStroops > collateralRaw) {
          throw new Error(
            `Requested withdrawal exceeds supplied collateral (${fromStroops(collateralRaw)} USDC). Use Full Clean Exit to withdraw 100%.`
          );
        }
      } catch (err) {
        setNotice({
          tone: "error",
          title: "Invalid withdrawal amount",
          message:
            err instanceof Error ? err.message : "Enter a valid USDC amount.",
        });
        return;
      }
    }

    setBusyAction(fullExit ? "withdraw_all" : "withdraw_partial");
    setNotice(null);
    try {
      const call = buildWithdrawYieldCall({
        smartAccountId: activeAccount.contractId,
        amountStroops,
        hubId: primaryPosition?.hubId || 1,
        contracts,
      });
      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        cpuLeeway: 2_000_000,
        txLabel: fullExit
          ? "Full Clean Exit XOXNO Yield Position -> Smart Account"
          : `Withdraw ${fromStroops(amountStroops)} USDC from XOXNO -> Smart Account`,
        txCategory: "yield",
      });

      setNotice({
        tone: "success",
        title: fullExit
          ? "Full Clean Exit Completed — Circle USDC Returned to Smart Account"
          : `Withdrew ${fromStroops(amountStroops)} Circle USDC to Smart Account`,
        message: fullExit
          ? "XOXNO Pool returned 100% of principal + accrued yield directly to your Smart Account and closed the Position NFT with zero dust."
          : "XOXNO Pool transferred real Circle USDC directly back to your Smart Account.",
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "XOXNO withdrawal failed",
        message:
          err instanceof Error
            ? err.message
            : "MeridianDeFiRouter.withdraw_yield failed.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Grow · 3-Oracle Guard + XOXNO Lending"
        title="Treasury Yield"
        subtitle="Protect your operating liquidity with an on-chain USDC buffer, automatically route idle surplus into live XOXNO Lending on Stellar Testnet, and require live 3-oracle consensus before every deposit."
        badge={
          oracles ? (
            <StatusBadge variant={oracles.allHealthy ? "emerald" : "rose"} dot>
              {oracles.allHealthy
                ? "3-Oracle Guard Healthy"
                : "Oracle Guard Fail-Closed"}
            </StatusBadge>
          ) : null
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            loading={oraclesLoading || summaryLoading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void handleRefreshAll()}
          >
            Refresh Live Data
          </Button>
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="XOXNO Yield & Buffer Controls"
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

      {oraclesError ? (
        <AlertBanner tone="error" title="Live 3-Oracle inspection error">
          {oraclesError}
        </AlertBanner>
      ) : null}

      {/* Top Live Position KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Smart Account Liquid USDC"
          value={
            summary ? `${Number(summary.balances.USDC.formatted).toFixed(4)} USDC` : "—"
          }
          subvalue={
            activeAccount
              ? `Idle excess: ${Number(fromStroops(excessRaw)).toFixed(4)} USDC`
              : "Create account to view balance"
          }
          icon={<Wallet className="h-4 w-4" />}
          loading={summaryLoading && !summary}
        />
        <StatCard
          label="Liquid Operating Buffer"
          value={
            primaryPosition?.buffer
              ? `${Number(primaryPosition.buffer.formatted).toFixed(2)} USDC`
              : activeAccount
                ? "0.00 USDC"
                : "—"
          }
          subvalue="Kept liquid in Smart Account"
          icon={<SlidersHorizontal className="h-4 w-4" />}
          tone="indigo"
          loading={summaryLoading && !summary}
        />
        <StatCard
          label="XOXNO Supplied Collateral"
          value={
            primaryPosition?.currentCollateral
              ? `${Number(primaryPosition.currentCollateral.formatted).toFixed(4)} USDC`
              : activeAccount
                ? "0.0000 USDC"
                : "—"
          }
          subvalue={
            primaryPosition && primaryPosition.xoxnoAccountId !== "0"
              ? `Position NFT #${primaryPosition.xoxnoAccountId}`
              : "No active XOXNO NFT yet"
          }
          icon={<Landmark className="h-4 w-4" />}
          tone="emerald"
          loading={summaryLoading && !summary}
        />
        <StatCard
          label="Live XOXNO USDC Supply APY"
          value={
            xoxnoMarket
              ? `${xoxnoMarket.supplyApyPercent.toFixed(4)}%`
              : "—"
          }
          subvalue={
            xoxnoMarket
              ? `Core Hub ${xoxnoMarket.hubId} · testnet-api.xoxno.com`
              : "Reading live XOXNO Testnet API"
          }
          icon={<TrendingUp className="h-4 w-4" />}
          tone="emerald"
        />
      </div>

      {/* XOXNO Position Controls & Market Proof */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Interactive Actions */}
        <div className="min-w-0 space-y-5 lg:col-span-7">
          <Card
            title="XOXNO Lending Position Controls"
            subtitle="Set your operating buffer, supply idle Circle USDC surplus under 3-oracle protection, or withdraw directly back to your Smart Account."
            headerAction={
              primaryPosition && primaryPosition.xoxnoAccountId !== "0" ? (
                <StatusBadge variant="emerald" dot>
                  Position NFT #{primaryPosition.xoxnoAccountId}
                </StatusBadge>
              ) : (
                <StatusBadge variant="neutral">Position Inactive</StatusBadge>
              )
            }
          >
            <div className="space-y-6">
              {/* Step 1: Set Liquid Buffer */}
              <form
                onSubmit={handleSetBuffer}
                className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      1. Update Liquid Operating Buffer
                    </h3>
                    <p className="text-xs text-slate-500">
                      Keep a minimum Circle USDC reserve liquid in your Smart Account. Only idle
                      surplus above this floor is eligible for XOXNO Lending yield.
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <div className="relative min-w-0 flex-1">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={bufferInput}
                      onChange={(e) => setBufferInput(e.target.value)}
                      placeholder="5.00"
                      aria-label="Liquid operating buffer in USDC"
                      className="mono-num w-full rounded-lg border border-slate-300 bg-white py-2 pr-14 pl-3 text-sm text-slate-900 focus:border-[#1E3A8A]"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs font-medium text-slate-400">
                      USDC
                    </span>
                  </div>
                  <Button
                    type="submit"
                    variant="outline"
                    loading={busyAction === "buffer"}
                    disabled={!canSign || busyAction !== null}
                    icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
                  >
                    Update Buffer
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-500">Presets:</span>
                  {BUFFER_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setBufferInput(preset)}
                      className={`mono-num rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        bufferInput === preset
                          ? "border-[#1E3A8A] bg-indigo-50 text-[#1E3A8A]"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      {preset} USDC
                    </button>
                  ))}
                </div>
              </form>

              {/* Step 2: Supply Excess with Pre-Flight 3-Oracle Guard Verdict */}
              <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      2. Supply Idle Excess to XOXNO Lending
                    </h3>
                    <p className="text-xs text-slate-500">
                      Route idle Circle USDC above your liquid buffer into live XOXNO Lending (Hub 1
                      Core). Fails closed if 3-oracle consensus fails.
                    </p>
                  </div>
                  <span className="mono-num rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-[#1E3A8A]">
                    Excess: {Number(fromStroops(excessRaw)).toFixed(4)} USDC
                  </span>
                </div>

                {/* Pre-Flight 3-Oracle Guard Verdict */}
                <div
                  className={`flex items-start gap-2.5 rounded-lg border p-3 text-xs ${
                    usdcOracleHealthy
                      ? "border-emerald-200 bg-emerald-50/70 text-emerald-950"
                      : oraclesLoading
                        ? "border-slate-200 bg-slate-50 text-slate-600"
                        : "border-rose-200 bg-rose-50/80 text-rose-950"
                  }`}
                >
                  {usdcOracleHealthy ? (
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  ) : oraclesLoading ? (
                    <Spinner size="xs" className="mt-0.5 shrink-0" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold">
                      Pre-Flight 3-Oracle Guard Verdict:{" "}
                      {oraclesLoading
                        ? "Checking live Testnet oracles..."
                        : usdcOracleHealthy
                          ? `APPROVED — USDC $${usdcOracle?.medianPriceUsd.toFixed(6)} (${usdcOracle?.validSources}/${usdcOracle?.totalSources} valid within heartbeat, ${usdcOracle?.spreadBps} bps spread)`
                          : `FAIL-CLOSED — ${usdcOracle?.failureReason ?? "Oracle unavailable"}`}
                    </p>
                    <p className="opacity-85">
                      {excessRaw > 0n
                        ? `Will route ${fromStroops(excessRaw)} Circle USDC into your isolated XOXNO Lending Position while keeping ${fromStroops(bufferRaw)} USDC liquid.`
                        : "Increase your USDC balance or lower your liquid buffer below your current balance to create supplyable excess."}
                    </p>
                  </div>
                </div>

                <Button
                  variant="primary"
                  loading={busyAction === "supply"}
                  disabled={
                    !canSign ||
                    busyAction !== null ||
                    !usdcOracleHealthy ||
                    excessRaw <= 0n
                  }
                  icon={<ArrowUpRight className="h-4 w-4" />}
                  onClick={() => void handleSupplyExcess()}
                >
                  Supply {excessRaw > 0n ? `${Number(fromStroops(excessRaw)).toFixed(2)} USDC` : "Idle Excess"} to XOXNO
                </Button>
              </div>

              {/* Step 3: Withdraw to Smart Account */}
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    3. Withdraw to Smart Account
                  </h3>
                  <p className="text-xs text-slate-500">
                    Withdraw partial or 100% of supplied Circle USDC directly from XOXNO Pool to
                    your Smart Account via non-custodial, zero-admin routing.
                  </p>
                </div>

                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <div className="relative min-w-0 flex-1">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={withdrawInput}
                      onChange={(e) => setWithdrawInput(e.target.value)}
                      placeholder="1.00"
                      aria-label="Partial withdrawal amount in USDC"
                      className="mono-num w-full rounded-lg border border-slate-300 bg-white py-2 pr-14 pl-3 text-sm text-slate-900 focus:border-[#1E3A8A]"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs font-medium text-slate-400">
                      USDC
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      loading={busyAction === "withdraw_partial"}
                      disabled={
                        !canSign || busyAction !== null || collateralRaw <= 0n
                      }
                      icon={<ArrowDownToLine className="h-3.5 w-3.5" />}
                      onClick={() => void handleWithdraw(false)}
                    >
                      Withdraw Partial
                    </Button>
                    <Button
                      variant="emerald"
                      loading={busyAction === "withdraw_all"}
                      disabled={
                        !canSign || busyAction !== null || collateralRaw <= 0n
                      }
                      icon={<ArrowDownToLine className="h-3.5 w-3.5" />}
                      onClick={() => void handleWithdraw(true)}
                    >
                      Full Clean Exit
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </Card>
        </div>

        {/* Right Side: Live XOXNO Position & Zero-Admin Contract Proof */}
        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Card
            title="Live XOXNO Position Telemetry"
            subtitle="Live on-chain XOXNO Lending position balance and market APY on Stellar Testnet."
          >
            <dl className="divide-y divide-slate-100 text-xs">
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-slate-500">XOXNO Position NFT ID</dt>
                <dd className="mono-num font-semibold text-slate-900">
                  {primaryPosition && primaryPosition.xoxnoAccountId !== "0"
                    ? `#${primaryPosition.xoxnoAccountId}`
                    : "None (Closed / Unopened)"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-slate-500">Market Pool</dt>
                <dd className="font-medium text-slate-900">
                  {xoxnoMarket
                    ? `${xoxnoMarket.hubName} (Hub ${xoxnoMarket.hubId} · Spoke 1)`
                    : "Core Hub 1 · Spoke 1"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-slate-500">Live Supply / Borrow APY</dt>
                <dd className="mono-num font-medium text-emerald-700">
                  {xoxnoMarket
                    ? `${xoxnoMarket.supplyApyPercent.toFixed(4)}% / ${xoxnoMarket.borrowApyPercent.toFixed(4)}%`
                    : "—"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-slate-500">Lifetime Supplied</dt>
                <dd className="mono-num font-medium text-slate-900">
                  {primaryPosition?.totalSupplied
                    ? `${primaryPosition.totalSupplied.formatted} USDC`
                    : "0.0000000 USDC"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-slate-500">Lifetime Withdrawn</dt>
                <dd className="mono-num font-medium text-slate-900">
                  {primaryPosition?.totalWithdrawn
                    ? `${primaryPosition.totalWithdrawn.formatted} USDC`
                    : "0.0000000 USDC"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-slate-500">XOXNO Indexed Ledger</dt>
                <dd className="mono-num text-slate-700">
                  {xoxnoMarket?.indexedLedger
                    ? xoxnoMarket.indexedLedger.toLocaleString()
                    : "—"}
                </dd>
              </div>
            </dl>
          </Card>

          <Card
            title="Non-Custodial On-Chain Wiring"
            subtitle="Immutable, zero-admin routing addresses locked at deployment — distinct from the Parity Swap Router (CBYJB3...) used on /pay."
            headerAction={
              <StatusBadge variant="indigo">
                Yield Router ({contracts.defiRouterId.slice(0, 6)}...)
              </StatusBadge>
            }
          >
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-500">
                  Yield Router ({contracts.defiRouterId.slice(0, 6)}...)
                </span>
                <AddressPill
                  label="Yield Router"
                  address={contracts.defiRouterId}
                  explorerUrl={contractExplorerUrl(contracts.defiRouterId)}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-500">OracleGuard</span>
                <AddressPill
                  address={contracts.oracleGuardId}
                  explorerUrl={contractExplorerUrl(contracts.oracleGuardId)}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-500">XOXNO Controller</span>
                <AddressPill
                  address={contracts.xoxnoController}
                  explorerUrl={contractExplorerUrl(contracts.xoxnoController)}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-500">XOXNO Position NFT</span>
                <AddressPill
                  address={contracts.xoxnoPositionNft}
                  explorerUrl={contractExplorerUrl(contracts.xoxnoPositionNft)}
                />
              </div>
            </div>
          </Card>
        </div>
      </div>

      <SectionDivider label="Live 3-Oracle Consensus Guard" />

      {/* Live 3-Oracle Consensus Health Card */}
      <Card
        title="Live 3-Oracle Consensus Health"
        subtitle="USDC & XLM use Reflector CEX + RedStone + Chainlink Proxy; EURC uses Reflector CEX + Reflector FX + Chainlink Proxy (Reflector CEX/FX share a provider and Chainlink is a proxy on Testnet). Any stale feed, divergence breach, or sub-quorum condition fails closed."
        headerAction={
          <div className="flex flex-wrap items-center gap-2">
            {oraclesLedger ? (
              <StatusBadge variant="neutral">
                Ledger {oraclesLedger.toLocaleString()}
              </StatusBadge>
            ) : null}
            {oracles ? (
              <StatusBadge
                variant={oracles.allHealthy ? "emerald" : "rose"}
                dot
              >
                {oracles.allHealthy ? "All 3 Assets Healthy" : "Fail-Closed Triggered"}
              </StatusBadge>
            ) : null}
          </div>
        }
      >
        {oraclesLoading && !oracles ? (
          <div className="flex items-center justify-center gap-3 py-10 text-sm text-slate-500">
            <Spinner size="md" />
            <span>Reading live Testnet oracle feeds on-chain...</span>
          </div>
        ) : oracles ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <OracleAssetCard asset={oracles.assets.USDC} />
            <OracleAssetCard asset={oracles.assets.XLM} />
            <OracleAssetCard asset={oracles.assets.EURC} />
          </div>
        ) : (
          <div className="flex items-center gap-2 py-6 text-sm text-slate-500">
            <Activity className="h-4 w-4" />
            <span>Oracle telemetry unavailable. Click Refresh Live Data to retry.</span>
          </div>
        )}
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
        <span>
          Inspect full 3-oracle quorum rules, 24h push heartbeat windows, and XOXNO yield router specs.
        </span>
        <Link
          to="/docs"
          className="inline-flex shrink-0 items-center font-semibold text-[#1E3A8A] hover:underline"
        >
          Learn how 3-Oracle Yield Protection works in Docs →
        </Link>
      </div>
    </div>
  );
}

export default GrowPage;
