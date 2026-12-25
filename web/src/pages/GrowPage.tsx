import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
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
  ActionToast,
  AddressPill,
  AlertBanner,
  AnimatedNumber,
  Button,
  Card,
  DetailRow,
  Disclosure,
  PageHeader,
  Segmented,
  Skeleton,
  SmartAccountRequiredBanner,
  Spinner,
  StatusBadge,
  cx,
  type ActionNotice,
} from "../components/UiPrimitives";

const BUFFER_PRESETS = ["2.00", "5.00", "10.00"] as const;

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

function OracleAssetRows({ asset }: { asset: OracleAssetInspection }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">
          {asset.symbol}{" "}
          <span className="tabular-nums">${asset.medianPriceUsd.toFixed(6)}</span>
        </p>
        <StatusBadge variant={asset.healthy ? "emerald" : "rose"} dot>
          {asset.healthy ? "Passed" : `Refusing (${asset.failureReason})`}
        </StatusBadge>
      </div>
      <p className="mt-0.5 text-xs text-subtle">
        {asset.validSources}/{asset.totalSources} sources (min {asset.minSources}) · spread{" "}
        {asset.spreadBps} of {asset.maxDeviationBps} bps · {formatMaxAgeWindow(asset.maxAgeSecs)}
      </p>
      <ul className="mt-2 divide-y divide-line rounded-xl bg-sunken px-3">
        {asset.readings.map((reading) => (
          <li
            key={`${asset.symbol}-${reading.contract}-${reading.provider}`}
            className="flex items-center gap-3 py-2 text-xs"
          >
            <a
              href={reading.contractExplorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-w-0 flex-1 items-center gap-1 text-muted hover:text-accent"
              title={`Inspect ${reading.provider} contract on Stellar Expert`}
            >
              <span className="truncate">{reading.provider}</span>
              <ExternalLink className="h-3 w-3 shrink-0" />
            </a>
            <span className="mono-num text-ink">${reading.normalizedPriceUsd.toFixed(4)}</span>
            <span className={cx("w-24 text-right tabular-nums", reading.passed ? "text-subtle" : "text-bad")}>
              {reading.passed ? formatAgeSeconds(reading.ageSecs) : reading.status}
            </span>
          </li>
        ))}
      </ul>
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
  const [tab, setTab] = useState<"supply" | "withdraw" | "buffer">("supply");
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      noticeAccountRef.current = currId;
    }
  }, [activeAccount?.contractId]);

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
            `Requested withdrawal exceeds supplied collateral (${fromStroops(collateralRaw)} USDC). Use Withdraw everything to take out the full supplied balance.`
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
          ? "XOXNO Pool returned all supplied principal + accrued yield directly to your Smart Account and closed the Position NFT with zero dust."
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

  const syncing = Boolean(activeAccount && summaryLoading && !summary);
  const supplied = Number(primaryPosition?.currentCollateral?.formatted ?? "0");
  const liquid = Number(summary?.balances.USDC.formatted ?? "0");
  const total = supplied + liquid;
  const earningShare = total > 0 ? (supplied / total) * 100 : 0;
  const excess = Number(fromStroops(excessRaw));
  const buffer = Number(fromStroops(bufferRaw));
  const hasPosition = Boolean(primaryPosition && primaryPosition.xoxnoAccountId !== "0");

  return (
    <div className="space-y-5">
      <PageHeader
        title="Grow"
        subtitle="Earn interest on USDC you aren't using, and take it back any time."
        actions={
          <Button
            variant="outline"
            size="sm"
            loading={oraclesLoading || summaryLoading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void handleRefreshAll()}
          >
            Refresh
          </Button>
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="yield"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      <ActionToast notice={notice} onDismiss={() => setNotice(null)} />

      {oraclesError ? (
        <AlertBanner tone="error" title="Couldn't check the price oracles">
          {oraclesError}
        </AlertBanner>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <Card padding="lg">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-medium text-subtle">Earning</p>
            {xoxnoMarket ? (
              <StatusBadge variant="emerald">
                {xoxnoMarket.supplyApyPercent.toFixed(2)}% APY
              </StatusBadge>
            ) : (
              <Skeleton className="h-5 w-20 rounded-full" />
            )}
          </div>
          {syncing ? (
            <div role="status" className="mt-2 space-y-5">
              <span className="sr-only">Loading position</span>
              <Skeleton className="h-12 w-44 rounded-xl" />
              <Skeleton className="h-2.5 w-full rounded-full" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : (
            <>
              <p className="mt-1 text-[44px] leading-none font-semibold tracking-[-0.04em] text-ink">
                {summary ? <AnimatedNumber value={supplied} /> : "—"}
                <span className="ml-2 text-lg font-medium tracking-normal text-subtle">USDC</span>
              </p>
              <div className="mt-7 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-sunken">
                <span
                  className="rounded-full bg-ok transition-[width] duration-700 ease-out-soft"
                  style={{ width: `${earningShare}%` }}
                />
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-3 text-xs">
                <div>
                  <dt className="flex items-center gap-1.5 text-subtle">
                    <span className="h-2 w-2 rounded-full bg-ok" />
                    Earning
                  </dt>
                  <dd className="mt-0.5 text-sm font-medium tabular-nums text-ink">{supplied.toFixed(2)}</dd>
                </div>
                <div>
                  <dt className="flex items-center gap-1.5 text-subtle">
                    <span className="h-2 w-2 rounded-full bg-line-strong" />
                    In account
                  </dt>
                  <dd className="mt-0.5 text-sm font-medium tabular-nums text-ink">{liquid.toFixed(2)}</dd>
                </div>
                <div>
                  <dt className="text-subtle">Keep ready</dt>
                  <dd className="mt-0.5 text-sm font-medium tabular-nums text-ink">{buffer.toFixed(2)}</dd>
                </div>
              </dl>
            </>
          )}
        </Card>

        <Card padding="lg">
          <Segmented
            ariaLabel="Yield actions"
            full
            value={tab}
            onChange={setTab}
            options={[
              { value: "supply", label: "Supply" },
              { value: "withdraw", label: "Withdraw" },
              { value: "buffer", label: "Keep ready" },
            ]}
          />

          <div key={tab} className="mt-5 animate-fade">
            {tab === "supply" ? (
              <div className="space-y-4">
                <div>
                  <p className="text-xs text-subtle">Available to supply</p>
                  <p className="text-2xl font-semibold tabular-nums text-ink">{excess.toFixed(2)} USDC</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-subtle">
                    {excessRaw > 0n
                      ? `Keeps ${buffer.toFixed(2)} USDC in your account.`
                      : "Add USDC or lower the amount you keep ready."}
                  </p>
                </div>
                <Button
                  size="lg"
                  fullWidth
                  loading={busyAction === "supply"}
                  disabled={!canSign || busyAction !== null || !usdcOracleHealthy || excessRaw <= 0n}
                  onClick={() => void handleSupplyExcess()}
                >
                  {excessRaw > 0n ? `Supply ${excess.toFixed(2)} USDC` : "Nothing to supply"}
                </Button>
                <p
                  className={cx(
                    "flex items-center justify-center gap-1.5 text-xs",
                    usdcOracleHealthy || oraclesLoading ? "text-subtle" : "text-bad"
                  )}
                >
                  {oraclesLoading ? (
                    <>
                      <Spinner size="xs" /> Checking the USDC price
                    </>
                  ) : usdcOracleHealthy ? (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5 text-ok" /> USDC price verified by{" "}
                      {usdcOracle?.validSources} oracles
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="h-3.5 w-3.5" /> Paused: {usdcOracle?.failureReason ?? "oracle unavailable"}
                    </>
                  )}
                </p>
              </div>
            ) : tab === "withdraw" ? (
              <div className="space-y-4">
                <div>
                  <label htmlFor="grow-withdraw" className="field-label">
                    Amount (USDC)
                  </label>
                  <input
                    id="grow-withdraw"
                    type="text"
                    inputMode="decimal"
                    value={withdrawInput}
                    onChange={(e) => setWithdrawInput(e.target.value)}
                    placeholder="1.00"
                    className="field mono-num"
                  />
                </div>
                <Button
                  size="lg"
                  fullWidth
                  loading={busyAction === "withdraw_partial"}
                  disabled={!canSign || busyAction !== null || collateralRaw <= 0n}
                  onClick={() => void handleWithdraw(false)}
                >
                  Withdraw
                </Button>
                <Button
                  variant="ghost"
                  fullWidth
                  loading={busyAction === "withdraw_all"}
                  disabled={!canSign || busyAction !== null || collateralRaw <= 0n}
                  onClick={() => void handleWithdraw(true)}
                >
                  Withdraw everything
                </Button>
                {collateralRaw <= 0n ? (
                  <p className="text-center text-xs text-subtle">You have nothing supplied yet.</p>
                ) : null}
              </div>
            ) : (
              <form onSubmit={handleSetBuffer} className="space-y-4">
                <div>
                  <label htmlFor="grow-buffer" className="field-label">
                    Always keep in your account (USDC)
                  </label>
                  <input
                    id="grow-buffer"
                    type="text"
                    inputMode="decimal"
                    value={bufferInput}
                    onChange={(e) => setBufferInput(e.target.value)}
                    placeholder="5.00"
                    className="field mono-num"
                  />
                  <div className="mt-2.5 flex gap-1.5">
                    {BUFFER_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setBufferInput(preset)}
                        className={cx(
                          "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors",
                          bufferInput === preset
                            ? "bg-accent-soft text-accent"
                            : "bg-sunken text-muted hover:text-ink"
                        )}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
                <Button
                  type="submit"
                  size="lg"
                  fullWidth
                  loading={busyAction === "buffer"}
                  disabled={!canSign || busyAction !== null}
                >
                  Save
                </Button>
                <p className="text-center text-xs text-subtle">Only money above this can be supplied.</p>
              </form>
            )}
          </div>
        </Card>
      </div>

      <Disclosure
        title="Price safety checks"
        meta={
          oracles ? (
            <StatusBadge variant={oracles.allHealthy ? "emerald" : "rose"} dot>
              {oracles.allHealthy ? "All healthy" : "Refusing"}
            </StatusBadge>
          ) : oraclesLoading ? (
            <Skeleton className="h-5 w-20 rounded-full" />
          ) : null
        }
      >
        <p className="mb-4 text-[13px] text-subtle">
          Supplying only works while three independent price feeds agree. Reflector CEX and FX share a
          provider; Chainlink is a Testnet proxy.
          {oraclesLedger ? ` Read at ledger ${oraclesLedger.toLocaleString()}.` : ""}
        </p>
        {oracles ? (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3 md:gap-4">
            <OracleAssetRows asset={oracles.assets.USDC} />
            <OracleAssetRows asset={oracles.assets.XLM} />
            <OracleAssetRows asset={oracles.assets.EURC} />
          </div>
        ) : (
          <p className="text-[13px] text-subtle">Oracle data unavailable. Press Refresh to retry.</p>
        )}
      </Disclosure>

      <Disclosure title="Position details and contracts" meta={hasPosition ? `Position #${primaryPosition?.xoxnoAccountId}` : null}>
        <div className="divide-y divide-line">
          <DetailRow label="Market">
            {xoxnoMarket ? `${xoxnoMarket.hubName} (Hub ${xoxnoMarket.hubId} · Spoke 1)` : "Core Hub 1 · Spoke 1"}
          </DetailRow>
          <DetailRow label="Supply / borrow APY">
            <span className="tabular-nums">
              {xoxnoMarket
                ? `${xoxnoMarket.supplyApyPercent.toFixed(4)}% / ${xoxnoMarket.borrowApyPercent.toFixed(4)}%`
                : "—"}
            </span>
          </DetailRow>
          <DetailRow label="Lifetime supplied">
            <span className="tabular-nums">{primaryPosition?.totalSupplied?.formatted ?? "0.0000000"} USDC</span>
          </DetailRow>
          <DetailRow label="Lifetime withdrawn">
            <span className="tabular-nums">{primaryPosition?.totalWithdrawn?.formatted ?? "0.0000000"} USDC</span>
          </DetailRow>
          <DetailRow label="Indexed ledger">
            <span className="tabular-nums">{xoxnoMarket?.indexedLedger?.toLocaleString() ?? "—"}</span>
          </DetailRow>
          <DetailRow label="Yield router">
            <AddressPill address={contracts.defiRouterId} explorerUrl={contractExplorerUrl(contracts.defiRouterId)} />
          </DetailRow>
          <DetailRow label="OracleGuard">
            <AddressPill address={contracts.oracleGuardId} explorerUrl={contractExplorerUrl(contracts.oracleGuardId)} />
          </DetailRow>
          <DetailRow label="XOXNO controller">
            <AddressPill address={contracts.xoxnoController} explorerUrl={contractExplorerUrl(contracts.xoxnoController)} />
          </DetailRow>
          <DetailRow label="Position NFT">
            <AddressPill address={contracts.xoxnoPositionNft} explorerUrl={contractExplorerUrl(contracts.xoxnoPositionNft)} />
          </DetailRow>
        </div>
        <Link to="/docs" className="link mt-3 inline-block text-[13px]">
          How yield and oracles work
        </Link>
      </Disclosure>
    </div>
  );
}

export default GrowPage;
