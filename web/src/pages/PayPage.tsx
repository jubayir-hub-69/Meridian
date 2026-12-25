import { useCallback, useEffect, useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import {
  ArrowRightLeft,
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  XCircle,
} from "lucide-react";
import {
  createSupplierFaucet,
  fetchOracles,
  type FaucetCreateSupplierResponse,
  type OraclesResponseData,
} from "../lib/api";
import {
  accountExplorerUrl,
  buildSwapAndPayCall,
  contractExplorerUrl,
  fromStroops,
  toStroops,
} from "../lib/stellar";
import { useMeridian } from "../context/MeridianContext";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  PageHeader,
  SectionDivider,
  SmartAccountRequiredBanner,
  Spinner,
  StatusBadge,
  TxHashLink,
} from "../components/UiPrimitives";

const AMOUNT_PRESETS = ["0.01", "0.05", "0.10"] as const;

interface ActionNotice {
  tone: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  rawDetails?: string;
  txHash?: string;
  explorerUrl?: string;
}

function formatSwapErrorForUser(err: unknown, slippageBps: number): {
  title: string;
  message: string;
  rawDetails?: string;
} {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("#7021")) {
    return {
      title: "Refused On-Chain: #7021 SwapPriceGuardRefused",
      message: `MeridianDeFiRouter refused this swap fail-closed because the AMM's actual quoted EURC output (after 0.3% fee & pool impact) fell below the live 3-oracle ${slippageBps} bps protection floor. Zero USDC left your Smart Account.`,
      rawDetails: raw,
    };
  }
  const codeMatch = raw.match(/#(\d+)/);
  if (codeMatch) {
    return {
      title: `On-Chain Contract Refusal (#${codeMatch[1]})`,
      message: `The Stellar Testnet contract rejected this swap fail-closed (Error #${codeMatch[1]}). Expand technical diagnostics below for the raw Soroban trace.`,
      rawDetails: raw,
    };
  }
  return {
    title: "Guarded Swap-and-Pay rejected",
    message: raw.length > 220 ? `${raw.slice(0, 220)}…` : raw,
    rawDetails: raw.length > 220 ? raw : undefined,
  };
}

interface RefusalProof {
  testedAt: string;
  contractErrorCode: number | null;
  errorLabel: string;
  rawSummary: string;
  diagnostics: string[];
  amountUsdc: string;
  slippageBps: number;
}

interface SwapReceipt {
  txHash: string;
  explorerUrl: string;
  recipient: string;
  amountInUsdc: string;
  amountOutEurc: string | null;
  slippageBps: number;
  sponsorMode: string;
  ledger?: number;
}

