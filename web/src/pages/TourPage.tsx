/**
 * Meridian Phase 4 — Interactive 7-Step Live Testnet Golden Path Tour (`/tour`)
 *
 * LIVE ON-CHAIN RUNNER:
 * Executes ALL 7 REAL on-chain Protocol 30 proofs sequentially on Stellar Testnet,
 * reusing an active funded Smart Account by default (with an explicit opt-in toggle
 * to deploy a brand-new account), checkpointing Step 2 idempotently, signing x402
 * AuthEntries strictly in-browser, and printing real clickable Stellar Expert Tx Hashes
 * plus decoded fail-closed refusal proofs (#7021, #4019, #4009).
 */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  FastForward,
  Play,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useMeridian } from "../context/MeridianContext";
import {
  ApiError,
  createSupplierFaucet,
  fetchAccountSummary,
  fetchInvoices,
  fetchOracles,
  fetchX402Info,
  fundAccountFaucet,
  payInvoiceFaucet,
} from "../lib/api";
import {
  MAX_I128,
  accountExplorerUrl,
  buildAddContextRuleTx,
  buildInvoiceCreateCall,
  buildInvoiceReconcileCall,
  buildRevokeAgentPolicyCall,
  buildSetBufferCall,
  buildSupplyExcessCall,
  buildSwapAndPayCall,
  buildUsdcTransferCall,
  buildWithdrawYieldCall,
  createRpcServer,
  deploySmartAccountGasless,
  deriveMuxedContractAddress,
  executeBrowserSignedX402Pay,
  generateAgentSessionKeypair,
  generateMlDsa65Keypair,
  invokeFromSmartAccount,
  type MlDsaKeypairHex,
} from "../lib/stellar";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  Expander,
  PageHeader,
  Spinner,
  StatusBadge,
  TxHashLink,
  cx,
  truncateMiddle,
} from "../components/UiPrimitives";

type StepStatus = "pending" | "running" | "passed" | "failed";

interface StepTxProof {
  label: string;
  hash: string;
  explorerUrl?: string;
}

interface StepState {
  status: StepStatus;
  substatus: string;
  summary: string;
  txs: StepTxProof[];
  badges: Array<{ label: string; variant: "emerald" | "indigo" | "rose" | "amber" | "neutral" }>;
  addresses?: Array<{ label: string; address: string; explorerUrl?: string }>;
  error?: string;
}

interface TourDefinition {
  id: number;
  title: string;
  plainSummary: string;
  proDetail: string;
}

const TOUR_STEPS: TourDefinition[] = [
  {
    id: 1,
    title: "Gasless 0-XLM Account & Circle USDC",
    plainSummary: "Reuse or deploy a 0-XLM Smart Account and verify live Circle Testnet USDC balance.",
    proDetail: "OZ v0.8.0 Smart Account + /api/faucet/fund-account.",
  },
  {
    id: 2,
    title: "CAP-84 W... Invoice, Payment & Reconcile",
    plainSummary: "Create an invoice, receive a direct W... payment, detect to_muxed_id, and reconcile.",
    proDetail: "InvoiceRouter + RPC getEvents.",
  },
  {
    id: 3,
    title: "3-Oracle Guard & XOXNO Yield",
    plainSummary: "Verify 3-oracle consensus, set a 10 USDC reserve target, supply excess to XOXNO, and exit cleanly.",
    proDetail: "OracleGuard + MeridianDeFiRouter -> XOXNO Hub 1.",
  },
  {
    id: 4,
    title: "Skewed Pool Refusal (#7021) & EURC Swap",
    plainSummary: "Prove skewed pool refuses (#7021), then deliver EURC to a supplier via the parity router.",
    proDetail: "MeridianDeFiRouter (Skewed vs Parity) -> Soroswap.",
  },
  {
    id: 5,
    title: "Agent Policy ($0.01 Pass · $0.02 #4019)",
    plainSummary: "Install a $0.015/tx agent cap, settle $0.01 in-browser, and block $0.02 (#4019).",
    proDetail: "MeridianAgentPolicy + zero-secret browser x402.",
  },
  {
    id: 6,
    title: "Owner Kill-Switch Revoke (#4009)",
    plainSummary: "Revoke the agent policy via Rule #0 and verify $0.01 is immediately blocked (#4009).",
    proDetail: "MeridianAgentPolicy.revoke() -> #4009.",
  },
  {
    id: 7,
    title: "ML-DSA-65 Post-Quantum Transfer",
    plainSummary: "Register a browser ML-DSA-65 keypair and move 0.50 USDC signed only by ML-DSA-65.",
    proDetail: "MeridianMlDsaVerifier (3,309-byte ML-DSA-65 signature / 5,261-byte sigData incl. 1,952-byte public key).",
  },
];

function emptySteps(): Record<number, StepState> {
  const out: Record<number, StepState> = {};
  for (const def of TOUR_STEPS) {
    out[def.id] = {
      status: "pending",
      substatus: "",
      summary: "",
      txs: [],
      badges: [],
    };
  }
  return out;
}

interface Step2Checkpoint {
  accountId: string;
  runNonce: string;
  idempotencyKey: string;
  invoiceId?: string;
  createTxHash?: string;
  createExplorerUrl?: string;
  muxedW?: string;
  payTxHash?: string;
  payExplorerUrl?: string;
  payClient?: string;
}

interface TourAccounting {
  startUsdc: number | null;
  invoiceUsdc: number;
  priorYieldExitUsdc: number;
  swapUsdc: number;
  x402Usdc: number;
  mldsaUsdc: number;
  endUsdc: number | null;
}

function emptyAccounting(): TourAccounting {
  return {
    startUsdc: null,
    invoiceUsdc: 0,
    priorYieldExitUsdc: 0,
    swapUsdc: 0,
    x402Usdc: 0,
    mldsaUsdc: 0,
    endUsdc: null,
  };
}

interface TourRunContext {
  smartAccountId?: string;
  ownerSecret?: string;
  ownerPublicKey?: string;
  supplierPublicKey?: string;
  agentRuleId?: number;
  agentSecret?: string;
  agentPublicKey?: string;
  x402PayTo?: string;
  mldsaKeypair?: MlDsaKeypairHex;
  mldsaRuleId?: number;
  step2?: Step2Checkpoint;
}

function isDeterministicContractError(msg: string): boolean {
  return /Error\(Contract,|#40\d\d|#70\d\d|SwapPriceGuardRefused|PolicyRevoked|PerTxCapExceeded/i.test(
    msg
  );
}

function isTransientNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return (
      err.status === 408 ||
      err.status === 429 ||
      err.status === 500 ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (isDeterministicContractError(msg)) return false;
  return /failed to fetch|load failed|networkerror|fetch failed|network request failed|timed out|timeout|econnreset|socket|temporarily unavailable|settle_channel_service_failed|channel_service|service_unavailable|rate_limit|transient x402 facilitator|502|503|504/i.test(
    msg
  );
}

function isTransientX402FacilitatorFailure(res: {
  ok: boolean;
  errorCode?: number | null;
  errorName?: string;
  stage?: string;
  message?: string;
}): boolean {
  if (res.ok || res.errorCode != null) return false;
  const combined = `${res.errorName || ""} ${res.message || ""} ${res.stage || ""}`;
  if (isDeterministicContractError(combined)) return false;
  return /settle_channel_service_failed|channel_service|service_unavailable|temporarily unavailable|rate_limit|timeout|timed out|502|503|504/i.test(
    combined
  );
}

async function withTransientRetry<T>(
  operation: (attempt: number) => Promise<T>,
  actionLabel: string,
  maxRetries = 2,
  backoffBaseMs = 1200
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (err) {
      lastError = err;
      const canRetry = attempt <= maxRetries && isTransientNetworkError(err);
      if (!canRetry) break;
      await new Promise((resolve) => setTimeout(resolve, backoffBaseMs * attempt));
    }
  }

  if (isTransientNetworkError(lastError)) {
    throw new Error(
      `Temporary network or Testnet RPC interruption while ${actionLabel}. Click Retry to continue cleanly — completed sub-steps are checkpointed and will not duplicate.`
    );
  }
  throw lastError;
}

function formatFriendlyTourError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("#7021")) {
    return "On-chain OracleGuard refused this swap (#7021 SwapPriceGuardRefused): the AMM quoted output fell below the live 3-oracle floor. Rebalance/top-up the parity pool liquidity or retry.";
  }
  if (/failed to fetch|load failed|networkerror|fetch failed/i.test(raw)) {
    return "Temporary connection error reaching the Meridian backend or Stellar Testnet RPC. Check your connection and click Retry — completed sub-steps are checkpointed safely.";
  }
  return raw.length > 240 ? `${raw.slice(0, 240)}…` : raw;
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

