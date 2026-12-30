import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  type SoroswapPoolInfo,
} from "../lib/api";
import {
  DUMMY_SIM_SOURCE,
  accountExplorerUrl,
  buildSwapAndPayCall,
  contractExplorerUrl,
  fromStroops,
  simulateContractCall,
  toStroops,
} from "../lib/stellar";
import {
  evaluatePayQuoteState,
  isSameAccount,
  type PayQuotedParams,
} from "../lib/pageGuards";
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
  Spinner,
  Toast,
  TxHashLink,
  cx,
} from "../components/UiPrimitives";

const AMOUNT_PRESETS = ["0.01", "0.10", "0.50", "1.00"] as const;

interface ActionNotice {
  tone: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  rawDetails?: string;
  txHash?: string;
  explorerUrl?: string;
}

interface ComputedPayQuote {
  amountInRaw: bigint;
  amountInUsdc: number;
  amountOutRaw: bigint;
  amountOutEurc: number;
  amountOutFormatted: string;
  effectiveRate: number;
  priceImpactPct: number;
  effectiveDeviationBps: number;
  oracleFairOutEurc: number;
  oracleMinOutEurc: number;
  oracleMinOutFormatted: string;
  passesGuard: boolean;
  source: "live_server" | "instant_reserves";
}

function parsePositiveUsdcStroops(rawInput: string): bigint | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  try {
    const stroops = toStroops(trimmed, 7);
    return stroops > 0n ? stroops : null;
  } catch {
    return null;
  }
}

/** Shows ≥4dp for EURC quotes/floors (6dp when 0 < val < 0.01) so small floors never round to 0.00. */
function formatEurcPrecision(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0.0000";
  if (value < 0.01) return value.toFixed(6);
  return value.toFixed(4);
}

/** Shows 2dp for normal USDC capacity, or 4dp when 0 < cap < 0.10 so tiny capacity doesn't display as 0.00. */
function formatCapacityUsdc(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0.00";
  if (value < 0.1) return value.toFixed(4);
  return value.toFixed(2);
}

/**
 * Computes an instant constant-product Soroswap v1 (0.3% fee) EURC quote from
 * live parity pool reserves & 3-oracle median prices so typing has zero lag,
 * seamlessly upgrading to the exact live server quote once the debounced
 * `GET /api/oracles?amountUsdc=...&slippageBps=...` response arrives.
 */