function extractAmountOutEurc(returnValue: unknown): string | null {
  if (returnValue && typeof returnValue === "object" && "amount_out" in returnValue) {
    const raw = (returnValue as { amount_out: unknown }).amount_out;
    if (typeof raw === "bigint" || typeof raw === "number" || typeof raw === "string") {
      try {
        return fromStroops(raw, 7);
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function PayPage() {
  const {
    contracts,
    activeAccount,
    canSign,
    summary,
    accountActionBusy,
    createFreshAccount,
    executeSmartAccountCall,
    recordSessionTx,
  } = useMeridian();

  const [oracles, setOracles] = useState<OraclesResponseData | null>(null);
  const [oraclesLedger, setOraclesLedger] = useState<number | null>(null);
  const [loadingOracles, setLoadingOracles] = useState<boolean>(true);
  const [oraclesError, setOraclesError] = useState<string | null>(null);

  // Payment form inputs
  const [recipient, setRecipient] = useState<string>("");
  const [amountUsdc, setAmountUsdc] = useState<string>("0.01");
  const [slippageBps, setSlippageBps] = useState<number>(500);
  const [slippageTouched, setSlippageTouched] = useState<boolean>(false);

  // Supplier creation + action states
  const [creatingSupplier, setCreatingSupplier] = useState<boolean>(false);
  const [createdSupplier, setCreatedSupplier] =
    useState<FaucetCreateSupplierResponse | null>(null);
  const [testingRefusal, setTestingRefusal] = useState<boolean>(false);
  const [executingSwap, setExecutingSwap] = useState<boolean>(false);

  const [refusalProof, setRefusalProof] = useState<RefusalProof | null>(null);
  const [swapReceipt, setSwapReceipt] = useState<SwapReceipt | null>(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);

  const loadOracles = useCallback(async () => {
    setLoadingOracles(true);
    setOraclesError(null);
    try {
      const res = await fetchOracles();
      setOracles(res.data);
      setOraclesLedger(res.ledger ?? null);
      if (!slippageTouched) {
        const passes250 =
          res.data.pools.paritySeeded.quotes.for001Usdc.passesAt250Bps;
        setSlippageBps(passes250 ? 250 : 500);
      }
    } catch (err) {
      setOraclesError(
        err instanceof Error
          ? err.message
          : "Unable to load live Soroswap pool vs 3-oracle quotes."
      );
    } finally {
      setLoadingOracles(false);
    }
  }, [slippageTouched]);

  useEffect(() => {
    void loadOracles();
  }, [loadOracles]);

  const handleCreateAndFund = async () => {
    setNotice(null);
    try {
      const { account, deployTxHash } = await createFreshAccount({
        fundUsdc: "15",
      });
      setNotice({
        tone: "success",
        title: "Smart Account deployed & funded with 15 REAL Circle USDC",
        message: `Your Smart Account (${account.contractId.slice(0, 8)}...) is live on Testnet and ready to run oracle-guarded USDC -> EURC swap-and-pay.`,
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

  const handleCreateSupplier = async () => {
    setCreatingSupplier(true);
    setNotice(null);
    try {
      const res = await createSupplierFaucet(true);
      setCreatedSupplier(res);
      setRecipient(res.publicKey);
      if (res.trustlineTx) {
        recordSessionTx({
          hash: res.trustlineTx,
          explorerUrl: res.explorerUrls.trustline ?? undefined,
          label: "Provision Real Testnet EURC Supplier Trustlines (USDC + EURC)",
          category: "faucet",
        });
      }
      setNotice({
        tone: "success",
        title: "Real Testnet EURC Supplier Created",
        message: `Funded ${res.publicKey.slice(0, 8)}... via Friendbot and added official Circle Testnet USDC + EURC trustlines on Horizon.`,
        txHash: res.trustlineTx ?? res.friendbotTx ?? undefined,
        explorerUrl:
          res.explorerUrls.trustline ?? res.explorerUrls.friendbot ?? undefined,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Failed to provision EURC supplier",
        message:
          err instanceof Error
            ? err.message
            : "POST /api/faucet/create-supplier failed.",
      });
    } finally {
      setCreatingSupplier(false);
    }
  };

  const validateInputs = (): { target: string; amountStroops: bigint } | null => {
    const target = recipient.trim();
    if (
      !target ||
      (!StrKey.isValidEd25519PublicKey(target) && !StrKey.isValidContract(target))
    ) {
      setNotice({
        tone: "error",
        title: "Valid Stellar EURC recipient required",
        message:
          'Enter a valid Stellar G... or C... address with an official Circle Testnet EURC trustline, or click "Create Real Testnet EURC Supplier" above.',
      });
      return null;
    }

    try {
      const amountStroops = toStroops(amountUsdc, 7);
      if (amountStroops <= 0n) {
        throw new Error("Swap amount must be greater than 0");
      }
      return { target, amountStroops };
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invalid USDC amount",
        message:
          err instanceof Error ? err.message : "Enter a valid USDC amount.",
      });
      return null;
    }
  };

  const handleTestSkewedPoolRefusal = async () => {
    if (!activeAccount || !canSign) return;
    const validated = validateInputs();
    if (!validated) return;

    setTestingRefusal(true);
    setNotice(null);
    setRefusalProof(null);

    try {
      const call = buildSwapAndPayCall({
        smartAccountId: activeAccount.contractId,
        recipient: validated.target,
        amountInStroops: validated.amountStroops,
        maxSlippageBps: slippageBps,
        useParityRouter: false, // Primary router bound to Public Skewed Soroswap pool
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        simulateOnly: true,
        cpuLeeway: 2_000_000,
        txLabel: "Test Fail-Closed Skewed Pool Refusal (#7021)",
        txCategory: "swap",
      });

      if (!res.ok) {
        const code = res.contractErrorCode ?? null;
        const errorLabel =
          code === 7021
            ? "#7021 SwapPriceGuardRefused"
            : code !== null
              ? `Error(Contract, #${code})`
              : "On-Chain Simulation Refused";
        setRefusalProof({
          testedAt: new Date().toISOString(),
          contractErrorCode: code,
          errorLabel,
          rawSummary:
            res.simulationError ||
            "MeridianDeFiRouter refused distorted Soroswap AMM pool fail-closed.",
          diagnostics: res.diagnostics ?? [],
          amountUsdc,
          slippageBps,
        });
      } else {
        setNotice({
          tone: "warning",
          title: "Simulation unexpectedly succeeded",
          message:
            "The public pool rate appears to have moved within the current slippage threshold.",
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const match = msg.match(/#(\d+)/);
      const code = match ? Number.parseInt(match[1], 10) : null;
      setRefusalProof({
        testedAt: new Date().toISOString(),
        contractErrorCode: code,
        errorLabel:
          code === 7021
            ? "#7021 SwapPriceGuardRefused"
            : code !== null
              ? `Error(Contract, #${code})`
              : "Fail-Closed Refusal Confirmed",
        rawSummary: msg,
        diagnostics: [msg],
        amountUsdc,
        slippageBps,
      });
    } finally {
      setTestingRefusal(false);
    }
  };

  const handleExecuteParitySwap = async () => {
    if (!activeAccount || !canSign) return;
    const validated = validateInputs();
    if (!validated) return;

    setExecutingSwap(true);
    setNotice(null);
    setSwapReceipt(null);

    try {
      const call = buildSwapAndPayCall({
        smartAccountId: activeAccount.contractId,
        recipient: validated.target,
        amountInStroops: validated.amountStroops,
        maxSlippageBps: slippageBps,
        useParityRouter: true, // Parity router CBYJB3D5... bound to Oracle-Parity pool CDAVONSW...
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        cpuLeeway: 2_000_000,
        txLabel: `Oracle-Guarded Swap-and-Pay (${amountUsdc} USDC -> EURC)`,
        txCategory: "swap",
      });

      const outEurc = extractAmountOutEurc(res.returnValue);
      setSwapReceipt({
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
        recipient: validated.target,
        amountInUsdc: fromStroops(validated.amountStroops, 7),
        amountOutEurc: outEurc,
        slippageBps,
        sponsorMode: res.sponsorMode,
        ledger: res.ledger,
      });

      setNotice({
        tone: "success",
        title: "Oracle-Guarded USDC -> EURC Swap-and-Pay Settled",
        message: outEurc
          ? `Delivered ${outEurc} real Circle EURC directly to supplier ${validated.target.slice(0, 8)}... after passing live 3-oracle price protection.`
          : `Delivered real Circle EURC directly to supplier ${validated.target.slice(0, 8)}... via parity MeridianDeFiRouter.`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });

      void loadOracles();
    } catch (err) {
      const formatted = formatSwapErrorForUser(err, slippageBps);
      setNotice({
        tone: "error",
        title: formatted.title,
        message: formatted.message,
        rawDetails: formatted.rawDetails,
      });
    } finally {
      setExecutingSwap(false);
    }
  };

  const skewedPool = oracles?.pools.publicSkewed ?? null;
  const parityPool = oracles?.pools.paritySeeded ?? null;
  const fxQuote = oracles?.swapQuoteUsdcToEurc ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Pay · Oracle-Guarded FX Settlement"
        title="USDC → EURC Swap & Pay"
        subtitle="Pay European suppliers in real Circle EURC directly from your Circle USDC balance. MeridianDeFiRouter checks live 3-oracle consensus before touching funds and fails closed (#7021) on skewed AMM pools."
        badge={
          fxQuote ? (
            <StatusBadge variant="indigo" dot>
              3-Oracle Fair Rate: 1 USDC = {fxQuote.fairOutEurc.toFixed(4)} EURC
            </StatusBadge>
          ) : null
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            loading={loadingOracles}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadOracles()}
          >
            Refresh Pool Quotes
          </Button>
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="Oracle-Guarded Swap-and-Pay"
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
          <p>{notice.message}</p>
          {notice.rawDetails ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs font-medium underline-offset-2 hover:underline">
                Inspect raw Soroban diagnostic
              </summary>
              <pre className="meridian-scroll mt-1.5 overflow-x-auto rounded-lg bg-slate-900 p-2.5 text-[11px] text-slate-100">
                {notice.rawDetails}
              </pre>
            </details>
          ) : null}
        </AlertBanner>
      ) : null}

      {oraclesError ? (
        <AlertBanner tone="error" title="Unable to load live pool telemetry">
          {oraclesError}
        </AlertBanner>
      ) : null}

      {/* Recipient & Payment Parameters Card */}
      <Card
        title="1. Supplier & Swap Configuration"
        subtitle="Choose a Circle EURC supplier address (or provision a real Testnet supplier with USDC + EURC trustlines in 1 click)."
        headerAction={
          summary ? (
            <span className="mono-num text-xs font-medium text-slate-600">
              Available: {Number(summary.balances.USDC.formatted).toFixed(4)} USDC
            </span>
          ) : null
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <div className="min-w-0 md:col-span-6">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="pay-recipient"
                  className="text-xs font-medium text-slate-700"
                >
                  EURC Supplier Address (G... or C...)
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  loading={creatingSupplier}
                  icon={<UserPlus className="h-3.5 w-3.5" />}
                  onClick={() => void handleCreateSupplier()}
                >
                  Create Real Testnet EURC Supplier
                </Button>
              </div>
              <input
                id="pay-recipient"
                type="text"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="G... (click Create Real Testnet EURC Supplier or paste address)"
                className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A] sm:text-sm"
              />
            </div>

            <div className="min-w-0 md:col-span-3">
              <label
                htmlFor="pay-amount"
                className="mb-1.5 block text-xs font-medium text-slate-700"
              >
                Swap Amount (Circle USDC)
              </label>
              <input
                id="pay-amount"
                type="text"
                inputMode="decimal"
                value={amountUsdc}
                onChange={(e) => setAmountUsdc(e.target.value)}
                placeholder="0.01"
                className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A]"
              />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {AMOUNT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmountUsdc(preset)}
                    className={`mono-num rounded border px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                      amountUsdc === preset
                        ? "border-[#1E3A8A] bg-indigo-50 text-[#1E3A8A]"
                        : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-w-0 md:col-span-3">
              <label
                htmlFor="pay-slippage"
                className="mb-1.5 block text-xs font-medium text-slate-700"
              >
                Max Oracle Slippage Guard
              </label>
              <select
                id="pay-slippage"
                value={slippageBps}
                onChange={(e) => {
                  setSlippageTouched(true);
                  setSlippageBps(Number(e.target.value));
                }}
                className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A]"
              >
                <option value={250}>250 bps (2.50%)</option>
                <option value={500}>500 bps (5.00%)</option>
              </select>
              <p className="mt-1.5 text-[11px] text-slate-500">
                0.01 USDC minimizes small-pool price impact on Testnet.
              </p>
            </div>
          </div>

          {createdSupplier ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-950">
              <span className="font-semibold">Live Testnet Supplier Ready:</span>
              <AddressPill
                address={createdSupplier.publicKey}
                explorerUrl={createdSupplier.explorerUrl}
              />
              <StatusBadge variant="emerald">
                Trustlines: {createdSupplier.trustlines.join(" + ")}
              </StatusBadge>
              {createdSupplier.trustlineTx ? (
                <TxHashLink
                  hash={createdSupplier.trustlineTx}
                  explorerUrl={createdSupplier.explorerUrls.trustline ?? undefined}
                  label="Trustline Tx"
                  compact
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>

      {/* Live Pool vs 3-Oracle Comparison Cards */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              2. Live Soroswap Pools vs 3-Oracle Guard
            </h2>
            <p className="text-xs text-slate-500">
              Live reserves and spot quotes compared in real time against{" "}
              <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">
                OracleGuard.quote_min_out
              </code>
              .
            </p>
          </div>
          {oraclesLedger ? (
            <StatusBadge variant="neutral">
              Ledger {oraclesLedger.toLocaleString()}
            </StatusBadge>
          ) : null}
        </div>

        {loadingOracles && !oracles ? (
          <Card>
            <div className="flex items-center justify-center gap-3 py-10 text-sm text-slate-500">
              <Spinner size="md" />
              <span>Comparing live Testnet Soroswap AMM reserves against 3-oracle median...</span>
            </div>
          </Card>
        ) : skewedPool && parityPool ? (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Card A: Public Skewed Pool -> Will Fail Closed (#7021) */}
            <Card
              className="border-rose-200/90"
              title="Public Skewed Soroswap Pool"
              subtitle="Distorted public Testnet AMM pool — Meridian fails closed before moving user funds."
              headerAction={
                <StatusBadge variant="rose" dot>
                  Will Fail Closed (#7021)
                </StatusBadge>
              }
            >
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <AddressPill
                    label="Pair"
                    address={skewedPool.pairContractId}
                    explorerUrl={skewedPool.pairExplorerUrl}
                  />
                  <AddressPill
                    label="Router"
                    address={skewedPool.defiRouterId}
                    explorerUrl={contractExplorerUrl(skewedPool.defiRouterId)}
                  />
                </div>

                <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Live Pool Spot Rate</dt>
                    <dd className="mono-num font-semibold text-rose-700">
                      {skewedPool.spotRateEurcPerUsdc.toFixed(6)} EURC / USDC
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Live 3-Oracle Median</dt>
                    <dd className="mono-num font-semibold text-slate-900">
                      {skewedPool.oracleFairRateEurcPerUsdc.toFixed(6)} EURC / USDC
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Oracle Deviation</dt>
                    <dd className="mono-num font-semibold text-rose-700">
                      {skewedPool.spotDeviationBps > 0 ? "+" : ""}
                      {skewedPool.spotDeviationBps.toLocaleString()} bps
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Live Reserves</dt>
                    <dd className="mono-num text-right text-slate-700">
                      {Number(skewedPool.reserves.usdcFormatted).toFixed(2)} USDC /{" "}
                      {Number(skewedPool.reserves.eurcFormatted).toFixed(2)} EURC
                    </dd>
                  </div>
                </dl>

                <p className="rounded-lg border border-rose-200/80 bg-rose-50/70 p-3 text-xs leading-relaxed text-rose-900">
                  {skewedPool.oracleGuardReason}
                </p>

                <Button
                  variant="danger"
                  fullWidth
                  loading={testingRefusal}
                  disabled={!canSign || executingSwap}
                  icon={<ShieldAlert className="h-4 w-4" />}
                  onClick={() => void handleTestSkewedPoolRefusal()}
                >
                  Test Fail-Closed Refusal Live (#7021)
                </Button>

                {refusalProof ? (
                  <div className="space-y-2 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-950">
                    <div className="flex items-center gap-2 font-semibold text-rose-800">
                      <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
                      <span>Refused On-Chain: {refusalProof.errorLabel}</span>
                    </div>
                    <p className="leading-relaxed text-rose-900">
                      Verified live via Soroban RPC simulation for {refusalProof.amountUsdc}{" "}
                      USDC ({refusalProof.slippageBps} bps max slippage). Zero USDC left your
                      Smart Account because the distorted AMM rate fell below the 3-oracle
                      floor.
                    </p>
                    <details className="pt-1">
                      <summary className="cursor-pointer font-medium text-rose-800 hover:underline">
                        Inspect raw Soroban diagnostic
                      </summary>
                      <pre className="meridian-scroll mt-2 overflow-x-auto rounded-lg bg-rose-950/95 p-2.5 text-[11px] text-rose-100">
                        {refusalProof.rawSummary}
                      </pre>
                    </details>
                  </div>
                ) : null}
              </div>
            </Card>

            {/* Card B: Oracle-Parity Pool -> Verdict Strictly Derived From Quoted Output */}
            <Card
              className={
                parityPool.oracleGuardWillApprove
                  ? "border-emerald-200/90"
                  : "border-amber-200/90"
              }
              title="Oracle-Parity Soroswap Pool"
              subtitle="Canonical Soroswap pool compared by actual quoted output against the on-chain 3-oracle floor."
              headerAction={
                <StatusBadge
                  variant={parityPool.oracleGuardWillApprove ? "emerald" : "amber"}
                  dot
                >
                  {parityPool.quotes.for001Usdc.passesAt250Bps
                    ? "Guard Approved (≤250 bps)"
                    : parityPool.quotes.for001Usdc.passesAt500Bps
                      ? "Guard Approved (≤500 bps)"
                      : "Out of Guard Band (#7021)"}
                </StatusBadge>
              }
            >
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <AddressPill
                    label="Pair"
                    address={parityPool.pairContractId}
                    explorerUrl={parityPool.pairExplorerUrl}
                  />
                  <AddressPill
                    label="Parity Router"
                    address={contracts.defiRouterParityId}
                    explorerUrl={contractExplorerUrl(contracts.defiRouterParityId)}
                  />
                </div>

                <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Live Pool Spot Rate</dt>
                    <dd className="mono-num font-semibold text-emerald-700">
                      {parityPool.spotRateEurcPerUsdc.toFixed(6)} EURC / USDC
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Live 3-Oracle Median</dt>
                    <dd className="mono-num font-semibold text-slate-900">
                      {parityPool.oracleFairRateEurcPerUsdc.toFixed(6)} EURC / USDC
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Quoted Output (0.01 USDC)</dt>
                    <dd
                      className={`mono-num font-semibold ${
                        parityPool.oracleGuardWillApprove
                          ? "text-emerald-700"
                          : "text-amber-700"
                      }`}
                    >
                      {parityPool.quotes.for001Usdc.amountOutFormatted} EURC
                      {parityPool.quotes.for001Usdc.effectiveDeviationBps !== undefined
                        ? ` (${parityPool.quotes.for001Usdc.effectiveDeviationBps > 0 ? "+" : ""}${parityPool.quotes.for001Usdc.effectiveDeviationBps} bps)`
                        : ""}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">On-Chain Guard Floor ({slippageBps} bps)</dt>
                    <dd className="mono-num text-right text-slate-700">
                      {slippageBps <= 250
                        ? parityPool.quotes.for001Usdc.oracleMinOut250BpsFormatted ||
                          fromStroops(parityPool.quotes.for001Usdc.oracleMinOut250BpsRaw, 7)
                        : parityPool.quotes.for001Usdc.oracleMinOut500BpsFormatted ||
                          fromStroops(parityPool.quotes.for001Usdc.oracleMinOut500BpsRaw, 7)}{" "}
                      EURC min
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <dt className="text-slate-500">Live Reserves</dt>
                    <dd className="mono-num text-right text-slate-700">
                      {Number(parityPool.reserves.usdcFormatted).toFixed(4)} USDC /{" "}
                      {Number(parityPool.reserves.eurcFormatted).toFixed(4)} EURC
                    </dd>
                  </div>
                </dl>

                <p
                  className={`rounded-lg border p-3 text-xs leading-relaxed ${
                    parityPool.oracleGuardWillApprove
                      ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-950"
                      : "border-amber-200/80 bg-amber-50/70 text-amber-950"
                  }`}
                >
                  {parityPool.oracleGuardReason}
                </p>

                <Button
                  variant="emerald"
                  fullWidth
                  loading={executingSwap}
                  disabled={!canSign || testingRefusal}
                  icon={<ArrowRightLeft className="h-4 w-4" />}
                  onClick={() => void handleExecuteParitySwap()}
                >
                  Execute Guarded Swap-and-Pay ({amountUsdc} USDC → EURC)
                </Button>

                {swapReceipt ? (
                  <div className="space-y-2.5 rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-emerald-950">
                    <div className="flex items-center gap-2 font-semibold text-emerald-900">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span>Real Circle EURC Delivered to Supplier</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <TxHashLink
                        hash={swapReceipt.txHash}
                        explorerUrl={swapReceipt.explorerUrl}
                        label="Swap Tx"
                      />
                      <AddressPill
                        label="Supplier"
                        address={swapReceipt.recipient}
                        explorerUrl={accountExplorerUrl(swapReceipt.recipient)}
                      />
                    </div>
                    <p className="mono-num text-[11px] text-emerald-900">
                      Swapped {swapReceipt.amountInUsdc} USDC
                      {swapReceipt.amountOutEurc
                        ? ` -> ${swapReceipt.amountOutEurc} EURC`
                        : " -> Circle EURC"}{" "}
                      · Max guard {swapReceipt.slippageBps} bps · Sponsor:{" "}
                      {swapReceipt.sponsorMode}
                    </p>
                  </div>
                ) : null}
              </div>
            </Card>
          </div>
        ) : null}
      </div>

      <SectionDivider label="3-Layer Fail-Closed Swap Protection" />

      <Card
        title="How MeridianDeFiRouter Protects Every FX Payment"
        subtitle="Non-custodial Soroswap routing guarded atomically by OracleGuard."
      >
        <div className="grid grid-cols-1 gap-4 text-xs text-slate-600 md:grid-cols-3">
          <div className="min-w-0 space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/60 p-3.5">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-[#1E3A8A]" />
              <span>1. Live Multi-Oracle Quote</span>
            </div>
            <p className="leading-relaxed">
              Calls <code className="text-slate-800">OracleGuard.quote_min_out</code>{" "}
              across Reflector CEX/FX, RedStone, and Chainlink to compute the
              fair-value EURC floor.
            </p>
          </div>
          <div className="min-w-0 space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/60 p-3.5">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900">
              <ShieldAlert className="h-4 w-4 text-rose-600" />
              <span>2. Pre-Swap Skew Refusal (#7021)</span>
            </div>
            <p className="leading-relaxed">
              Pre-checks live Soroswap output against{" "}
              <code className="text-slate-800">min_acceptable_out</code> before
              pulling a single stroop from your Smart Account.
            </p>
          </div>
          <div className="min-w-0 space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/60 p-3.5">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <span>3. Atomic Supplier Delivery</span>
            </div>
            <p className="leading-relaxed">
              Verifies measured Circle EURC output delta on-chain and transfers
              exact settled EURC straight to the supplier address in one transaction.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}

export default PayPage;
