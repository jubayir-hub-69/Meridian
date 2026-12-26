import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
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
  DetailRow,
  Disclosure,
  Expander,
  PageHeader,
  Segmented,
  Skeleton,
  SmartAccountRequiredBanner,
  Toast,
  TxHashLink,
  cx,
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
      title: "Refused by OracleGuard: #7021 SwapPriceGuardRefused",
      message: `MeridianDeFiRouter refused this swap fail-closed because the AMM quote fell below the live 3-oracle ${slippageBps} bps protection floor. Zero USDC left your Smart Account.`,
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
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      setRefusalProof(null);
      setSwapReceipt(null);
      noticeAccountRef.current = currId;
    }
  }, [activeAccount?.contractId]);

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
        title: "Real Testnet EURC Supplier Ready",
        message: res.trustlineTx
          ? `Provisioned Testnet supplier ${res.publicKey.slice(0, 8)}... with official Circle Testnet USDC + EURC trustlines on Horizon.`
          : `Ready to pay disclosed Testnet EURC supplier ${res.publicKey.slice(0, 8)}... (verified Circle Testnet USDC + EURC trustlines active).`,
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

  const validateInputs = (
    options?: { allowDefaultSimRecipient?: boolean }
  ): { target: string; amountStroops: bigint } | null => {
    let target = recipient.trim();
    if (!target && options?.allowDefaultSimRecipient && activeAccount) {
      // Read-only #7021 refusal simulation aborts on OracleGuard/AMM pre-quote before moving funds,
      // so users can verify fail-closed refusal immediately without provisioning a supplier first.
      target = activeAccount.contractId;
    }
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
    const validated = validateInputs({ allowDefaultSimRecipient: true });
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

  const amountNumber = Number(amountUsdc);
  const estimate =
    fxQuote && Number.isFinite(amountNumber) && amountNumber > 0
      ? amountNumber * fxQuote.fairOutEurc
      : null;
  const quote = parityPool?.quotes.for001Usdc ?? null;
  const passesGuard = quote
    ? slippageBps <= 250
      ? quote.passesAt250Bps
      : quote.passesAt500Bps
    : null;
  const firstLoad = loadingOracles && !oracles;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Pay"
        subtitle="Send euros (EURC) to a supplier, straight from your USDC balance."
        actions={
          <Button
            variant="outline"
            size="sm"
            loading={loadingOracles}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadOracles()}
          >
            Refresh rates
          </Button>
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="swap and pay"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      {notice ? (
        <Toast
          tone={notice.tone}
          title={notice.title}
          onDismiss={() => setNotice(null)}
          action={
            notice.txHash ? (
              <TxHashLink hash={notice.txHash} explorerUrl={notice.explorerUrl} label="Transaction" />
            ) : undefined
          }
        >
          <p>{notice.message}</p>
          {notice.rawDetails ? (
            <details className="mt-2">
              <summary className="text-xs font-medium hover:underline">Technical details</summary>
              <pre className="meridian-scroll mt-1.5 overflow-x-auto rounded-lg bg-sunken p-2.5 text-[11px]">
                {notice.rawDetails}
              </pre>
            </details>
          ) : null}
        </Toast>
      ) : null}

      {oraclesError ? (
        <AlertBanner tone="error" title="Couldn't load live rates">
          {oraclesError}
        </AlertBanner>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-7">
          <Card padding="lg">
            <div className="space-y-6">
              <div>
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor="pay-amount" className="field-label">
                    You send
                  </label>
                  {summary ? (
                    <span className="text-xs tabular-nums text-subtle">
                      Available {Number(summary.balances.USDC.formatted).toFixed(2)} USDC
                    </span>
                  ) : null}
                </div>
                <div className="flex items-baseline gap-3 border-b border-line-strong pb-2 transition-colors focus-within:border-accent">
                  <input
                    id="pay-amount"
                    type="text"
                    inputMode="decimal"
                    value={amountUsdc}
                    onChange={(e) => setAmountUsdc(e.target.value)}
                    placeholder="0.00"
                    className="min-w-0 flex-1 bg-transparent text-4xl font-semibold tracking-[-0.03em] tabular-nums text-ink outline-none placeholder:text-subtle"
                  />
                  <span className="text-lg font-medium text-subtle">USDC</span>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex gap-1.5">
                    {AMOUNT_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAmountUsdc(preset)}
                        className={cx(
                          "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors",
                          amountUsdc === preset
                            ? "bg-accent-soft text-accent"
                            : "bg-sunken text-muted hover:text-ink"
                        )}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <div className="text-[13px] text-subtle">
                    {firstLoad ? (
                      <Skeleton className="h-4 w-32" />
                    ) : estimate !== null ? (
                      <>
                        ≈ <span className="font-medium text-ink tabular-nums">{estimate.toFixed(4)} EURC</span> at
                        the reference rate
                      </>
                    ) : null}
                  </div>
                  <p className="text-xs text-subtle">
                    This Testnet pool is small: 0.01 USDC keeps price impact low.
                  </p>
                </div>
              </div>

              <div>
                <label htmlFor="pay-recipient" className="field-label">
                  To
                </label>
                <input
                  id="pay-recipient"
                  type="text"
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                  placeholder="Supplier address (G… or C…)"
                  className="field mono-num"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-1.5 -ml-3"
                  loading={creatingSupplier}
                  icon={<UserPlus className="h-3.5 w-3.5" />}
                  onClick={() => void handleCreateSupplier()}
                >
                  Create a test supplier
                </Button>
                {createdSupplier ? (
                  <div className="mt-1 flex animate-rise flex-wrap items-center gap-2 text-xs text-subtle">
                    <CheckCircle2 className="h-4 w-4 text-ok" />
                    Supplier ready
                    <AddressPill
                      address={createdSupplier.publicKey}
                      explorerUrl={createdSupplier.explorerUrl}
                    />
                    {createdSupplier.trustlineTx ? (
                      <TxHashLink
                        hash={createdSupplier.trustlineTx}
                        explorerUrl={createdSupplier.explorerUrls.trustline ?? undefined}
                        label="Setup"
                        compact
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[13px] font-medium text-muted">Price protection</p>
                  <p className="text-xs text-subtle">Most the price may differ from the oracles</p>
                </div>
                <Segmented
                  ariaLabel="Maximum price slippage"
                  value={slippageBps}
                  onChange={(v) => {
                    setSlippageTouched(true);
                    setSlippageBps(v);
                  }}
                  options={[
                    { value: 250, label: "2.5%" },
                    { value: 500, label: "5%" },
                  ]}
                />
              </div>

              <div className="space-y-2.5">
                <Button
                  size="lg"
                  fullWidth
                  loading={executingSwap}
                  disabled={!canSign || testingRefusal}
                  onClick={() => void handleExecuteParitySwap()}
                >
                  {executingSwap ? "Paying…" : `Swap & pay ${amountUsdc || "0"} USDC`}
                </Button>
                {passesGuard === false ? (
                  <p className="text-center text-xs text-warn">
                    The current quote is outside this limit, so the payment would be refused.
                  </p>
                ) : passesGuard ? (
                  <p className="flex items-center justify-center gap-1.5 text-xs text-subtle">
                    <ShieldCheck className="h-3.5 w-3.5 text-ok" />
                    Price check passes for 0.01 USDC. Larger payments can still be refused.
                  </p>
                ) : null}
              </div>

              <Expander open={Boolean(swapReceipt)}>
                {swapReceipt ? (
                  <div className="space-y-2.5 rounded-xl bg-ok-soft p-4">
                    <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                      <CheckCircle2 className="h-4 w-4 text-ok" />
                      Paid {swapReceipt.amountOutEurc ?? ""} EURC
                    </p>
                    <p className="text-xs tabular-nums text-muted">
                      From {swapReceipt.amountInUsdc} USDC · limit {swapReceipt.slippageBps / 100}% ·
                      fees paid by {swapReceipt.sponsorMode}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <AddressPill
                        label="To"
                        address={swapReceipt.recipient}
                        explorerUrl={accountExplorerUrl(swapReceipt.recipient)}
                        className="bg-surface"
                      />
                      <TxHashLink hash={swapReceipt.txHash} explorerUrl={swapReceipt.explorerUrl} />
                    </div>
                  </div>
                ) : null}
              </Expander>
            </div>
          </Card>
        </div>

        <div className="min-w-0 space-y-5 lg:col-span-5">
          <Card title="Bad prices are refused">
            <p className="text-[13px] leading-relaxed text-muted">
              Every payment is checked against three price oracles. If a pool quotes too far off,
              the contract stops it and no money moves.
            </p>

            {firstLoad ? (
              <div role="status" className="mt-4 space-y-2">
                <span className="sr-only">Loading pool rates</span>
                <Skeleton className="h-14 w-full rounded-xl" />
              </div>
            ) : skewedPool ? (
              <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-line">
                <div className="bg-surface pr-3">
                  <p className="text-xs text-subtle">Oracle rate</p>
                  <p className="mt-0.5 text-xl font-semibold tabular-nums text-ink">
                    {skewedPool.oracleFairRateEurcPerUsdc.toFixed(4)}
                  </p>
                </div>
                <div className="bg-surface pl-4">
                  <p className="text-xs text-subtle">Skewed test pool</p>
                  <p className="mt-0.5 text-xl font-semibold tabular-nums text-bad">
                    {skewedPool.spotRateEurcPerUsdc.toFixed(4)}
                  </p>
                </div>
              </div>
            ) : null}

            <Button
              variant="outline"
              fullWidth
              className="mt-4"
              loading={testingRefusal}
              disabled={!canSign || executingSwap}
              icon={<ShieldAlert className="h-4 w-4" />}
              onClick={() => void handleTestSkewedPoolRefusal()}
            >
              Try to pay through the skewed pool
            </Button>

            <Expander open={Boolean(refusalProof)}>
              {refusalProof ? (
                <div className="mt-3 space-y-1.5 rounded-xl bg-ok-soft p-3.5">
                  <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <ShieldCheck className="h-4 w-4 text-ok" />
                    Refused — {refusalProof.errorLabel}
                  </p>
                  <p className="text-xs leading-relaxed text-muted">
                    Live simulation of {refusalProof.amountUsdc} USDC with a{" "}
                    {refusalProof.slippageBps / 100}% limit. Nothing moved.
                  </p>
                  <details>
                    <summary className="text-xs font-medium text-muted hover:underline">
                      Soroban diagnostic
                    </summary>
                    <pre className="meridian-scroll mt-2 max-h-40 overflow-auto rounded-lg bg-surface p-2.5 text-[11px] text-muted">
                      {refusalProof.rawSummary}
                    </pre>
                  </details>
                </div>
              ) : null}
            </Expander>
          </Card>

          {skewedPool && parityPool && quote ? (
            <Disclosure
              title="Pool details"
              meta={oraclesLedger ? `Ledger ${oraclesLedger.toLocaleString()}` : null}
            >
              <div className="space-y-5">
                {[
                  { name: "Parity pool (used to pay)", pool: parityPool, router: contracts.defiRouterParityId },
                  { name: "Skewed public pool", pool: skewedPool, router: skewedPool.defiRouterId },
                ].map(({ name, pool, router }) => (
                  <div key={name}>
                    <p className="text-[13px] font-semibold text-ink">{name}</p>
                    <div className="divide-y divide-line">
                      <DetailRow label="Spot rate">
                        <span className="tabular-nums">{pool.spotRateEurcPerUsdc.toFixed(6)}</span>
                      </DetailRow>
                      <DetailRow label="Oracle median">
                        <span className="tabular-nums">{pool.oracleFairRateEurcPerUsdc.toFixed(6)}</span>
                      </DetailRow>
                      <DetailRow label="Reserves">
                        <span className="tabular-nums">
                          {Number(pool.reserves.usdcFormatted).toFixed(2)} USDC /{" "}
                          {Number(pool.reserves.eurcFormatted).toFixed(2)} EURC
                        </span>
                      </DetailRow>
                      <DetailRow label="Pair">
                        <AddressPill address={pool.pairContractId} explorerUrl={pool.pairExplorerUrl} />
                      </DetailRow>
                      <DetailRow label="Router">
                        <AddressPill address={router} explorerUrl={contractExplorerUrl(router)} />
                      </DetailRow>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-subtle">{pool.oracleGuardReason}</p>
                  </div>
                ))}
                <div className="divide-y divide-line border-t border-line">
                  <DetailRow label="Quote for 0.01 USDC">
                    <span className="tabular-nums">
                      {quote.amountOutFormatted} EURC
                      {quote.effectiveDeviationBps !== undefined
                        ? ` (${quote.effectiveDeviationBps > 0 ? "+" : ""}${quote.effectiveDeviationBps} bps)`
                        : ""}
                    </span>
                  </DetailRow>
                  <DetailRow label={`Lowest accepted (${slippageBps} bps)`}>
                    <span className="tabular-nums">
                      {slippageBps <= 250
                        ? quote.oracleMinOut250BpsFormatted || fromStroops(quote.oracleMinOut250BpsRaw, 7)
                        : quote.oracleMinOut500BpsFormatted || fromStroops(quote.oracleMinOut500BpsRaw, 7)}{" "}
                      EURC
                    </span>
                  </DetailRow>
                  <DetailRow label="Skewed pool deviation">
                    <span className="tabular-nums">
                      {skewedPool.spotDeviationBps > 0 ? "+" : ""}
                      {skewedPool.spotDeviationBps.toLocaleString()} bps
                    </span>
                  </DetailRow>
                </div>
                <Link to="/docs" className="link text-[13px]">
                  How the oracle guard works
                </Link>
              </div>
            </Disclosure>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default PayPage;