function computeDynamicPayQuote(
  amountUsdc: string,
  slippageBps: number,
  parityPool: SoroswapPoolInfo | null,
  oracles: OraclesResponseData | null
): ComputedPayQuote | null {
  if (!parityPool || !oracles) return null;
  const amountInRaw = parsePositiveUsdcStroops(amountUsdc);
  if (amountInRaw === null) return null;

  const liveReq = parityPool.quotes.forRequestedAmount;
  if (
    liveReq &&
    BigInt(liveReq.amountInRaw) === amountInRaw &&
    liveReq.requestedSlippageBps === slippageBps
  ) {
    const oracleFairOutRaw = BigInt(liveReq.oracleFairOutRaw || "0");
    const oracleMinOutRaw = BigInt(liveReq.oracleMinOutRaw || "0");
    return {
      amountInRaw,
      amountInUsdc: liveReq.amountInUsdc,
      amountOutRaw: BigInt(liveReq.amountOutRaw),
      amountOutEurc: liveReq.amountOutEurc,
      amountOutFormatted: liveReq.amountOutFormatted,
      effectiveRate: liveReq.effectiveRateEurcPerUsdc,
      priceImpactPct: liveReq.priceImpactBps / 100,
      effectiveDeviationBps: liveReq.effectiveDeviationBps,
      oracleFairOutEurc: Number(oracleFairOutRaw) / 1e7,
      oracleMinOutEurc: Number(oracleMinOutRaw) / 1e7,
      oracleMinOutFormatted: liveReq.oracleMinOutFormatted,
      passesGuard: liveReq.passesAtRequestedSlippage,
      source: "live_server",
    };
  }

  const reserveIn = BigInt(parityPool.reserves.usdcRaw || "0");
  const reserveOut = BigInt(parityPool.reserves.eurcRaw || "0");
  if (reserveIn <= 0n || reserveOut <= 0n) return null;

  // Soroswap rounds the 0.3% fee up before computing the output.
  const amountInWithFee = (amountInRaw * 997n) / 1000n;
  const denom = reserveIn + amountInWithFee;
  if (denom <= 0n) return null;
  const amountOutRaw = (amountInWithFee * reserveOut) / denom;

  const amountInUsdc = Number(amountInRaw) / 1e7;
  const amountOutEurc = Number(amountOutRaw) / 1e7;
  const effectiveRate = amountInUsdc > 0 ? amountOutEurc / amountInUsdc : 0;
  // Exact integer constant-product price impact matching server/indexer.mjs (excluding 0.30% fee)
  const priceImpactBps =
    reserveIn > 0n
      ? Number((amountInWithFee * 10_000n) / (reserveIn + amountInWithFee))
      : 10_000;
  const priceImpactPct = priceImpactBps / 100;

  const usdcPriceRaw = BigInt(oracles.assets.USDC.medianPriceRaw || "0");
  const eurcPriceRaw = BigInt(oracles.assets.EURC.medianPriceRaw || "0");
  let oracleFairOutRaw: bigint;
  if (usdcPriceRaw > 0n && eurcPriceRaw > 0n) {
    oracleFairOutRaw = (amountInRaw * usdcPriceRaw) / eurcPriceRaw;
  } else {
    oracleFairOutRaw = BigInt(
      Math.max(0, Math.round(amountInUsdc * parityPool.oracleFairRateEurcPerUsdc * 1e7))
    );
  }
  const oracleMinOutRaw =
    (oracleFairOutRaw * BigInt(10_000 - slippageBps)) / 10_000n;
  const effectiveDeviationBps =
    oracleFairOutRaw > 0n
      ? Math.round(
          ((Number(amountOutRaw) - Number(oracleFairOutRaw)) /
            Number(oracleFairOutRaw)) *
            10_000
        )
      : 0;

  return {
    amountInRaw,
    amountInUsdc,
    amountOutRaw,
    amountOutEurc,
    amountOutFormatted: fromStroops(amountOutRaw, 7),
    effectiveRate,
    priceImpactPct,
    effectiveDeviationBps,
    oracleFairOutEurc: Number(oracleFairOutRaw) / 1e7,
    oracleMinOutEurc: Number(oracleMinOutRaw) / 1e7,
    oracleMinOutFormatted: fromStroops(oracleMinOutRaw, 7),
    passesGuard:
      oracles.assets.USDC.healthy &&
      oracles.assets.EURC.healthy &&
      oracleMinOutRaw > 0n &&
      amountOutRaw >= oracleMinOutRaw,
    source: "instant_reserves",
  };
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
  const [quotingLive, setQuotingLive] = useState<boolean>(false);
  const [oraclesError, setOraclesError] = useState<string | null>(null);
  const [quotedParams, setQuotedParams] = useState<PayQuotedParams | null>(null);

  // Payment form inputs (default 0.10 stays comfortably within live Testnet parity pool capacity)
  const [recipient, setRecipient] = useState<string>("");
  const [amountUsdc, setAmountUsdc] = useState<string>("0.10");
  const [slippageBps, setSlippageBps] = useState<number>(250);
  const userEditedAmountRef = useRef<boolean>(false);

  // Supplier creation + action states
  const [creatingSupplier, setCreatingSupplier] = useState<boolean>(false);
  const [createdSupplier, setCreatedSupplier] =
    useState<FaucetCreateSupplierResponse | null>(null);
  const [testingRefusal, setTestingRefusal] = useState<boolean>(false);
  const [executingSwap, setExecutingSwap] = useState<boolean>(false);

  const [refusalProof, setRefusalProof] = useState<RefusalProof | null>(null);
  const [swapReceipt, setSwapReceipt] = useState<SwapReceipt | null>(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const activeAccountIdRef = useRef<string | null>(activeAccount?.contractId ?? null);
  activeAccountIdRef.current = activeAccount?.contractId ?? null;
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);
  const quoteReqIdRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(false);

  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      setRefusalProof(null);
      setSwapReceipt(null);
      setExecutingSwap(false);
      setTestingRefusal(false);
      noticeAccountRef.current = currId;
    }
  }, [activeAccount?.contractId]);

  const loadOracles = useCallback(
    async (
      requestedAmount?: string,
      requestedSlippage?: number,
      { silent = false }: { silent?: boolean } = {}
    ) => {
      const reqId = ++quoteReqIdRef.current;
      if (silent) {
        setQuotingLive(true);
      } else {
        setLoadingOracles(true);
      }
      setOraclesError(null);

      try {
        const cleanAmount =
          requestedAmount && parsePositiveUsdcStroops(requestedAmount) !== null
            ? requestedAmount.trim()
            : "0.10";
        const cleanBps = requestedSlippage ?? 250;
        const res = await fetchOracles({
          amountUsdc: cleanAmount,
          slippageBps: cleanBps,
        });
        if (reqId !== quoteReqIdRef.current) return;
        setOracles(res.data);
        setOraclesLedger(res.ledger ?? null);
        setQuotedParams({ amountUsdc: cleanAmount, slippageBps: cleanBps });
      } catch (err) {
        if (reqId !== quoteReqIdRef.current) return;
        setQuotedParams(null);
        setOraclesError(
          err instanceof Error
            ? err.message
            : "Unable to load live Soroswap pool vs 3-oracle quotes."
        );
      } finally {
        if (reqId === quoteReqIdRef.current) {
          setLoadingOracles(false);
          setQuotingLive(false);
        }
      }
    },
    []
  );

  // Initial load immediately; debounced live quote refresh whenever typed amount or slippage changes
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      void loadOracles(amountUsdc, slippageBps, { silent: false });
      return;
    }
    const validStroops = parsePositiveUsdcStroops(amountUsdc);
    if (validStroops === null) return;

    const timer = window.setTimeout(() => {
      void loadOracles(amountUsdc, slippageBps, { silent: true });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [amountUsdc, slippageBps, loadOracles]);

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
    if (!target && options?.allowDefaultSimRecipient) {
      // Read-only #7021 refusal simulation aborts on OracleGuard/AMM pre-quote before moving funds,
      // so users can verify fail-closed refusal immediately without provisioning a supplier first.
      target = activeAccount?.contractId ?? DUMMY_SIM_SOURCE;
    }
    if (
      !target ||
      (!StrKey.isValidEd25519PublicKey(target) && !StrKey.isValidContract(target))
    ) {
      setNotice({
        tone: "error",
        title: "Valid Stellar EURC recipient required",
        message:
          'Enter a valid Stellar G... or C... address with an official Circle Testnet EURC trustline, or click "Create a test supplier" above.',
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
    const validated = validateInputs({ allowDefaultSimRecipient: true });
    if (!validated) return;

    const simPayer = activeAccount?.contractId ?? DUMMY_SIM_SOURCE;
    setTestingRefusal(true);
    setNotice(null);
    setRefusalProof(null);

    try {
      const call = buildSwapAndPayCall({
        smartAccountId: simPayer,
        recipient: validated.target,
        amountInStroops: validated.amountStroops,
        maxSlippageBps: slippageBps,
        useParityRouter: false, // Primary router bound to Public Skewed Soroswap pool
        contracts,
      });

      const res = canSign
        ? await executeSmartAccountCall({
            contractId: call.contractId,
            method: call.method,
            args: call.args,
            simulateOnly: true,
            cpuLeeway: 2_000_000,
            txLabel: "Test Fail-Closed Skewed Pool Refusal (#7021)",
            txCategory: "swap",
          })
        : await simulateContractCall({
            contractId: call.contractId,
            method: call.method,
            args: call.args,
            contracts,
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
            "MeridianDeFiRouter refused distorted Soroswap AMM pool fail-closed (#7021 SwapPriceGuardRefused).",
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
    if (!hasLiveQuoteForCurrentInputs || !activeQuote?.passesGuard) {
      setNotice({
        tone: "warning",
        title: "Live 3-oracle quote required",
        message:
          "Live 3-oracle quote unavailable for current inputs — refresh rates to verify before paying.",
      });
      return;
    }
    const validated = validateInputs();
    if (!validated) return;

    const targetAccountId = activeAccount.contractId;
    setExecutingSwap(true);
    setNotice(null);
    setSwapReceipt(null);

    try {
      const call = buildSwapAndPayCall({
        smartAccountId: targetAccountId,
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

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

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
          ? `Delivered ${outEurc} official Circle Testnet EURC directly to supplier ${validated.target.slice(0, 8)}... after passing live 3-oracle price protection.`
          : `Delivered official Circle Testnet EURC directly to supplier ${validated.target.slice(0, 8)}... via parity MeridianDeFiRouter.`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });

      void loadOracles(amountUsdc, slippageBps, { silent: true });
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        const formatted = formatSwapErrorForUser(err, slippageBps);
        setNotice({
          tone: "error",
          title: formatted.title,
          message: formatted.message,
          rawDetails: formatted.rawDetails,
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setExecutingSwap(false);
      }
    }
  };

  const skewedPool = oracles?.pools.publicSkewed ?? null;
  const parityPool = oracles?.pools.paritySeeded ?? null;

  // Auto-clamp untouched initial default if live Testnet parity pool capacity drops below it
  useEffect(() => {
    if (userEditedAmountRef.current || !parityPool) return;
    const cap =
      slippageBps >= 500 ? parityPool.maxUsdcAt500Bps : parityPool.maxUsdcAt250Bps;
    if (!Number.isFinite(cap) || cap <= 0) return;
    const curr = Number(amountUsdc);
    if (Number.isFinite(curr) && curr > cap) {
      const safe = Math.max(0.01, Math.floor(cap * 80) / 100);
      setAmountUsdc(safe.toFixed(2));
    }
  }, [parityPool, slippageBps, amountUsdc]);

  const activeQuote = useMemo(
    () => computeDynamicPayQuote(amountUsdc, slippageBps, parityPool, oracles),
    [amountUsdc, slippageBps, parityPool, oracles]
  );

  const firstLoad = loadingOracles && !oracles;
  const typedAmountClean = amountUsdc.trim() || "0";
  const trimmedRecipient = recipient.trim();
  const recipientValid = Boolean(
    trimmedRecipient &&
      (StrKey.isValidEd25519PublicKey(trimmedRecipient) ||
        StrKey.isValidContract(trimmedRecipient))
  );
  const parsedAmountStroops = parsePositiveUsdcStroops(amountUsdc);
  const amountValid = parsedAmountStroops !== null;
  const usdcBalanceRaw = summary ? BigInt(summary.balances.USDC.raw) : null;
  const amountExceedsBalance = Boolean(
    parsedAmountStroops !== null &&
      usdcBalanceRaw !== null &&
      parsedAmountStroops > usdcBalanceRaw
  );
  const {
    hasLiveQuoteForCurrentInputs,
    guardRefusingQuote,
    canClaimPassesLive,
    canSubmitSwap,
    quoteStatusKind,
  } = evaluatePayQuoteState({
    oracles,
    activeQuote,
    oraclesError,
    loadingOracles,
    quotingLive,
    quotedParams,
    amountUsdc,
    slippageBps,
    canSign,
    testingRefusal,
    executingSwap,
    recipientValid,
    amountValid,
    amountExceedsBalance,
  });
  const hasPoolCapacity =
    parityPool !== null &&
    Number.isFinite(parityPool.maxUsdcAt250Bps) &&
    Number.isFinite(parityPool.maxUsdcAt500Bps);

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
            onClick={() => void loadOracles(amountUsdc, slippageBps, { silent: false })}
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
                    onChange={(e) => {
                      userEditedAmountRef.current = true;
                      setAmountUsdc(e.target.value);
                    }}
                    placeholder="0.00"
                    className="min-w-0 flex-1 bg-transparent text-4xl font-semibold tracking-[-0.03em] tabular-nums text-ink outline-none placeholder:text-subtle"
                  />
                  <span className="text-lg font-medium text-subtle">USDC</span>
                </div>
                <div className="mt-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {AMOUNT_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            userEditedAmountRef.current = true;
                            setAmountUsdc(preset);
                          }}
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
                    <div className="flex items-center gap-1.5 text-[13px] text-subtle">
                      {firstLoad ? (
                        <Skeleton className="h-4 w-44" />
                      ) : activeQuote ? (
                        <>
                          {quotingLive ? <Spinner size="xs" /> : null}
                          <span>
                            ≈{" "}
                            <span className="font-semibold text-ink tabular-nums">
                              {formatEurcPrecision(activeQuote.amountOutEurc)} EURC
                            </span>{" "}
                            <span
                              className={cx(
                                "tabular-nums text-xs",
                                activeQuote.passesGuard
                                  ? "text-subtle"
                                  : "font-medium text-bad"
                              )}
                            >
                              · {activeQuote.priceImpactPct.toFixed(2)}% impact
                              {!hasLiveQuoteForCurrentInputs ? " (cached estimate)" : ""}
                            </span>
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-subtle">
                          Enter a positive USDC amount to quote
                        </span>
                      )}
                    </div>
                  </div>
                  {hasPoolCapacity ? (
                    <div className="space-y-1">
                      <p className="text-xs tabular-nums text-subtle">
                        Pool capacity: passes up to{" "}
                        <span className="font-medium text-muted">
                          {formatCapacityUsdc(parityPool.maxUsdcAt250Bps)} USDC
                        </span>{" "}
                        at 2.5% ·{" "}
                        <span className="font-medium text-muted">
                          {formatCapacityUsdc(parityPool.maxUsdcAt500Bps)} USDC
                        </span>{" "}
                        at 5%
                      </p>
                      {parityPool.maxUsdcAt250Bps < 0.01 ? (
                        <p className="text-xs leading-relaxed text-warn">
                          {parityPool.maxUsdcAt500Bps >= 0.01
                            ? `2.5% capacity was temporarily drained by recent Testnet swaps — switch protection to 5% (up to ${formatCapacityUsdc(parityPool.maxUsdcAt500Bps)} USDC), or wait ~1–2 min for parity rebalance & click Refresh rates.`
                            : "Testnet parity pool was temporarily drained by recent swaps — wait ~1–2 min for the rebalance keeper (or run npm run pool:topup) and click Refresh rates."}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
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
                {trimmedRecipient && !recipientValid ? (
                  <p className="mt-1 text-xs text-bad">
                    Enter a valid Stellar G… or C… recipient address.
                  </p>
                ) : null}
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
                  <p className="text-xs text-subtle">Max price difference allowed from live oracles</p>
                </div>
                <Segmented
                  ariaLabel="Maximum price slippage"
                  value={slippageBps}
                  onChange={(v) => setSlippageBps(v)}
                  options={[
                    { value: 250, label: "2.5%" },
                    { value: 500, label: "5%" },
                  ]}
                />
              </div>

              <div className="space-y-2.5">
                {amountExceedsBalance && summary ? (
                  <p className="text-xs text-bad">
                    Amount exceeds your available {Number(summary.balances.USDC.formatted).toFixed(2)}{" "}
                    USDC balance.
                  </p>
                ) : null}
                <Button
                  size="lg"
                  fullWidth
                  loading={executingSwap}
                  disabled={!canSubmitSwap}
                  onClick={() => void handleExecuteParitySwap()}
                >
                  {executingSwap
                    ? "Paying…"
                    : hasLiveQuoteForCurrentInputs && guardRefusingQuote
                      ? "Blocked by oracle guard (#7021)"
                      : quoteStatusKind === "unavailable"
                        ? "Live quote unavailable — refresh rates"
                        : quoteStatusKind === "refreshing"
                          ? "Refreshing live 3-oracle quote…"
                          : !trimmedRecipient
                            ? "Enter supplier to swap & pay"
                            : `Swap & pay ${typedAmountClean} USDC`}
                </Button>
                {canSign && !trimmedRecipient ? (
                  <p className="text-center text-xs text-subtle">
                    Enter a supplier address above or click Create a test supplier first.
                  </p>
                ) : null}
                {quoteStatusKind === "passes_live" && canClaimPassesLive && activeQuote ? (
                  <p className="flex items-center justify-center gap-1.5 text-center text-xs text-subtle">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-ok" />
                    <span className="tabular-nums">
                      Passes live 3-oracle {slippageBps / 100}% check for {typedAmountClean} USDC
                      {" · "}min {formatEurcPrecision(activeQuote.oracleMinOutEurc)} EURC
                    </span>
                  </p>
                ) : quoteStatusKind === "refused_live" && activeQuote ? (
                  <p className="flex items-start justify-center gap-1.5 rounded-xl bg-warn-soft px-3 py-2 text-xs leading-relaxed text-warn">
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="tabular-nums">
                      Refused at {slippageBps / 100}% (#7021): {typedAmountClean} USDC quotes{" "}
                      {formatEurcPrecision(activeQuote.amountOutEurc)} EURC (
                      {activeQuote.priceImpactPct.toFixed(2)}% price impact), below the oracle
                      floor of {formatEurcPrecision(activeQuote.oracleMinOutEurc)} EURC.
                      {parityPool &&
                      (slippageBps >= 500
                        ? parityPool.maxUsdcAt500Bps
                        : parityPool.maxUsdcAt250Bps) < 0.01
                        ? " Pool temporarily depleted by recent Testnet swaps — wait ~1–2 min for rebalance or click Refresh rates."
                        : ""}
                    </span>
                  </p>
                ) : quoteStatusKind === "refreshing" ? (
                  <p className="flex items-center justify-center gap-1.5 text-center text-xs text-subtle">
                    <Spinner size="xs" />
                    <span>Refreshing live 3-oracle quote…</span>
                  </p>
                ) : quoteStatusKind === "unavailable" ? (
                  <p className="flex items-start justify-center gap-1.5 rounded-xl bg-warn-soft px-3 py-2 text-xs leading-relaxed text-warn">
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      Live 3-oracle quote unavailable — refresh rates to verify before paying
                    </span>
                  </p>
                ) : !firstLoad ? (
                  <p className="text-center text-xs text-subtle">
                    Enter a valid USDC amount above 0 to check live oracle price protection.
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
          <Card title="Oracle price guard demo (#7021)">
            <p className="text-[13px] leading-relaxed text-muted">
              Every swap is checked against three live Testnet oracle feeds. The public Testnet pool{" "}
              {skewedPool ? `(~${skewedPool.spotRateEurcPerUsdc.toFixed(4)})` : "(skewed)"} is a
              deliberate fail-closed <span className="mono-num font-medium text-ink">#7021</span>{" "}
              guard demo — the contract blocks the bad rate and zero USDC moves.
            </p>

            {firstLoad ? (
              <div role="status" className="mt-4 space-y-2">
                <span className="sr-only">Loading pool rates</span>
                <Skeleton className="h-14 w-full rounded-xl" />
              </div>
            ) : skewedPool ? (
              <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-line">
                <div className="bg-surface pr-3">
                  <p className="text-xs text-subtle">Live oracle rate</p>
                  <p className="mt-0.5 text-xl font-semibold tabular-nums text-ink">
                    {skewedPool.oracleFairRateEurcPerUsdc.toFixed(4)}
                  </p>
                </div>
                <div className="bg-surface pl-4">
                  <p className="text-xs text-subtle">Skewed pool (#7021 demo)</p>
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
              disabled={executingSwap}
              icon={<ShieldAlert className="h-4 w-4" />}
              onClick={() => void handleTestSkewedPoolRefusal()}
            >
              Simulate skewed-pool refusal (#7021)
            </Button>

            <Expander open={Boolean(refusalProof)}>
              {refusalProof ? (
                <div className="mt-3 space-y-1.5 rounded-xl bg-ok-soft p-3.5">
                  <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <ShieldCheck className="h-4 w-4 text-ok" />
                    Guard refused — {refusalProof.errorLabel}
                  </p>
                  <p className="text-xs leading-relaxed text-muted">
                    {refusalProof.contractErrorCode === 7021
                      ? `OracleGuard blocked the skewed public pool for ${refusalProof.amountUsdc} USDC (${refusalProof.slippageBps / 100}% max difference) in live Testnet RPC simulation. Zero USDC moved.`
                      : `Live Testnet RPC simulation refused ${refusalProof.amountUsdc} USDC (${refusalProof.slippageBps / 100}% max difference) fail-closed. Zero USDC moved.`}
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

          {skewedPool && parityPool ? (
            <Disclosure
              title="Pool details"
              meta={oraclesLedger ? `Ledger ${oraclesLedger.toLocaleString()}` : null}
            >
              <div className="space-y-5">
                {[
                  { name: "Parity pool (used to pay)", pool: parityPool, router: contracts.defiRouterParityId },
                  { name: "Skewed public pool (deliberate #7021 guard demo)", pool: skewedPool, router: skewedPool.defiRouterId },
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
                    <p className="mt-1.5 text-xs leading-relaxed text-subtle">
                      {pool.role === "parity_seeded" && activeQuote
                        ? !hasLiveQuoteForCurrentInputs
                          ? `Cached estimate for ${typedAmountClean} USDC (${activeQuote.amountOutFormatted} EURC, ${activeQuote.effectiveDeviationBps} bps vs cached oracle fair ${formatEurcPrecision(activeQuote.oracleFairOutEurc)}) — refresh rates to verify against live 3-oracle quotes before paying.`
                          : activeQuote.passesGuard
                            ? `Quoted ${typedAmountClean} USDC output (${activeQuote.amountOutFormatted} EURC, ${activeQuote.effectiveDeviationBps} bps vs oracle fair ${formatEurcPrecision(activeQuote.oracleFairOutEurc)}, price impact ${Math.round(activeQuote.priceImpactPct * 100)} bps) meets the ${slippageBps} bps OracleGuard floor (${activeQuote.oracleMinOutFormatted} EURC).`
                            : `Quoted ${typedAmountClean} USDC output (${activeQuote.amountOutFormatted} EURC, ${activeQuote.effectiveDeviationBps} bps including AMM fee & ${Math.round(activeQuote.priceImpactPct * 100)} bps price impact) is below the ${slippageBps} bps OracleGuard floor (${activeQuote.oracleMinOutFormatted} EURC) — MeridianDeFiRouter will fail closed (#7021).`
                        : pool.oracleGuardReason}
                    </p>
                  </div>
                ))}
                <div className="divide-y divide-line border-t border-line">
                  {activeQuote ? (
                    <>
                      <DetailRow label={`Parity quote (${typedAmountClean} USDC)`}>
                        <span className="tabular-nums">
                          {formatEurcPrecision(activeQuote.amountOutEurc)} EURC (
                          {activeQuote.effectiveDeviationBps > 0 ? "+" : ""}
                          {activeQuote.effectiveDeviationBps} bps ·{" "}
                          {activeQuote.priceImpactPct.toFixed(2)}% impact)
                        </span>
                      </DetailRow>
                      <DetailRow label={`Lowest accepted (${slippageBps} bps)`}>
                        <span className="tabular-nums">
                          {formatEurcPrecision(activeQuote.oracleMinOutEurc)} EURC
                        </span>
                      </DetailRow>
                    </>
                  ) : null}
                  {hasPoolCapacity ? (
                    <DetailRow label="Parity pool capacity">
                      <span className="tabular-nums">
                        {formatCapacityUsdc(parityPool.maxUsdcAt250Bps)} USDC (2.5%) ·{" "}
                        {formatCapacityUsdc(parityPool.maxUsdcAt500Bps)} USDC (5%)
                      </span>
                    </DetailRow>
                  ) : null}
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