export function TourPage() {
  const {
    contracts,
    healthLedger,
    activeAccount,
    summary,
    setActiveAccount,
    updateActiveAccount,
    recordSessionTx,
    refreshSummary,
    refreshSummaryAfterTx,
  } = useMeridian();

  const [steps, setSteps] = useState<Record<number, StepState>>(() => emptySteps());
  const [tourAccounting, setTourAccounting] = useState<TourAccounting>(() =>
    emptyAccounting()
  );
  const accountingRef = useRef<TourAccounting>(emptyAccounting());
  const updateTourAccounting = (
    updater: TourAccounting | ((prev: TourAccounting) => TourAccounting)
  ) => {
    setTourAccounting((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      accountingRef.current = next;
      return next;
    });
  };
  const [runningAll, setRunningAll] = useState(false);
  const [activeStepId, setActiveStepId] = useState<number | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [deployFreshForRun, setDeployFreshForRun] = useState<boolean>(false);

  const hasActiveEd25519 = Boolean(
    activeAccount?.mode === "ed25519" &&
      activeAccount.contractId &&
      activeAccount.ownerSecret
  );

  // Ref holds live mutable state across sequential steps in "Run Full Golden Path"
  const runCtxRef = useRef<TourRunContext>({
    smartAccountId:
      activeAccount?.mode === "ed25519" ? activeAccount.contractId : undefined,
    ownerSecret:
      activeAccount?.mode === "ed25519" ? activeAccount.ownerSecret : undefined,
    ownerPublicKey:
      activeAccount?.mode === "ed25519"
        ? activeAccount.ownerPublicKey
        : undefined,
    agentRuleId: activeAccount?.agentSession?.ruleId,
    agentSecret: activeAccount?.agentSession?.secret,
    agentPublicKey: activeAccount?.agentSession?.publicKey,
    mldsaKeypair: activeAccount?.mldsaKeypair,
    mldsaRuleId: activeAccount?.mldsaRuleId,
  });

  // Sync runCtxRef when the user switches accounts outside an active run
  useEffect(() => {
    if (runningAll || activeStepId !== null) return;
    if (activeAccount?.mode === "ed25519" && activeAccount.ownerSecret) {
      if (runCtxRef.current.smartAccountId !== activeAccount.contractId) {
        runCtxRef.current = {
          smartAccountId: activeAccount.contractId,
          ownerSecret: activeAccount.ownerSecret,
          ownerPublicKey: activeAccount.ownerPublicKey,
          agentRuleId: activeAccount.agentSession?.ruleId,
          agentSecret: activeAccount.agentSession?.secret,
          agentPublicKey: activeAccount.agentSession?.publicKey,
          mldsaKeypair: activeAccount.mldsaKeypair,
          mldsaRuleId: activeAccount.mldsaRuleId,
        };
      }
    }
  }, [activeAccount, activeStepId, runningAll]);

  const patchStep = (id: number, patch: Partial<StepState>) => {
    setSteps((prev) => ({
      ...prev,
      [id]: { ...prev[id], ...patch },
    }));
  };

  const ensureAccountReady = () => {
    const ctx = runCtxRef.current;
    if (ctx.smartAccountId && ctx.ownerSecret) {
      return {
        smartAccountId: ctx.smartAccountId,
        ownerSecret: ctx.ownerSecret,
      };
    }
    if (
      activeAccount?.mode === "ed25519" &&
      activeAccount.contractId &&
      activeAccount.ownerSecret
    ) {
      ctx.smartAccountId = activeAccount.contractId;
      ctx.ownerSecret = activeAccount.ownerSecret;
      ctx.ownerPublicKey = activeAccount.ownerPublicKey;
      return {
        smartAccountId: activeAccount.contractId,
        ownerSecret: activeAccount.ownerSecret,
      };
    }
    throw new Error(
      "Run Step 1 first to verify or deploy a funded Testnet Smart Account for the tour."
    );
  };

  const runStep = async (stepId: number): Promise<boolean> => {
    setBannerError(null);
    setActiveStepId(stepId);
    patchStep(stepId, {
      status: "running",
      substatus: "Starting live Stellar Testnet execution...",
      error: undefined,
      txs: [],
      badges: [],
      addresses: undefined,
    });

    try {
      // ------------------------------------------------------------------
      // STEP 1: Reuse Active Funded Account (default) OR Deploy Brand-New
      // ------------------------------------------------------------------
      if (stepId === 1) {
        const canReuseActive = Boolean(
          !deployFreshForRun &&
            activeAccount?.mode === "ed25519" &&
            activeAccount.contractId &&
            activeAccount.ownerSecret
        );

        if (canReuseActive && activeAccount?.ownerSecret) {
          patchStep(1, {
            substatus: `Checking live Circle USDC balance on active Smart Account (${activeAccount.contractId.slice(0, 8)}...)...`,
          });

          const liveSum = await withTransientRetry(
            () => fetchAccountSummary(activeAccount.contractId),
            "reading active Smart Account balance"
          );
          const liveUsdc = liveSum.data.balances.USDC.amount;

          // Keep account active and update runCtxRef (clear step2 only if switching accounts)
          if (runCtxRef.current.smartAccountId !== activeAccount.contractId) {
            runCtxRef.current = {
              smartAccountId: activeAccount.contractId,
              ownerSecret: activeAccount.ownerSecret,
              ownerPublicKey: activeAccount.ownerPublicKey,
              agentRuleId: activeAccount.agentSession?.ruleId,
              agentSecret: activeAccount.agentSession?.secret,
              agentPublicKey: activeAccount.agentSession?.publicKey,
              mldsaKeypair: activeAccount.mldsaKeypair,
              mldsaRuleId: activeAccount.mldsaRuleId,
            };
          } else {
            runCtxRef.current.smartAccountId = activeAccount.contractId;
            runCtxRef.current.ownerSecret = activeAccount.ownerSecret;
            runCtxRef.current.ownerPublicKey = activeAccount.ownerPublicKey;
          }

          let finalUsdcStr = liveUsdc.toFixed(4);
          const step1Txs: StepTxProof[] = [];
          if (activeAccount.deployTxHash) {
            step1Txs.push({
              label: "Active Account Deploy",
              hash: activeAccount.deployTxHash,
            });
          }

          let toppedUpAmount: string | null = null;
          let topUpLedger: number | undefined;
          if (liveUsdc < 12) {
            const topUpNeeded = Math.max(5, Math.ceil(15.5 - liveUsdc));
            const topUpStr = String(topUpNeeded);
            patchStep(1, {
              substatus: `Active account holds ${liveUsdc.toFixed(2)} USDC (< 12 USDC) — topping up +${topUpStr} real Circle Testnet USDC...`,
            });
            const funded = await withTransientRetry(
              () => fundAccountFaucet(activeAccount.contractId, topUpStr),
              "topping up active Smart Account with Circle Testnet USDC"
            );
            toppedUpAmount = funded.usdcAmount;
            topUpLedger = funded.ledger;
            finalUsdcStr =
              funded.balanceUsdc || (liveUsdc + Number(funded.usdcAmount)).toFixed(4);
            recordSessionTx({
              hash: funded.transferTx,
              explorerUrl: funded.explorerUrls.transfer,
              label: `Tour Step 1: Top up Active Account (+${funded.usdcAmount} Circle USDC)`,
              category: "faucet",
              accountId: activeAccount.contractId,
              step: "Step 1",
              ledger: funded.ledger,
            });
            if (funded.sdexSwapTx) {
              step1Txs.push({
                label: "Horizon SDEX Swap",
                hash: funded.sdexSwapTx,
                explorerUrl: funded.explorerUrls.sdexSwap ?? undefined,
              });
            }
            step1Txs.push({
              label: `+${funded.usdcAmount} USDC Top-Up`,
              hash: funded.transferTx,
              explorerUrl: funded.explorerUrls.transfer,
            });
          }

          const step1Sum = topUpLedger
            ? await refreshSummaryAfterTx(activeAccount.contractId, topUpLedger)
            : await refreshSummary(activeAccount.contractId);
          const recordedStart =
            step1Sum?.balances.USDC.amount ?? Number(finalUsdcStr);
          updateTourAccounting({
            startUsdc: Number.isFinite(recordedStart) ? recordedStart : null,
            invoiceUsdc: 0,
            priorYieldExitUsdc: 0,
            swapUsdc: 0,
            x402Usdc: 0,
            mldsaUsdc: 0,
            endUsdc: null,
          });

          patchStep(1, {
            status: "passed",
            substatus: "",
            summary: toppedUpAmount
              ? `Using Active Smart Account (${activeAccount.contractId.slice(0, 8)}...) — topped up +${toppedUpAmount} USDC to ${finalUsdcStr} real Circle Testnet USDC without displacing your account.`
              : `Using Active Smart Account (${activeAccount.contractId.slice(0, 8)}...) with ${finalUsdcStr} real Circle Testnet USDC already available — zero account displacement.`,
            txs: step1Txs,
            addresses: [
              {
                label: "Verified Account",
                address: activeAccount.contractId,
                explorerUrl: accountExplorerUrl(activeAccount.contractId),
              },
            ],
            badges: [
              { label: "Using Active Smart Account", variant: "emerald" },
              {
                label: `${Number(finalUsdcStr).toFixed(2)} USDC Live`,
                variant: "indigo",
              },
            ],
          });
          return true;
        }

        // Explicit brand-new Smart Account deployment (either toggled on OR no Ed25519 account active)
        patchStep(1, {
          substatus: "Deploying brand-new 0-XLM Smart Account gaslessly via /api/relayer...",
        });
        const deployed = await withTransientRetry(
          () => deploySmartAccountGasless(contracts),
          "deploying gasless Smart Account"
        );
        recordSessionTx({
          hash: deployed.txHash,
          explorerUrl: deployed.explorerUrl,
          label: "Tour Step 1: Deploy Gasless Testnet Smart Account",
          category: "account",
          accountId: deployed.contractId,
          step: "Step 1",
          ledger: deployed.ledger,
          sponsorMode: deployed.sponsorMode,
        });

        patchStep(1, {
          substatus:
            "Funding brand-new Smart Account with 15 official Circle Testnet USDC...",
        });
        const funded = await withTransientRetry(
          () => fundAccountFaucet(deployed.contractId, "15"),
          "funding new Smart Account with Circle Testnet USDC"
        );
        recordSessionTx({
          hash: funded.transferTx,
          explorerUrl: funded.explorerUrls.transfer,
          label: "Tour Step 1: Fund 15 Circle Testnet USDC",
          category: "faucet",
          accountId: deployed.contractId,
          step: "Step 1",
          ledger: funded.ledger,
        });

        // Fresh account starts a clean runCtxRef (clears any previous account's step2 checkpoint)
        runCtxRef.current = {
          smartAccountId: deployed.contractId,
          ownerSecret: deployed.ownerSecret,
          ownerPublicKey: deployed.ownerPublicKey,
        };

        // Appends/upserts into savedAccounts so any previously funded account stays 1-click restorable!
        setActiveAccount({
          contractId: deployed.contractId,
          mode: "ed25519",
          label: `Live Tour Account (${deployed.contractId.slice(0, 6)})`,
          ownerSecret: deployed.ownerSecret,
          ownerPublicKey: deployed.ownerPublicKey,
          createdAt: new Date().toISOString(),
          deployTxHash: deployed.txHash,
        });
        const step1FreshSum = await refreshSummaryAfterTx(
          deployed.contractId,
          funded.ledger
        );
        const recordedFreshStart =
          step1FreshSum?.balances.USDC.amount ??
          Number(funded.balanceUsdc || funded.usdcAmount);
        updateTourAccounting({
          startUsdc: Number.isFinite(recordedFreshStart)
            ? recordedFreshStart
            : null,
          invoiceUsdc: 0,
          priorYieldExitUsdc: 0,
          swapUsdc: 0,
          x402Usdc: 0,
          mldsaUsdc: 0,
          endUsdc: null,
        });

        patchStep(1, {
          status: "passed",
          substatus: "",
          summary: `Brand-new Smart Account deployed gaslessly (${deployed.sponsorMode}) with 0 XLM and funded with ${funded.balanceUsdc || funded.usdcAmount} official Circle Testnet USDC (any previous accounts remain saved in Account Switcher).`,
          txs: [
            {
              label: "Deploy Smart Account",
              hash: deployed.txHash,
              explorerUrl: deployed.explorerUrl,
            },
            ...(funded.sdexSwapTx
              ? [
                  {
                    label: "Horizon SDEX Swap",
                    hash: funded.sdexSwapTx,
                    explorerUrl: funded.explorerUrls.sdexSwap ?? undefined,
                  },
                ]
              : []),
            {
              label: "15 USDC SAC Transfer",
              hash: funded.transferTx,
              explorerUrl: funded.explorerUrls.transfer,
            },
          ],
          addresses: [
            {
              label: "Verified Account",
              address: deployed.contractId,
              explorerUrl: accountExplorerUrl(deployed.contractId),
            },
          ],
          badges: [
            { label: "0 XLM Required", variant: "emerald" },
            { label: `${funded.balanceUsdc || funded.usdcAmount} USDC Live`, variant: "indigo" },
          ],
        });
        return true;
      }

      // ------------------------------------------------------------------
      // STEP 2: CAP-84 W... Invoice + Idempotent Payment + RPC Reconcile
      // ------------------------------------------------------------------
      if (stepId === 2) {
        const { smartAccountId, ownerSecret } = ensureAccountReady();

        if (
          !runCtxRef.current.step2 ||
          runCtxRef.current.step2.accountId !== smartAccountId
        ) {
          const runNonce = `${Date.now().toString(36)}-${Math.random()
            .toString(36)
            .slice(2, 7)}`;
          runCtxRef.current.step2 = {
            accountId: smartAccountId,
            runNonce,
            idempotencyKey: `tour-step2-${smartAccountId}-${runNonce}`,
          };
        }
        const cp = runCtxRef.current.step2;
        const tourMemoNote = `Protocol 30 CAP-84 Live Tour [${cp.runNonce}]`;

        // Sub-stage A: Check checkpoint AND live invoices BEFORE creating a new invoice
        patchStep(2, {
          substatus: "Checking live invoices for an active Tour invoice checkpoint...",
        });
        const initialInvList = await withTransientRetry(
          () => fetchInvoices(smartAccountId),
          "checking existing invoices on Stellar Testnet"
        );
        let existingInv =
          (cp.invoiceId
            ? initialInvList.data.invoices.find((i) => i.id === cp.invoiceId)
            : undefined) ??
          initialInvList.data.invoices.find(
            (i) =>
              i.label === "Meridian Tour Invoice" &&
              i.status === "Open" &&
              (i.memoNote === tourMemoNote || i.readyForReconciliation)
          );

        if (existingInv) {
          cp.invoiceId = existingInv.id;
          cp.muxedW =
            existingInv.muxedAddress ||
            deriveMuxedContractAddress(smartAccountId, existingInv.id);
          cp.idempotencyKey = `tour-step2-${smartAccountId}-${existingInv.id}`;
          if (existingInv.readyForReconciliation && existingInv.latestMuxedEvent) {
            cp.payTxHash = cp.payTxHash || existingInv.latestMuxedEvent.txHash;
            cp.payExplorerUrl =
              cp.payExplorerUrl || existingInv.latestMuxedEvent.explorerUrl;
            cp.payClient = cp.payClient || existingInv.latestMuxedEvent.from;
          }
        } else if (!cp.invoiceId) {
          patchStep(2, {
            substatus: "Creating CAP-84 invoice (0.20 Circle USDC) via gasless relayer...",
          });
          const createSpec = buildInvoiceCreateCall({
            owner: smartAccountId,
            label: "Meridian Tour Invoice",
            expectedAmountStroops: 2_000_000n, // 0.20 USDC
            memoNote: tourMemoNote,
            contracts,
          });

          const createOutcome = await withTransientRetry(async (attempt) => {
            // If retrying after a network drop, check whether the prior submit already landed on-chain
            if (attempt > 1) {
              const retryList = await fetchInvoices(smartAccountId);
              const landed = retryList.data.invoices.find(
                (i) =>
                  i.label === "Meridian Tour Invoice" &&
                  i.memoNote === tourMemoNote
              );
              if (landed) {
                return { existingId: landed.id, createRes: null };
              }
            }
            const res = await invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...createSpec,
              contracts,
            });
            return { existingId: null, createRes: res };
          }, "creating CAP-84 invoice");

          let resolvedInvoiceId = createOutcome.existingId ?? "";
          if (!resolvedInvoiceId && createOutcome.createRes) {
            const createRes = createOutcome.createRes;
            cp.createTxHash = createRes.hash;
            cp.createExplorerUrl = createRes.explorerUrl;
            resolvedInvoiceId =
              createRes.returnValue !== null &&
              createRes.returnValue !== undefined
                ? BigInt(String(createRes.returnValue)).toString()
                : "";
            if (!resolvedInvoiceId) {
              const fallbackList = await withTransientRetry(
                () => fetchInvoices(smartAccountId),
                "resolving created invoice ID"
              );
              const matched =
                fallbackList.data.invoices.find(
                  (i) => i.memoNote === tourMemoNote
                ) ??
                fallbackList.data.invoices[
                  fallbackList.data.invoices.length - 1
                ];
              if (!matched) {
                throw new Error(
                  "Invoice created on-chain but could not resolve invoice ID from RPC."
                );
              }
              resolvedInvoiceId = matched.id;
            }
            recordSessionTx({
              hash: createRes.hash,
              explorerUrl: createRes.explorerUrl,
              label: `Tour Step 2: Create CAP-84 Invoice #${resolvedInvoiceId} (0.20 USDC)`,
              category: "invoice",
              accountId: smartAccountId,
              step: "Step 2",
              ledger: createRes.ledger,
              sponsorMode: createRes.sponsorMode,
            });
          }

          cp.invoiceId = resolvedInvoiceId;
          cp.muxedW = deriveMuxedContractAddress(
            smartAccountId,
            resolvedInvoiceId
          );
          cp.idempotencyKey = `tour-step2-${smartAccountId}-${resolvedInvoiceId}`;
        }

        const invoiceId = cp.invoiceId!;
        const muxedW =
          cp.muxedW || deriveMuxedContractAddress(smartAccountId, invoiceId);
        cp.muxedW = muxedW;
        cp.idempotencyKey = `tour-step2-${smartAccountId}-${invoiceId}`;

        // Sub-stage B: Idempotent Remote Client Payment to W... (skip if already paid or readyForReconciliation!)
        const alreadyReconciled = Boolean(
          existingInv?.reconciledOnChain || existingInv?.status === "Paid"
        );

        if (!alreadyReconciled && !cp.payTxHash) {
          // Double-check live invoice state right before sending faucet payment
          if (!existingInv) {
            try {
              const prePayList = await fetchInvoices(smartAccountId);
              existingInv = prePayList.data.invoices.find(
                (i) => i.id === invoiceId
              );
              if (
                existingInv?.readyForReconciliation &&
                existingInv.latestMuxedEvent
              ) {
                cp.payTxHash = existingInv.latestMuxedEvent.txHash;
                cp.payExplorerUrl = existingInv.latestMuxedEvent.explorerUrl;
                cp.payClient = existingInv.latestMuxedEvent.from;
              }
            } catch {
              // Proceed to idempotent faucet endpoint below
            }
          }

          if (!cp.payTxHash) {
            patchStep(2, {
              substatus: `Remote Testnet client sending 0.20 official Circle Testnet USDC to W... address (${muxedW.slice(0, 10)}...)...`,
            });
            const remotePay = await withTransientRetry(
              () => payInvoiceFaucet(muxedW, "0.20", cp.idempotencyKey),
              "sending remote Testnet client payment to CAP-84 invoice"
            );
            cp.payTxHash = remotePay.transferTxHash;
            cp.payExplorerUrl = remotePay.explorerUrl;
            cp.payClient = remotePay.clientPublicKey;
            const paidNum = Number(remotePay.amountUsdc || "0.20");
            if (Number.isFinite(paidNum) && paidNum > 0) {
              updateTourAccounting((prev) => ({ ...prev, invoiceUsdc: paidNum }));
            }
            recordSessionTx({
              hash: remotePay.transferTxHash,
              explorerUrl: remotePay.explorerUrl,
              label: `Tour Step 2: Remote Client Payment to CAP-84 W... (#${invoiceId})`,
              category: "invoice",
              accountId: smartAccountId,
              step: "Step 2",
              ledger: remotePay.ledger,
            });
          }
        }

        // Sub-stage C: Scan RPC getEvents for to_muxed_id & Reconcile On-Chain
        patchStep(2, {
          substatus: `Scanning Stellar Testnet RPC getEvents for to_muxed_id=${invoiceId}...`,
        });
        let detectedHash = cp.payTxHash || "";
        let detectedPayer = cp.payClient || "";
        let rpcMatched = false;
        let isAlreadyPaid = alreadyReconciled;

        for (let attempt = 1; attempt <= 8; attempt += 1) {
          try {
            const invList = await fetchInvoices(smartAccountId);
            const match = invList.data.invoices.find((i) => i.id === invoiceId);
            if (match?.reconciledOnChain || match?.status === "Paid") {
              isAlreadyPaid = true;
              rpcMatched = true;
              if (match.latestMuxedEvent) {
                detectedHash = match.latestMuxedEvent.txHash;
                detectedPayer = match.latestMuxedEvent.from;
              }
              break;
            }
            if (match?.readyForReconciliation && match.latestMuxedEvent) {
              detectedHash = match.latestMuxedEvent.txHash;
              detectedPayer = match.latestMuxedEvent.from;
              cp.payTxHash = cp.payTxHash || detectedHash;
              cp.payExplorerUrl =
                cp.payExplorerUrl || match.latestMuxedEvent.explorerUrl;
              cp.payClient = cp.payClient || detectedPayer;
              rpcMatched = true;
              break;
            }
          } catch {
            // Absorb transient RPC/network blips during polling loop
          }
          if (attempt < 8) {
            await new Promise((r) => setTimeout(r, 1800));
          }
        }

        let reconcileTxHash: string | undefined;
        let reconcileExplorerUrl: string | undefined;

        if (!isAlreadyPaid) {
          patchStep(2, {
            substatus:
              "Reconciling CAP-84 payment on-chain via InvoiceRouter.record_muxed_settlement...",
          });
          const reconcileSpec = buildInvoiceReconcileCall({
            owner: smartAccountId,
            invoiceId,
            payer: detectedPayer,
            paidAmountStroops: 2_000_000n,
            txHashHex: detectedHash,
            contracts,
          });
          const reconcileOutcome = await withTransientRetry(async (attempt) => {
            if (attempt > 1) {
              const checkList = await fetchInvoices(smartAccountId);
              const inv = checkList.data.invoices.find(
                (i) => i.id === invoiceId
              );
              if (inv?.reconciledOnChain || inv?.status === "Paid") {
                return null;
              }
            }
            return invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...reconcileSpec,
              contracts,
            });
          }, "reconciling CAP-84 invoice on-chain");

          if (reconcileOutcome) {
            reconcileTxHash = reconcileOutcome.hash;
            reconcileExplorerUrl = reconcileOutcome.explorerUrl;
            recordSessionTx({
              hash: reconcileOutcome.hash,
              explorerUrl: reconcileOutcome.explorerUrl,
              label: `Tour Step 2: Reconcile Invoice #${invoiceId} On-Chain`,
              category: "invoice",
              accountId: smartAccountId,
              step: "Step 2",
              ledger: reconcileOutcome.ledger,
              sponsorMode: reconcileOutcome.sponsorMode,
            });
          }
        }

        if (existingInv?.readyForReconciliation || existingInv?.reconciledOnChain) {
          const detectedAmt = Number(existingInv.expectedAmountFormatted || "0.20");
          if (Number.isFinite(detectedAmt) && detectedAmt > 0) {
            updateTourAccounting((prev) =>
              prev.invoiceUsdc > 0 ? prev : { ...prev, invoiceUsdc: detectedAmt }
            );
          }
        }

        await refreshSummaryAfterTx(smartAccountId);

        const step2Txs: StepTxProof[] = [];
        if (cp.createTxHash) {
          step2Txs.push({
            label: `Create Invoice #${invoiceId}`,
            hash: cp.createTxHash,
            explorerUrl: cp.createExplorerUrl,
          });
        }
        if (cp.payTxHash) {
          step2Txs.push({
            label: "Direct W... Transfer",
            hash: cp.payTxHash,
            explorerUrl: cp.payExplorerUrl,
          });
        }
        if (reconcileTxHash) {
          step2Txs.push({
            label: "On-Chain Reconcile",
            hash: reconcileTxHash,
            explorerUrl: reconcileExplorerUrl,
          });
        }

        patchStep(2, {
          status: "passed",
          substatus: "",
          summary: `Invoice #${invoiceId} created, paid directly to Protocol 30 CAP-84 W... address (${rpcMatched ? "detected via live RPC getEvents to_muxed_id" : "confirmed on-chain"}), and reconciled to Paid with zero duplicates.`,
          txs: step2Txs,
          addresses: [{ label: `CAP-84 W... (#${invoiceId})`, address: muxedW }],
          badges: [
            { label: `to_muxed_id=${invoiceId}`, variant: "indigo" },
            { label: "Status: Paid", variant: "emerald" },
          ],
        });
        return true;
      }

      // ------------------------------------------------------------------
      // STEP 3: Live 3-Oracle Guard + XOXNO Supply & Full Withdraw
      // ------------------------------------------------------------------
      if (stepId === 3) {
        const { smartAccountId, ownerSecret } = ensureAccountReady();
        const preStep3Sum = await refreshSummary(smartAccountId);
        const beforeStep3Liquid = preStep3Sum?.balances.USDC.amount ?? null;

        patchStep(3, {
          substatus: "Inspecting live 3-Oracle consensus on Stellar Testnet...",
        });
        const oracleRes = await withTransientRetry(
          () => fetchOracles(),
          "checking live 3-oracle feeds"
        );
        if (!oracleRes.data.allHealthy) {
          throw new Error(
            "Live 3-Oracle Guard reported an unhealthy feed — refusing fail-closed."
          );
        }
        const usdcPx = oracleRes.data.assets.USDC.medianPriceUsd;
        const eurcPx = oracleRes.data.assets.EURC.medianPriceUsd;

        patchStep(3, {
          substatus: "Setting Smart Account liquid operating buffer = 10.00 USDC...",
        });
        const bufSpec = buildSetBufferCall({
          smartAccountId,
          bufferStroops: 100_000_000n, // 10.00 USDC
          contracts,
        });
        const bufRes = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...bufSpec,
              contracts,
            }),
          "setting 10 USDC liquid buffer"
        );
        recordSessionTx({
          hash: bufRes.hash,
          explorerUrl: bufRes.explorerUrl,
          label: "Tour Step 3: Set Liquid USDC Buffer = 10.00 USDC",
          category: "yield",
          accountId: smartAccountId,
          step: "Step 3",
          ledger: bufRes.ledger,
          sponsorMode: bufRes.sponsorMode,
        });

        patchStep(3, {
          substatus: "Supplying idle excess Circle USDC into LIVE XOXNO Lending (Hub 1 Core)...",
        });
        const supSpec = buildSupplyExcessCall({ smartAccountId, contracts });
        const supRes = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...supSpec,
              contracts,
            }),
          "supplying excess USDC to XOXNO Lending"
        );
        recordSessionTx({
          hash: supRes.hash,
          explorerUrl: supRes.explorerUrl,
          label: "Tour Step 3: Supply Excess Circle USDC to Live XOXNO Lending",
          category: "yield",
          accountId: smartAccountId,
          step: "Step 3",
          ledger: supRes.ledger,
          sponsorMode: supRes.sponsorMode,
        });

        patchStep(3, {
          substatus: "Withdrawing full XOXNO yield position directly back to Smart Account...",
        });
        const wdSpec = buildWithdrawYieldCall({
          smartAccountId,
          amountStroops: MAX_I128,
          contracts,
        });
        const wdRes = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...wdSpec,
              contracts,
            }),
          "withdrawing XOXNO yield position"
        );
        recordSessionTx({
          hash: wdRes.hash,
          explorerUrl: wdRes.explorerUrl,
          label: "Tour Step 3: Full XOXNO Yield Exit -> Smart Account",
          category: "yield",
          accountId: smartAccountId,
          step: "Step 3",
          ledger: wdRes.ledger,
          sponsorMode: wdRes.sponsorMode,
        });
        const afterStep3Sum = await refreshSummaryAfterTx(smartAccountId, wdRes.ledger);
        const afterStep3Liquid = afterStep3Sum?.balances.USDC.amount ?? null;
        if (beforeStep3Liquid !== null && afterStep3Liquid !== null) {
          const step3NetDelta = afterStep3Liquid - beforeStep3Liquid;
          if (Math.abs(step3NetDelta) >= 0.005) {
            updateTourAccounting((prev) => ({
              ...prev,
              priorYieldExitUsdc: step3NetDelta,
            }));
          }
        }

        patchStep(3, {
          status: "passed",
          substatus: "",
          summary: `All 3 live oracles healthy (USDC $${usdcPx.toFixed(4)}, EURC $${eurcPx.toFixed(4)}). Excess Circle USDC supplied to live XOXNO Lending and cleanly withdrawn back to your Smart Account.`,
          txs: [
            { label: "Set 10 USDC Buffer", hash: bufRes.hash, explorerUrl: bufRes.explorerUrl },
            { label: "XOXNO Supply Excess", hash: supRes.hash, explorerUrl: supRes.explorerUrl },
            { label: "XOXNO Clean Exit", hash: wdRes.hash, explorerUrl: wdRes.explorerUrl },
          ],
          badges: [
            { label: "3/3 Oracles Healthy", variant: "emerald" },
            { label: "XOXNO Hub 1 Verified", variant: "indigo" },
          ],
        });
        return true;
      }

      // ------------------------------------------------------------------
      // STEP 4: Fail-Closed Skewed Pool (#7021) + Parity USDC -> EURC Swap-and-Pay
      // ------------------------------------------------------------------
      if (stepId === 4) {
        const { smartAccountId, ownerSecret } = ensureAccountReady();

        patchStep(4, {
          substatus: "Creating a real Testnet European Supplier G-account (USDC + EURC trustlines)...",
        });
        const supplier = await withTransientRetry(
          () => createSupplierFaucet(true),
          "creating Testnet EURC supplier account"
        );
        runCtxRef.current.supplierPublicKey = supplier.publicKey;

        patchStep(4, {
          substatus: "Testing FAIL-CLOSED guard against skewed public Soroswap USDC/EURC pool...",
        });
        const skewedSpec = buildSwapAndPayCall({
          smartAccountId,
          recipient: supplier.publicKey,
          amountInStroops: 10_000_000n, // 1.00 USDC
          maxSlippageBps: 250,
          useParityRouter: false,
          contracts,
        });
        const skewedSim = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...skewedSpec,
              contracts,
              simulateOnly: true,
              cpuLeeway: 2_000_000,
            }),
          "simulating skewed pool fail-closed guard"
        );
        if (skewedSim.ok || skewedSim.contractErrorCode !== 7021) {
          throw new Error(
            `Expected fail-closed #7021 SwapPriceGuardRefused on skewed pool, got ok=${skewedSim.ok} code=${skewedSim.contractErrorCode}`
          );
        }

        patchStep(4, {
          substatus: "Executing REAL Oracle-Guarded USDC -> EURC Swap-and-Pay on parity pool...",
        });
        const oracleCheck = await withTransientRetry(
          () => fetchOracles(),
          "reading parity pool oracle quote"
        );
        const paritySlippageBps = oracleCheck.data.pools.paritySeeded.quotes.for001Usdc.passesAt250Bps
          ? 250
          : 500;

        const paritySpec = buildSwapAndPayCall({
          smartAccountId,
          recipient: supplier.publicKey,
          amountInStroops: 100_000n, // 0.01 USDC
          maxSlippageBps: paritySlippageBps,
          useParityRouter: true,
          contracts,
        });
        const swapRes = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...paritySpec,
              contracts,
            }),
          "executing parity USDC -> EURC swap-and-pay"
        );
        recordSessionTx({
          hash: swapRes.hash,
          explorerUrl: swapRes.explorerUrl,
          label: "Tour Step 4: Oracle-Guarded USDC -> EURC Swap-and-Pay",
          category: "swap",
          accountId: smartAccountId,
          step: "Step 4",
          ledger: swapRes.ledger,
          sponsorMode: swapRes.sponsorMode,
        });
        updateTourAccounting((prev) => ({ ...prev, swapUsdc: 0.01 }));
        await refreshSummaryAfterTx(smartAccountId, swapRes.ledger);

        patchStep(4, {
          status: "passed",
          substatus: "",
          summary: `Skewed public pool refused fail-closed in live enforcing RPC simulation (#7021 SwapPriceGuardRefused). Parity pool passed 3-Oracle Guard (${paritySlippageBps} bps ceiling) and delivered real Circle EURC to supplier.`,
          txs: [
            { label: "USDC -> EURC Swap-and-Pay", hash: swapRes.hash, explorerUrl: swapRes.explorerUrl },
          ],
          addresses: [
            {
              label: "EURC Supplier",
              address: supplier.publicKey,
              explorerUrl: supplier.explorerUrl,
            },
          ],
          badges: [
            { label: "Skewed Pool Refused #7021 (Sim)", variant: "rose" },
            { label: "Parity Swap Delivered EURC", variant: "emerald" },
          ],
        });
        return true;
      }

      // ------------------------------------------------------------------
      // STEP 5: MeridianAgentPolicy + Browser-Signed x402 $0.01 + $0.02 #4019
      // ------------------------------------------------------------------
      if (stepId === 5) {
        const { smartAccountId, ownerSecret } = ensureAccountReady();

        patchStep(5, {
          substatus: "Fetching live x402 merchant payTo & facilitator status...",
        });
        const x402InfoRes = await withTransientRetry(
          () => fetchX402Info(),
          "loading live x402 facilitator status"
        );
        if (!x402InfoRes.ok || !x402InfoRes.data.payTo) {
          throw new Error(
            x402InfoRes.data.error || "x402 facilitator is currently unavailable"
          );
        }
        const payTo = x402InfoRes.data.payTo;
        runCtxRef.current.x402PayTo = payTo;

        patchStep(5, {
          substatus:
            "Installing expiring Agent Session + MeridianAgentPolicy ($0.015/tx cap, $0.05/day)...",
        });
        const agentKeys = generateAgentSessionKeypair();
        const latestLedger = await createRpcServer(contracts)
          .getLatestLedger()
          .then((l) => Number(l.sequence))
          .catch(() => healthLedger ?? 1_500_000);
        // Match /agents default 1,000-ledger (~83m) session expiry for consistent telemetry
        const validUntilLedger = latestLedger + 1_000;
        const addRuleSpec = buildAddContextRuleTx({
          mode: "agent",
          smartAccountId,
          agentPublicKey: agentKeys.publicKey,
          allowedMerchants: [payTo],
          maxPerTxStroops: 150_000n, // $0.015 USDC
          dailyLimitStroops: 500_000n, // $0.050 USDC
          validUntilLedger,
          periodLedgers: 17_280,
          contracts,
        });
        const addRuleRes = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...addRuleSpec,
              contracts,
            }),
          "installing x402 Agent Policy rule"
        );

        let agentRuleId = extractRuleIdFromReturnValue(addRuleRes.returnValue);
        if (agentRuleId === null) {
          const sumRes = await withTransientRetry(
            () => fetchAccountSummary(smartAccountId),
            "resolving installed Agent Policy rule ID"
          );
          const agentRules = sumRes.data.smartAccount.rules.filter(
            (r) => r.category === "agent_session"
          );
          agentRuleId =
            agentRules.length > 0
              ? agentRules.reduce((max, r) => (r.id > max ? r.id : max), agentRules[0].id)
              : 1;
        }
        runCtxRef.current.agentRuleId = agentRuleId;
        runCtxRef.current.agentSecret = agentKeys.secret;
        runCtxRef.current.agentPublicKey = agentKeys.publicKey;

        updateActiveAccount({
          agentSession: {
            secret: agentKeys.secret,
            publicKey: agentKeys.publicKey,
            ruleId: agentRuleId,
            merchantAddress: payTo,
            maxPerTxUsdc: "0.015",
            dailyLimitUsdc: "0.050",
            validUntilLedger,
          },
        });

        recordSessionTx({
          hash: addRuleRes.hash,
          explorerUrl: addRuleRes.explorerUrl,
          label: `Tour Step 5: Install x402 Agent Policy (Rule #${agentRuleId})`,
          category: "agent",
          accountId: smartAccountId,
          step: "Step 5",
          ledger: addRuleRes.ledger,
          sponsorMode: addRuleRes.sponsorMode,
        });

        patchStep(5, {
          substatus:
            "Signing x402 AuthEntry in-browser & settling live $0.01 fx-brief via facilitator...",
        });
        const fxPay = await withTransientRetry(
          async (attempt) => {
            if (attempt > 1) {
              patchStep(5, {
                substatus: `Retrying browser-signed $0.01 fx-brief settlement after transient facilitator channel error (attempt ${attempt}/3)...`,
              });
            }
            const res = await executeBrowserSignedX402Pay({
              endpoint: "fx-brief",
              smartAccountId,
              contextRuleId: agentRuleId,
              agentSecret: agentKeys.secret,
              contracts,
            });
            if (isTransientX402FacilitatorFailure(res)) {
              throw new Error(
                `Transient x402 facilitator failure (${res.errorName || res.stage || "channel_service"}): ${res.message || "channel service temporarily unavailable"}`
              );
            }
            return res;
          },
          "settling browser-signed $0.01 x402 fx-brief",
          2,
          2000
        );
        if (!fxPay.ok || !fxPay.txHash) {
          throw new Error(
            fxPay.message ||
              `Expected live $0.01 x402 settlement to pass, got stage=${fxPay.stage}`
          );
        }
        recordSessionTx({
          hash: fxPay.txHash,
          explorerUrl: fxPay.explorerUrl,
          label: `Tour Step 5: Live x402 $0.01 fx-brief (${fxPay.facilitatorMode || "facilitator"})`,
          category: "x402",
          accountId: smartAccountId,
          step: "Step 5",
          sponsorMode: fxPay.facilitatorMode,
        });
        const x402PaidNum = Number(fxPay.amountUsdc || "0.01");
        if (Number.isFinite(x402PaidNum) && x402PaidNum > 0) {
          updateTourAccounting((prev) => ({ ...prev, x402Usdc: x402PaidNum }));
        }

        patchStep(5, {
          substatus:
            "Proving over-cap refusal: signing $0.02 yield-brief in-browser (> $0.015 max_per_tx)...",
        });
        const overCapPay = await withTransientRetry(
          () =>
            executeBrowserSignedX402Pay({
              endpoint: "yield-brief",
              smartAccountId,
              contextRuleId: agentRuleId,
              agentSecret: agentKeys.secret,
              contracts,
            }),
          "verifying over-cap #4019 refusal"
        );
        if (overCapPay.ok || overCapPay.errorCode !== 4019) {
          throw new Error(
            `Expected #4019 PerTxCapExceeded refusal for $0.02 request, got ok=${overCapPay.ok} code=${overCapPay.errorCode}`
          );
        }
        await refreshSummaryAfterTx(smartAccountId);

        patchStep(5, {
          status: "passed",
          substatus: "",
          summary: `Agent Rule #${agentRuleId} signed in-browser (zero secret transmitted) to settle live $0.01 x402 fx-brief via ${fxPay.facilitatorMode || "x402 facilitator"} and failed closed on $0.02 yield-brief (#4019 PerTxCapExceeded).`,
          txs: [
            { label: `Install Agent Rule #${agentRuleId}`, hash: addRuleRes.hash, explorerUrl: addRuleRes.explorerUrl },
            { label: "Live x402 $0.01 Settle", hash: fxPay.txHash, explorerUrl: fxPay.explorerUrl },
          ],
          badges: [
            { label: "x402 $0.01 Settled (200 OK)", variant: "emerald" },
            { label: "$0.02 Refused #4019", variant: "rose" },
          ],
        });
        return true;
      }

      // ------------------------------------------------------------------
      // STEP 6: Instant Kill-Switch revoke() + Post-Revoke Refusal (#4009)
      // ------------------------------------------------------------------
      if (stepId === 6) {
        const { smartAccountId, ownerSecret } = ensureAccountReady();
        const agentRuleId =
          runCtxRef.current.agentRuleId ?? activeAccount?.agentSession?.ruleId;
        const agentSecret =
          runCtxRef.current.agentSecret ?? activeAccount?.agentSession?.secret;
        if (agentRuleId === undefined || !agentSecret) {
          throw new Error(
            "Run Step 5 first to install the x402 Agent Policy before revoking it."
          );
        }

        patchStep(6, {
          substatus: `Owner invoking MeridianAgentPolicy.revoke(rule #${agentRuleId}) gaslessly...`,
        });
        const revokeSpec = buildRevokeAgentPolicyCall({
          smartAccountId,
          ruleId: agentRuleId,
          contracts,
        });
        const revokeRes = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ownerSecret,
              ...revokeSpec,
              ruleId: 0, // Owner Default rule
              contracts,
            }),
          "revoking Agent Policy on-chain"
        );
        recordSessionTx({
          hash: revokeRes.hash,
          explorerUrl: revokeRes.explorerUrl,
          label: `Tour Step 6: Owner Kill-Switch revoke(Rule #${agentRuleId})`,
          category: "agent",
          accountId: smartAccountId,
          step: "Step 6",
          ledger: revokeRes.ledger,
          sponsorMode: revokeRes.sponsorMode,
        });

        patchStep(6, {
          substatus:
            "Verifying post-revoke refusal: browser-signed retry of $0.01 fx-brief...",
        });
        const postRevoke = await withTransientRetry(
          () =>
            executeBrowserSignedX402Pay({
              endpoint: "fx-brief",
              smartAccountId,
              contextRuleId: agentRuleId,
              agentSecret,
              contracts,
            }),
          "verifying post-revoke #4009 refusal"
        );
        if (postRevoke.ok || postRevoke.errorCode !== 4009) {
          throw new Error(
            `Expected #4009 PolicyRevoked refusal after revoke(), got ok=${postRevoke.ok} code=${postRevoke.errorCode}`
          );
        }
        await refreshSummaryAfterTx(smartAccountId, revokeRes.ledger);

        patchStep(6, {
          status: "passed",
          substatus: "",
          summary: `Owner kill-switch confirmed on-chain. Subsequent browser-signed $0.01 fx-brief request by the agent session key was immediately rejected with #4009 PolicyRevoked.`,
          txs: [
            { label: "Policy revoke()", hash: revokeRes.hash, explorerUrl: revokeRes.explorerUrl },
          ],
          badges: [
            { label: "Kill-Switch Executed", variant: "amber" },
            { label: "Post-Revoke Refused #4009", variant: "rose" },
          ],
        });
        return true;
      }

      // ------------------------------------------------------------------
      // STEP 7: Protocol 30 ML-DSA-65 PQ Recovery + Live ML-DSA-65 Transfer
      // ------------------------------------------------------------------
      if (stepId === 7) {
        const { smartAccountId, ownerSecret } = ensureAccountReady();

        // Reuse an already-registered on-chain ML-DSA-65 PQ rule if this active account
        // holds the matching local keypair (prevents stacking duplicate permanent PQ rules).
        let mldsaKeypair: MlDsaKeypairHex | undefined =
          runCtxRef.current.mldsaKeypair ?? activeAccount?.mldsaKeypair;
        let mldsaRuleId: number | null = null;
        let addPqTx: { hash: string; explorerUrl?: string } | null = null;

        if (mldsaKeypair) {
          patchStep(7, {
            substatus:
              "Checking Smart Account for existing active ML-DSA-65 recovery rule...",
          });
          const sumRes = await withTransientRetry(
            () => fetchAccountSummary(smartAccountId),
            "checking existing ML-DSA-65 recovery rule"
          );
          const expectedHash = mldsaKeypair.keyHashHex.toLowerCase();
          const existingRule = sumRes.data.smartAccount.rules.find(
            (r) =>
              r.active &&
              r.signers.some(
                (s) =>
                  s.role === "pq_recovery" &&
                  s.keyDataHex?.toLowerCase() === expectedHash
              )
          );
          if (existingRule) {
            mldsaRuleId = existingRule.id;
          }
        }

        if (mldsaRuleId === null || !mldsaKeypair) {
          patchStep(7, {
            substatus:
              "Generating real FIPS-204 ML-DSA-65 post-quantum keypair in browser...",
          });
          mldsaKeypair = generateMlDsa65Keypair();
          runCtxRef.current.mldsaKeypair = mldsaKeypair;

          patchStep(7, {
            substatus:
              "Registering post-quantum ML-DSA-65 signer commitment on your Smart Account...",
          });
          const addPqSpec = buildAddContextRuleTx({
            mode: "mldsa",
            smartAccountId,
            mldsaKeyHashHex: mldsaKeypair.keyHashHex,
            ruleName: "pq-recovery",
            contracts,
          });
          const addPqRes = await withTransientRetry(
            () =>
              invokeFromSmartAccount({
                smartAccountId,
                ownerSecret,
                ...addPqSpec,
                ruleId: 0,
                contracts,
              }),
            "registering ML-DSA-65 post-quantum recovery rule"
          );
          addPqTx = { hash: addPqRes.hash, explorerUrl: addPqRes.explorerUrl };

          mldsaRuleId = extractRuleIdFromReturnValue(addPqRes.returnValue);
          if (mldsaRuleId === null) {
            const sumRes = await withTransientRetry(
              () => fetchAccountSummary(smartAccountId),
              "resolving ML-DSA-65 rule ID"
            );
            const expectedHash = mldsaKeypair.keyHashHex.toLowerCase();
            const matchedRule = sumRes.data.smartAccount.rules.find((r) =>
              r.signers.some(
                (s) =>
                  s.role === "pq_recovery" &&
                  s.keyDataHex?.toLowerCase() === expectedHash
              )
            );
            if (matchedRule) {
              mldsaRuleId = matchedRule.id;
            } else {
              const pqRules = sumRes.data.smartAccount.rules.filter(
                (r) => r.category === "pq_recovery"
              );
              mldsaRuleId =
                pqRules.length > 0
                  ? pqRules.reduce(
                      (max, r) => (r.id > max ? r.id : max),
                      pqRules[0].id
                    )
                  : 2;
            }
          }

          recordSessionTx({
            hash: addPqRes.hash,
            explorerUrl: addPqRes.explorerUrl,
            label: `Tour Step 7: Register ML-DSA-65 PQ Recovery Rule (#${mldsaRuleId})`,
            category: "recovery",
            accountId: smartAccountId,
            step: "Step 7",
            ledger: addPqRes.ledger,
            sponsorMode: addPqRes.sponsorMode,
          });
        }

        runCtxRef.current.mldsaKeypair = mldsaKeypair;
        runCtxRef.current.mldsaRuleId = mldsaRuleId;
        updateActiveAccount({ mldsaKeypair, mldsaRuleId });

        let recipient = runCtxRef.current.supplierPublicKey;
        if (!recipient) {
          patchStep(7, {
            substatus: "Provisioning a Testnet recipient with Circle USDC trustline...",
          });
          const s = await withTransientRetry(
            () => createSupplierFaucet(false),
            "provisioning Testnet USDC recipient"
          );
          recipient = s.publicKey;
          runCtxRef.current.supplierPublicKey = recipient;
        }

        patchStep(7, {
          substatus:
            "Signing & submitting 0.50 Circle USDC transfer authorized ONLY by 3,309-byte ML-DSA-65 signature (5,261-byte sigData incl. 1,952-byte public key)...",
        });
        const transferSpec = buildUsdcTransferCall({
          from: smartAccountId,
          to: recipient,
          amountStroops: 5_000_000n, // 0.50 USDC
          contracts,
        });
        const pqTransferRes = await withTransientRetry(
          () =>
            invokeFromSmartAccount({
              smartAccountId,
              ...transferSpec,
              ruleId: mldsaRuleId,
              signerType: "mldsa",
              mldsaKeypair,
              contracts,
            }),
          "executing ML-DSA-65 authorized Circle USDC transfer"
        );
        recordSessionTx({
          hash: pqTransferRes.hash,
          explorerUrl: pqTransferRes.explorerUrl,
          label: `Tour Step 7: 0.50 Circle USDC Transfer Signed ONLY by ML-DSA-65 (Rule #${mldsaRuleId})`,
          category: "recovery",
          accountId: smartAccountId,
          step: "Step 7",
          ledger: pqTransferRes.ledger,
          sponsorMode: pqTransferRes.sponsorMode,
        });
        // Ledger-aware post-Step-7 refresh so Tour's final RPC balance never lags behind
        // Step 7's 0.50 USDC ML-DSA debit (or Step 5's 0.01 USDC x402 debit) vs Home.
        let finalSum = await refreshSummaryAfterTx(
          smartAccountId,
          pqTransferRes.ledger
        );
        const liveAcc = accountingRef.current;
        const expectedAfterStep7 =
          liveAcc.startUsdc !== null
            ? liveAcc.startUsdc +
              liveAcc.invoiceUsdc +
              liveAcc.priorYieldExitUsdc -
              liveAcc.swapUsdc -
              liveAcc.x402Usdc -
              0.5
            : null;
        if (
          expectedAfterStep7 !== null &&
          finalSum &&
          Math.abs(finalSum.balances.USDC.amount - expectedAfterStep7) >= 0.005
        ) {
          await new Promise((r) => setTimeout(r, 2000));
          const retrySum = await refreshSummary(smartAccountId);
          if (retrySum) finalSum = retrySum;
        }
        updateTourAccounting((prev) => ({
          ...prev,
          mldsaUsdc: 0.5,
          endUsdc: finalSum?.balances.USDC.amount ?? prev.endUsdc,
        }));

        patchStep(7, {
          status: "passed",
          substatus: "",
          summary: `${addPqTx ? `Registered ML-DSA-65 Rule #${mldsaRuleId}` : `Reused existing active ML-DSA-65 Rule #${mldsaRuleId}`} (sha256(pk)=${mldsaKeypair.keyHashHex.slice(0, 12)}...) and moved 0.50 Circle USDC verified via Protocol 30 CAP-87.`,
          txs: [
            ...(addPqTx
              ? [
                  {
                    label: `Register ML-DSA-65 Rule #${mldsaRuleId}`,
                    hash: addPqTx.hash,
                    explorerUrl: addPqTx.explorerUrl,
                  },
                ]
              : []),
            {
              label: "ML-DSA-65 USDC Transfer",
              hash: pqTransferRes.hash,
              explorerUrl: pqTransferRes.explorerUrl,
            },
          ],
          badges: [
            { label: "FIPS-204 ML-DSA-65 Verified", variant: "emerald" },
            { label: "3,309B Sig · 5,261B sigData · CAP-87", variant: "indigo" },
          ],
        });
        return true;
      }

      return false;
    } catch (err) {
      const cleanMsg = formatFriendlyTourError(err);
      patchStep(stepId, {
        status: "failed",
        substatus: "",
        error: cleanMsg,
      });
      setBannerError(`Step ${stepId} failed: ${cleanMsg}`);
      return false;
    } finally {
      setActiveStepId(null);
    }
  };

  const nextPendingStep =
    TOUR_STEPS.find((s) => steps[s.id].status !== "passed")?.id ?? null;

  const handleRunNext = async () => {
    if (nextPendingStep === null || runningAll || activeStepId !== null) return;
    await runStep(nextPendingStep);
  };

  const handleRunFullGoldenPath = async () => {
    if (runningAll || activeStepId !== null) return;
    setRunningAll(true);
    setBannerError(null);
    try {
      for (const def of TOUR_STEPS) {
        if (steps[def.id].status === "passed") continue;
        const ok = await runStep(def.id);
        if (!ok) break;
      }
    } finally {
      setRunningAll(false);
    }
  };

  const handleResetTour = () => {
    if (runningAll || activeStepId !== null) return;
    setSteps(emptySteps());
    updateTourAccounting(emptyAccounting());
    setBannerError(null);
    // Clear Step 2 checkpoints and run context so the next run creates a fresh invoice cleanly
    runCtxRef.current =
      activeAccount?.mode === "ed25519" && activeAccount.ownerSecret
        ? {
            smartAccountId: activeAccount.contractId,
            ownerSecret: activeAccount.ownerSecret,
            ownerPublicKey: activeAccount.ownerPublicKey,
          }
        : {};
  };

  const passedCount = TOUR_STEPS.filter((s) => steps[s.id].status === "passed").length;
  const progressPct = Math.round((passedCount / TOUR_STEPS.length) * 100);
  const isBusy = runningAll || activeStepId !== null;

  const activeTourAccountId =
    runCtxRef.current.smartAccountId ||
    (activeAccount?.mode === "ed25519" ? activeAccount.contractId : undefined);
  const activeUsdcBalance =
    summary && activeTourAccountId && summary.address === activeTourAccountId
      ? summary.balances.USDC.amount
      : null;

  const showAccount =
    activeTourAccountId &&
    !(hasActiveEd25519 && deployFreshForRun && steps[1].status !== "passed");
  const allPassed = passedCount === TOUR_STEPS.length;

  const expectedReconciledUsdc =
    tourAccounting.startUsdc !== null
      ? tourAccounting.startUsdc +
        tourAccounting.invoiceUsdc +
        tourAccounting.priorYieldExitUsdc -
        tourAccounting.swapUsdc -
        tourAccounting.x402Usdc -
        tourAccounting.mldsaUsdc
      : null;
  const liveEndUsdc = activeUsdcBalance ?? tourAccounting.endUsdc;
  const balanceDeltaUsdc =
    expectedReconciledUsdc !== null && liveEndUsdc !== null
      ? liveEndUsdc - expectedReconciledUsdc
      : null;
  const rpcBalanceMatches =
    balanceDeltaUsdc !== null && Math.abs(balanceDeltaUsdc) < 0.005;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Live tour"
        subtitle="Run all seven features on Stellar Testnet. Every step prints the transaction so you can check it."
      />

      {bannerError ? (
        <AlertBanner tone="error" title="Step stopped" onDismiss={() => setBannerError(null)}>
          {bannerError} You can retry the failed step once it's resolved.
        </AlertBanner>
      ) : null}

      <Card padding="lg">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[32px] leading-none font-semibold tracking-[-0.03em] tabular-nums text-ink">
            {passedCount}
            <span className="text-subtle"> / {TOUR_STEPS.length}</span>
            <span className="ml-2 text-sm font-medium tracking-normal text-subtle">verified</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              loading={runningAll}
              disabled={isBusy || allPassed}
              icon={allPassed ? <ShieldCheck className="h-4 w-4" /> : <FastForward className="h-4 w-4" />}
              onClick={handleRunFullGoldenPath}
            >
              {allPassed ? "All 7 Steps Verified" : "Run Full Golden Path"}
            </Button>
            {!allPassed ? (
              <Button
                variant="outline"
                loading={activeStepId !== null && !runningAll}
                disabled={isBusy || nextPendingStep === null}
                icon={<Play className="h-3.5 w-3.5" />}
                onClick={handleRunNext}
              >
                {`Run Step ${nextPendingStep}`}
              </Button>
            ) : null}
            {passedCount > 0 || bannerError ? (
              <Button
                variant="ghost"
                disabled={isBusy}
                icon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={handleResetTour}
              >
                Reset
              </Button>
            ) : null}
          </div>
        </div>

        <div
          className="mt-5 flex gap-1"
          role="progressbar"
          aria-label="Tour progress"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          {TOUR_STEPS.map((def) => (
            <span
              key={def.id}
              className={cx(
                "h-1.5 flex-1 rounded-full transition-colors duration-500",
                steps[def.id].status === "passed"
                  ? "bg-ok"
                  : steps[def.id].status === "running"
                    ? "animate-pulse bg-accent"
                    : steps[def.id].status === "failed"
                      ? "bg-bad"
                      : "bg-line"
              )}
            />
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-[13px] text-subtle">
          <label className="flex items-start gap-2 select-none">
            <input
              type="checkbox"
              checked={hasActiveEd25519 ? deployFreshForRun : true}
              disabled={!hasActiveEd25519 || isBusy || steps[1].status === "passed"}
              onChange={(e) => setDeployFreshForRun(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 rounded"
            />
            <span>
              <span className="font-medium text-ink">
                {hasActiveEd25519
                  ? "Create a fresh account instead of reusing the connected account"
                  : activeAccount?.mode === "passkey"
                    ? "Create a fresh automated test account for this tour"
                    : activeAccount?.mode === "inspect"
                      ? "Create a fresh signing account for this tour"
                      : "Create a fresh account for this tour (no account connected)"}
              </span>
              <span className="block text-xs text-subtle">
                {hasActiveEd25519
                  ? deployFreshForRun
                    ? "New account will be created and added to your saved accounts."
                    : `Reusing your connected Ed25519 account${activeUsdcBalance !== null ? ` (${activeUsdcBalance.toFixed(2)} USDC)` : ""}; tops up if below 12 USDC.`
                  : activeAccount?.mode === "passkey"
                    ? `Your Passkey account (${truncateMiddle(activeAccount.contractId, 4, 4)}) stays saved; the automated tour deploys a temporary Ed25519 account with 15 USDC so you aren't prompted 14 times.`
                    : activeAccount?.mode === "inspect"
                      ? `Connected account (${truncateMiddle(activeAccount.contractId, 4, 4)}) is view-only and stays saved; Step 1 deploys a signing account with 15 USDC.`
                      : "Step 1 deploys a gasless 0-XLM Smart Account and funds it with 15 USDC."}
              </span>
            </span>
          </label>
          {showAccount ? (
            <AddressPill
              address={activeTourAccountId}
              label="Account"
              explorerUrl={accountExplorerUrl(activeTourAccountId)}
            />
          ) : null}
        </div>

        <Expander open={allPassed}>
          <div className="mt-4 space-y-2 rounded-xl bg-ok-soft px-4 py-3 text-[13px] text-ink">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex items-center gap-2 font-medium">
                <ShieldCheck className="h-4 w-4 text-ok" />
                All seven proofs passed live on Stellar Testnet.
              </span>
              <Link to="/proof" className="link">
                See the proof manifest
              </Link>
            </div>
            {tourAccounting.startUsdc !== null && expectedReconciledUsdc !== null ? (
              <p className="mono-num border-t border-line/50 pt-2 text-xs leading-relaxed text-muted">
                Start {tourAccounting.startUsdc.toFixed(2)} + Invoice{" "}
                {tourAccounting.invoiceUsdc.toFixed(2)}
                {Math.abs(tourAccounting.priorYieldExitUsdc) >= 0.005
                  ? ` ${tourAccounting.priorYieldExitUsdc > 0 ? "+" : "−"} Prior XOXNO exit ${Math.abs(tourAccounting.priorYieldExitUsdc).toFixed(2)}`
                  : ""}{" "}
                − Swap {tourAccounting.swapUsdc.toFixed(2)} − x402{" "}
                {tourAccounting.x402Usdc.toFixed(2)} − ML-DSA{" "}
                {tourAccounting.mldsaUsdc.toFixed(2)} ={" "}
                <strong className="font-semibold text-ink">
                  {expectedReconciledUsdc.toFixed(2)} USDC
                </strong>
                {liveEndUsdc !== null
                  ? rpcBalanceMatches
                    ? ` (matches live RPC balance: ${liveEndUsdc.toFixed(2)} USDC)`
                    : ` (live RPC balance: ${liveEndUsdc.toFixed(2)} USDC · delta ${balanceDeltaUsdc !== null && balanceDeltaUsdc > 0 ? "+" : ""}${balanceDeltaUsdc?.toFixed(2)} USDC)`
                  : ""}
              </p>
            ) : null}
          </div>
        </Expander>
      </Card>

      <Card padding="lg">
        <ol>
          {TOUR_STEPS.map((def, index) => {
            const st = steps[def.id];
            const running = st.status === "running";
            const canRunIndividual =
              !isBusy &&
              (def.id === 1 ||
                (def.id === 6
                  ? Boolean(runCtxRef.current.agentSecret || activeAccount?.agentSession?.secret)
                  : Boolean(activeTourAccountId)));
            const last = index === TOUR_STEPS.length - 1;

            return (
              <li key={def.id} className="relative flex gap-4">
                {!last ? (
                  <span
                    aria-hidden="true"
                    className={cx(
                      "absolute top-9 bottom-1 left-[15px] w-px transition-colors duration-500",
                      st.status === "passed" ? "bg-ok" : "bg-line"
                    )}
                  />
                ) : null}
                <span
                  className={cx(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold transition-colors duration-300",
                    st.status === "passed"
                      ? "bg-ok-soft text-ok"
                      : st.status === "failed"
                        ? "bg-bad-soft text-bad"
                        : running
                          ? "bg-accent-soft text-accent"
                          : def.id === nextPendingStep
                            ? "bg-primary text-white"
                            : "bg-sunken text-subtle"
                  )}
                >
                  {st.status === "passed" ? (
                    <Check className="h-4 w-4 animate-pop" />
                  ) : st.status === "failed" ? (
                    <X className="h-4 w-4" />
                  ) : running ? (
                    <Spinner size="sm" />
                  ) : (
                    def.id
                  )}
                </span>

                <div className={cx("min-w-0 flex-1", !last && "pb-7")}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="pt-1 text-sm font-semibold text-ink">{def.title}</h3>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-subtle">
                        {def.id === 1
                          ? running || st.status === "passed"
                            ? "A fee-free account holding test USDC."
                            : hasActiveEd25519 && !deployFreshForRun
                            ? "Reuse the connected account and check its live USDC balance."
                            : "Create a fee-free account and fund it with 15 test USDC."
                          : def.plainSummary}
                      </p>
                    </div>
                    {st.status !== "passed" && !running ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canRunIndividual}
                        onClick={() => void runStep(def.id)}
                      >
                        {st.status === "failed" ? "Retry" : "Run"}
                      </Button>
                    ) : null}
                  </div>

                  <Expander open={running && Boolean(st.substatus)}>
                    <p role="status" className="mt-2.5 rounded-lg bg-accent-soft px-3 py-2 text-xs text-ink">
                      {st.substatus}
                    </p>
                  </Expander>

                  {st.status === "failed" && st.error ? (
                    <p role="alert" className="mt-2.5 animate-rise rounded-lg bg-bad-soft px-3 py-2 text-xs break-words text-bad">
                      {st.error}
                    </p>
                  ) : null}

                  <Expander open={st.status === "passed"}>
                    {st.status === "passed" ? (
                      <div className="mt-3 space-y-2.5 rounded-xl bg-sunken p-3.5">
                        <p className="text-xs leading-relaxed text-muted">{st.summary}</p>
                        {st.badges.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {st.badges.map((b) => (
                              <StatusBadge key={b.label} variant={b.variant} dot>
                                {b.label}
                              </StatusBadge>
                            ))}
                          </div>
                        ) : null}
                        {st.addresses && st.addresses.length > 0 ? (
                          <div className="flex flex-wrap gap-2">
                            {st.addresses.map((a) => (
                              <AddressPill
                                key={a.address}
                                label={a.label}
                                address={a.address}
                                explorerUrl={a.explorerUrl}
                                className="bg-surface"
                              />
                            ))}
                          </div>
                        ) : null}
                        {st.txs.length > 0 ? (
                          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                            {st.txs.map((t) => (
                              <TxHashLink
                                key={t.hash}
                                label={t.label}
                                hash={t.hash}
                                explorerUrl={t.explorerUrl}
                                compact
                              />
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </Expander>
                </div>
              </li>
            );
          })}
        </ol>
      </Card>
    </div>
  );
}

export default TourPage;
