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
  buildRenewPositionCall,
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
const SUPPLY_PRESETS = ["1.00", "2.00", "5.00"] as const;
const PRIOR_BUFFER_STORAGE_KEY = "meridian_grow_prior_buffer_v1";

function readPriorBufferStroops(contractId: string | undefined): bigint | null {
  if (!contractId || typeof window === "undefined") return null;
  try {
    const rawMap = JSON.parse(
      window.localStorage.getItem(PRIOR_BUFFER_STORAGE_KEY) || "{}"
    ) as Record<string, string>;
    const val = rawMap[contractId];
    if (typeof val === "string" && /^\d+$/.test(val)) {
      return BigInt(val);
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writePriorBufferStroops(
  contractId: string | undefined,
  stroops: bigint | null
): void {
  if (!contractId || typeof window === "undefined") return;
  try {
    const rawMap = JSON.parse(
      window.localStorage.getItem(PRIOR_BUFFER_STORAGE_KEY) || "{}"
    ) as Record<string, string>;
    if (stroops === null) {
      delete rawMap[contractId];
    } else {
      rawMap[contractId] = stroops.toString();
    }
    window.localStorage.setItem(PRIOR_BUFFER_STORAGE_KEY, JSON.stringify(rawMap));
  } catch {
    // Ignore storage write errors
  }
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

function parseOptionalStroops(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return toStroops(trimmed, 7);
  } catch {
    return null;
  }
}

function formatStroopsShort(raw: bigint): string {
  const n = Number(fromStroops(raw, 7));
  if (!Number.isFinite(n)) return fromStroops(raw, 7);
  const two = n.toFixed(2);
  if (toStroops(two, 7) === raw) return two;
  return fromStroops(raw, 7).replace(/0+$/, "").replace(/\.$/, "");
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
  const [supplyInput, setSupplyInput] = useState<string>("");
  const [supplyProgress, setSupplyProgress] = useState<string | null>(null);
  const [withdrawInput, setWithdrawInput] = useState<string>("");
  const [priorBufferRaw, setPriorBufferRaw] = useState<bigint | null>(() =>
    readPriorBufferStroops(activeAccount?.contractId)
  );
  const [restoreBufferOnExit, setRestoreBufferOnExit] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<
    "buffer" | "supply" | "withdraw_partial" | "withdraw_all" | "renew" | null
  >(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const [tab, setTab] = useState<"supply" | "withdraw" | "buffer">("supply");
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      setSupplyInput("");
      setWithdrawInput("");
      setSupplyProgress(null);
      setPriorBufferRaw(readPriorBufferStroops(currId ?? undefined));
      setRestoreBufferOnExit(true);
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

  // Keep Supply input empty by default so users never accidentally supply their full balance
  const parsedCustomSupply = parseOptionalStroops(supplyInput);
  const effectiveSupplyStroops =
    parsedCustomSupply !== null && parsedCustomSupply > 0n
      ? parsedCustomSupply
      : 0n;
  const supplyExceedsBalance =
    parsedCustomSupply !== null && parsedCustomSupply > usdcBalanceRaw;
  const supplyInvalidFormat =
    supplyInput.trim() !== "" &&
    (parsedCustomSupply === null || parsedCustomSupply <= 0n);
  const needsTwoStepBufferAdjust =
    !supplyInvalidFormat &&
    !supplyExceedsBalance &&
    effectiveSupplyStroops > 0n &&
    effectiveSupplyStroops !== excessRaw;
  const targetBufferForCustomSupply = needsTwoStepBufferAdjust
    ? usdcBalanceRaw - effectiveSupplyStroops
    : bufferRaw;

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

      // Explicit user-chosen reserve target supersedes any earlier auto-saved prior buffer
      writePriorBufferStroops(activeAccount.contractId, null);
      setPriorBufferRaw(null);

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

  const handleSupply = async () => {
    if (!activeAccount || !canSign) return;

    if (supplyInvalidFormat) {
      setNotice({
        tone: "error",
        title: "Invalid lend amount",
        message: "Enter a positive USDC amount (up to 7 decimal places).",
      });
      return;
    }
    if (supplyExceedsBalance) {
      setNotice({
        tone: "error",
        title: "Amount exceeds available USDC",
        message: `You currently have ${fromStroops(usdcBalanceRaw)} USDC available in your Smart Account.`,
      });
      return;
    }
    if (effectiveSupplyStroops <= 0n) {
      setNotice({
        tone: "warning",
        title: "No USDC selected to supply",
        message: `Your Smart Account currently holds ${fromStroops(usdcBalanceRaw)} USDC and your liquid buffer is ${fromStroops(bufferRaw)} USDC. Enter a custom amount up to ${fromStroops(usdcBalanceRaw)} USDC or add more Circle USDC first.`,
      });
      return;
    }

    const amountDisplay = formatStroopsShort(effectiveSupplyStroops);
    const requiresBufferStep = effectiveSupplyStroops !== excessRaw;
    const nextBufferStroops = usdcBalanceRaw - effectiveSupplyStroops;

    setBusyAction("supply");
    setNotice(null);
    let step1TxHash: string | undefined;
    let step1ExplorerUrl: string | undefined;

    try {
      if (requiresBufferStep) {
        setSupplyProgress(
          `Step 1/2: Setting reserve target to ${formatStroopsShort(nextBufferStroops)} USDC…`
        );
        const bufferCall = buildSetBufferCall({
          smartAccountId: activeAccount.contractId,
          bufferStroops: nextBufferStroops,
          contracts,
        });
        const bufferRes = await executeSmartAccountCall({
          contractId: bufferCall.contractId,
          method: bufferCall.method,
          args: bufferCall.args,
          txLabel: `Adjust Liquid USDC Buffer to ${formatStroopsShort(nextBufferStroops)} USDC`,
          txCategory: "yield",
          skipSummaryRefresh: true,
        });
        step1TxHash = bufferRes.hash;
        step1ExplorerUrl = bufferRes.explorerUrl;
        setSupplyProgress(`Step 2/2: Supplying ${amountDisplay} USDC to XOXNO…`);
      } else {
        setSupplyProgress(`Supplying ${amountDisplay} USDC to XOXNO…`);
      }

      const supplyCall = buildSupplyExcessCall({
        smartAccountId: activeAccount.contractId,
        hubId: 1,
        spokeId: 1,
        contracts,
      });
      const res = await executeSmartAccountCall({
        contractId: supplyCall.contractId,
        method: supplyCall.method,
        args: supplyCall.args,
        cpuLeeway: 2_000_000,
        txLabel: `Supply ${amountDisplay} Circle USDC to Live XOXNO Lending`,
        txCategory: "yield",
      });

      // Remember the user's pre-supply reserve target so full exit can restore it automatically
      if (requiresBufferStep && priorBufferRaw === null && bufferRaw !== nextBufferStroops) {
        writePriorBufferStroops(activeAccount.contractId, bufferRaw);
        setPriorBufferRaw(bufferRaw);
        setRestoreBufferOnExit(true);
      }

      setSupplyInput("");
      setWithdrawInput("");
      setNotice({
        tone: "success",
        title: `Supplied ${amountDisplay} Circle USDC to Live XOXNO Lending`,
        message: requiresBufferStep
          ? `Completed 2 on-chain steps: updated liquid buffer to ${formatStroopsShort(nextBufferStroops)} USDC via set_buffer, then verified live 3-oracle USDC consensus and supplied ${amountDisplay} USDC into XOXNO Core Hub 1.`
          : "OracleGuard verified live 3-oracle USDC consensus before MeridianDeFiRouter supplied your idle surplus into XOXNO Core Hub 1.",
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
    } catch (err) {
      if (step1TxHash) {
        void refreshSummary(activeAccount.contractId);
      }
      setNotice({
        tone: "error",
        title: step1TxHash
          ? "Step 1 (set_buffer) confirmed, Step 2 (supply_excess) failed"
          : "Supply to XOXNO failed",
        message:
          err instanceof Error
            ? err.message
            : "MeridianDeFiRouter.supply_excess failed.",
        txHash: step1TxHash,
        explorerUrl: step1ExplorerUrl,
      });
    } finally {
      setBusyAction(null);
      setSupplyProgress(null);
    }
  };

  const handleRenewPosition = async () => {
    if (!activeAccount || !canSign || !hasPosition) return;
    setBusyAction("renew");
    setNotice(null);

    try {
      const call = buildRenewPositionCall({
        smartAccountId: activeAccount.contractId,
        contracts,
      });
      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        cpuLeeway: 2_000_000,
        txLabel: `Renew XOXNO Yield Position #${primaryPosition?.xoxnoAccountId ?? ""} TTL`,
        txCategory: "yield",
      });

      setNotice({
        tone: "success",
        title: `Renewed XOXNO Position #${primaryPosition?.xoxnoAccountId ?? ""}`,
        message:
          "Extended on-chain storage TTL for your MeridianDeFiRouter yield record and active XOXNO Lending account.",
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });
      void refreshSummary(activeAccount.contractId);
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Position renewal failed",
        message:
          err instanceof Error
            ? err.message
            : "MeridianDeFiRouter.renew_position failed.",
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

    const shouldRestorePriorBuffer = Boolean(
      fullExit &&
        restoreBufferOnExit &&
        priorBufferRaw !== null &&
        priorBufferRaw !== bufferRaw
    );
    const restoreTargetStroops = shouldRestorePriorBuffer ? priorBufferRaw : null;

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
        skipSummaryRefresh: shouldRestorePriorBuffer,
      });

      let restoredBufferLabel: string | null = null;
      let restoreWarning: string | null = null;
      if (restoreTargetStroops !== null) {
        const targetLabel = formatStroopsShort(restoreTargetStroops);
        try {
          const restoreCall = buildSetBufferCall({
            smartAccountId: activeAccount.contractId,
            bufferStroops: restoreTargetStroops,
            contracts,
          });
          await executeSmartAccountCall({
            contractId: restoreCall.contractId,
            method: restoreCall.method,
            args: restoreCall.args,
            txLabel: `Restore Reserve Target to ${targetLabel} USDC`,
            txCategory: "yield",
          });
          restoredBufferLabel = targetLabel;
          writePriorBufferStroops(activeAccount.contractId, null);
          setPriorBufferRaw(null);
        } catch (restoreErr) {
          void refreshSummary(activeAccount.contractId);
          restoreWarning =
            restoreErr instanceof Error
              ? restoreErr.message
              : "Could not restore previous reserve target.";
        }
      }

      setSupplyInput("");
      setWithdrawInput("");
      setNotice({
        tone: restoreWarning ? "warning" : "success",
        title: fullExit
          ? restoredBufferLabel
            ? `Full Clean Exit Completed · Reserve Restored to ${restoredBufferLabel} USDC`
            : "Full Clean Exit Completed — Circle USDC Returned to Smart Account"
          : `Withdrew ${fromStroops(amountStroops)} Circle USDC to Smart Account`,
        message: fullExit
          ? restoredBufferLabel
            ? `XOXNO Pool returned all supplied principal + accrued yield directly to your Smart Account and restored your previous ${restoredBufferLabel} USDC reserve target.`
            : restoreWarning
              ? `All Circle USDC returned to your Smart Account, but restoring the prior reserve target failed (${restoreWarning}). You can update it in Reserve target.`
              : "XOXNO Pool returned all supplied principal + accrued yield directly to your Smart Account and closed the Position NFT with zero dust."
          : "XOXNO Pool transferred official Circle Testnet USDC directly back to your Smart Account.",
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
  const parsedWithdraw = parseOptionalStroops(withdrawInput);
  const withdrawExceedsCollateral =
    parsedWithdraw !== null && parsedWithdraw > collateralRaw;
  const withdrawInvalidFormat =
    withdrawInput.trim() !== "" &&
    (parsedWithdraw === null || parsedWithdraw <= 0n);
  const canSubmitPartialWithdraw =
    canSign &&
    busyAction === null &&
    collateralRaw > 0n &&
    parsedWithdraw !== null &&
    parsedWithdraw > 0n &&
    !withdrawExceedsCollateral;
  const canSubmitSupply =
    canSign &&
    busyAction === null &&
    usdcOracleHealthy &&
    !supplyInvalidFormat &&
    !supplyExceedsBalance &&
    effectiveSupplyStroops > 0n;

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
                  <dt
                    className="text-subtle"
                    title="Minimum USDC kept liquid when supplying. Changing it never moves funds; withdrawals do not reset it."
                  >
                    Reserve target
                  </dt>
                  <dd className="mt-0.5 text-sm font-medium tabular-nums text-ink">{buffer.toFixed(2)}</dd>
                </div>
              </dl>
              <p className="mt-2.5 text-xs leading-relaxed text-subtle">
                <span className="font-medium text-muted">In account</span> is your actual liquid USDC;{" "}
                <span className="font-medium text-muted">Reserve target</span> is the minimum kept
                liquid when supplying (withdrawals don&apos;t reset it).
              </p>

              {hasPosition ? (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink">
                      XOXNO Position #{primaryPosition?.xoxnoAccountId}
                    </p>
                    <p className="text-xs text-subtle">
                      Extend on-chain storage TTL for this position
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={busyAction === "renew"}
                    disabled={!canSign || busyAction !== null}
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => void handleRenewPosition()}
                  >
                    Renew position
                  </Button>
                </div>
              ) : null}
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
              { value: "buffer", label: "Reserve target" },
            ]}
          />

          <div key={tab} className="mt-5 animate-fade">
            {tab === "supply" ? (
              <div className="space-y-4">
                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <label htmlFor="grow-supply-amount" className="field-label">
                      Choose amount to lend (USDC)
                    </label>
                    {syncing ? (
                      <Skeleton className="h-3.5 w-28" />
                    ) : (
                      <span className="text-xs tabular-nums text-subtle">
                        Available {summary ? `${liquid.toFixed(2)} USDC` : "—"}
                      </span>
                    )}
                  </div>
                  <input
                    id="grow-supply-amount"
                    type="text"
                    inputMode="decimal"
                    value={supplyInput}
                    onChange={(e) => setSupplyInput(e.target.value)}
                    placeholder="e.g. 2.00"
                    className="field mono-num"
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {SUPPLY_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setSupplyInput(preset)}
                        className={cx(
                          "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors",
                          supplyInput.trim() === preset
                            ? "bg-accent-soft text-accent"
                            : "bg-sunken text-muted hover:text-ink"
                        )}
                      >
                        {preset}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={excessRaw <= 0n}
                      onClick={() => setSupplyInput(formatStroopsShort(excessRaw))}
                      className={cx(
                        "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                        excessRaw > 0n &&
                          supplyInput.trim() !== "" &&
                          effectiveSupplyStroops === excessRaw &&
                          !supplyInvalidFormat
                          ? "bg-accent-soft text-accent"
                          : "bg-sunken text-muted hover:text-ink"
                      )}
                    >
                      {excessRaw > 0n ? `Excess (${excess.toFixed(2)})` : "Excess"}
                    </button>
                  </div>
                </div>

                {supplyExceedsBalance ? (
                  <p className="text-xs text-bad">
                    Amount exceeds your available {liquid.toFixed(2)} USDC balance.
                  </p>
                ) : supplyInvalidFormat ? (
                  <p className="text-xs text-bad">
                    Enter a valid positive USDC amount.
                  </p>
                ) : needsTwoStepBufferAdjust ? (
                  <p className="rounded-xl bg-accent-soft px-3 py-2 text-xs leading-relaxed text-ink">
                    <span className="font-semibold">2 on-chain steps:</span> sets your reserve target
                    from{" "}
                    <span className="font-medium tabular-nums">
                      {formatStroopsShort(bufferRaw)}
                    </span>{" "}
                    to{" "}
                    <span className="font-medium tabular-nums">
                      {formatStroopsShort(targetBufferForCustomSupply)} USDC
                    </span>{" "}
                    so exactly{" "}
                    <span className="font-medium tabular-nums">
                      {formatStroopsShort(effectiveSupplyStroops)} USDC
                    </span>{" "}
                    is supplied. You can automatically restore your prior{" "}
                    <span className="font-medium tabular-nums">
                      {formatStroopsShort(priorBufferRaw ?? bufferRaw)} USDC
                    </span>{" "}
                    target on full withdrawal.
                  </p>
                ) : effectiveSupplyStroops > 0n ? (
                  <p className="text-xs leading-relaxed text-subtle">
                    Keeps {buffer.toFixed(2)} USDC in your account and supplies full excess in 1
                    on-chain step.
                  </p>
                ) : (
                  <p className="text-xs leading-relaxed text-subtle">
                    {usdcBalanceRaw > 0n
                      ? "Enter an amount or pick a preset above (e.g. 2.00 USDC) to supply to XOXNO Lending."
                      : "Add Circle USDC to your Smart Account to start earning."}
                  </p>
                )}

                <Button
                  size="lg"
                  fullWidth
                  loading={busyAction === "supply"}
                  disabled={!canSubmitSupply}
                  onClick={() => void handleSupply()}
                >
                  {supplyProgress
                    ? supplyProgress
                    : effectiveSupplyStroops > 0n && !supplyExceedsBalance && !supplyInvalidFormat
                      ? needsTwoStepBufferAdjust
                        ? `Adjust buffer & supply ${formatStroopsShort(effectiveSupplyStroops)} USDC`
                        : `Supply ${formatStroopsShort(effectiveSupplyStroops)} USDC`
                      : "Enter amount to supply"}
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
                  <div className="flex items-baseline justify-between gap-2">
                    <label htmlFor="grow-withdraw" className="field-label">
                      Amount (USDC)
                    </label>
                    {syncing ? (
                      <Skeleton className="h-3.5 w-28" />
                    ) : (
                      <span className="text-xs tabular-nums text-subtle">
                        Earning {summary ? `${supplied.toFixed(2)} USDC` : "—"}
                      </span>
                    )}
                  </div>
                  <input
                    id="grow-withdraw"
                    type="text"
                    inputMode="decimal"
                    value={withdrawInput}
                    onChange={(e) => setWithdrawInput(e.target.value)}
                    placeholder="e.g. 0.50"
                    className="field mono-num"
                  />
                  {collateralRaw > 0n ? (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {[
                        { label: "25%", raw: collateralRaw / 4n },
                        { label: "50%", raw: collateralRaw / 2n },
                        { label: `Max (${formatStroopsShort(collateralRaw)})`, raw: collateralRaw },
                      ]
                        .filter((p) => p.raw > 0n)
                        .map((preset) => {
                          const valStr = formatStroopsShort(preset.raw);
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => setWithdrawInput(valStr)}
                              className={cx(
                                "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors",
                                withdrawInput.trim() === valStr
                                  ? "bg-accent-soft text-accent"
                                  : "bg-sunken text-muted hover:text-ink"
                              )}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                    </div>
                  ) : null}
                </div>
                {withdrawExceedsCollateral ? (
                  <p className="text-xs text-bad">
                    Amount exceeds your earning balance ({formatStroopsShort(collateralRaw)} USDC).
                    Enter a smaller amount or use Withdraw everything.
                  </p>
                ) : withdrawInvalidFormat ? (
                  <p className="text-xs text-bad">
                    Enter a valid positive USDC amount.
                  </p>
                ) : null}
                <Button
                  size="lg"
                  fullWidth
                  loading={busyAction === "withdraw_partial"}
                  disabled={!canSubmitPartialWithdraw}
                  onClick={() => void handleWithdraw(false)}
                >
                  {parsedWithdraw !== null &&
                  parsedWithdraw > 0n &&
                  !withdrawExceedsCollateral
                    ? `Withdraw ${formatStroopsShort(parsedWithdraw)} USDC`
                    : "Enter amount to withdraw"}
                </Button>
                {collateralRaw > 0n &&
                priorBufferRaw !== null &&
                priorBufferRaw !== bufferRaw ? (
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-sunken px-3 py-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={restoreBufferOnExit}
                      onChange={(e) => setRestoreBufferOnExit(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-line-strong"
                    />
                    <span className="leading-relaxed text-muted">
                      Restore previous reserve target (
                      <span className="font-medium tabular-nums text-ink">
                        {formatStroopsShort(priorBufferRaw)} USDC
                      </span>
                      ) after Withdraw everything
                    </span>
                  </label>
                ) : null}
                <Button
                  variant="ghost"
                  fullWidth
                  loading={busyAction === "withdraw_all"}
                  disabled={!canSign || busyAction !== null || collateralRaw <= 0n}
                  onClick={() => void handleWithdraw(true)}
                >
                  {collateralRaw > 0n &&
                  restoreBufferOnExit &&
                  priorBufferRaw !== null &&
                  priorBufferRaw !== bufferRaw
                    ? `Withdraw everything & restore ${formatStroopsShort(priorBufferRaw)} target`
                    : "Withdraw everything"}
                </Button>
                {collateralRaw <= 0n ? (
                  <p className="text-center text-xs text-subtle">You have nothing supplied yet.</p>
                ) : null}
              </div>
            ) : (
              <form onSubmit={handleSetBuffer} className="space-y-4">
                <div>
                  <label htmlFor="grow-buffer" className="field-label">
                    Reserve target to keep liquid (USDC)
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
                  Save reserve target
                </Button>
                <p className="text-center text-xs text-subtle">
                  Sets the minimum kept in your account when supplying. Changing it never moves
                  funds, and withdrawals keep this target unchanged.
                </p>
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
          Supplying only works while three live Testnet oracle feeds agree. Reflector CEX and FX share a
          provider; Chainlink is a Testnet proxy; OracleGuard has an admin address to configure feeds.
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
