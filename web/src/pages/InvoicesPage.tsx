import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import QRCode from "qrcode";
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  Send,
} from "lucide-react";
import {
  fetchInvoices,
  payInvoiceFaucet,
  type FaucetPayInvoiceResponse,
  type InvoiceRecord,
  type InvoicesResponseData,
} from "../lib/api";
import {
  buildInvoiceCancelCall,
  buildInvoiceCreateCall,
  buildInvoiceReconcileCall,
  contractExplorerUrl,
  toStroops,
} from "../lib/stellar";
import {
  classifyInvoiceLoadCompleteness,
  formatFixedPointDecimal,
  isSameAccount,
  resolveInvoiceReconcileArgs,
  selectInvoiceDisplayEvent,
  shouldApplyScopedResponse,
} from "../lib/pageGuards";
import { useMeridian } from "../context/MeridianContext";
import {
  ActionToast,
  AddressPill,
  AlertBanner,
  Button,
  Card,
  DetailRow,
  EmptyState,
  Expander,
  PageHeader,
  Segmented,
  Skeleton,
  SkeletonRows,
  SmartAccountRequiredBanner,
  Spinner,
  TxHashLink,
  cx,
  useCopy,
  type ActionNotice,
} from "../components/UiPrimitives";

const AMOUNT_PRESETS = ["0.25", "1.00", "2.50", "5.00"] as const;

type Filter = "all" | "open" | "ready" | "paid";

function formatInvoiceAmountDisplay(formatted: string | undefined): string {
  const num = Number(formatted ?? "0");
  if (!Number.isFinite(num) || num <= 0) return "0.00";
  if (num < 0.01) {
    // Preserve up to 7 decimals for sub-cent invoices (min 4dp) so tiny amounts never round to 0.00
    const trimmed = num.toFixed(7).replace(/0+$/, "");
    const dec = trimmed.split(".")[1] ?? "";
    return dec.length < 4 ? num.toFixed(4) : trimmed;
  }
  const fixed2 = num.toFixed(2);
  if (Math.abs(num - Number(fixed2)) < 1e-7) return fixed2;
  return num.toFixed(7).replace(/0+$/, "");
}

function InvoiceQrCode({ uri, invoiceId }: { uri: string; invoiceId: string }) {
  const [dataUrl, setDataUrl] = useState<string>("");
  const [qrError, setQrError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(uri, {
      width: 176,
      margin: 1,
      errorCorrectionLevel: "M",
      color: {
        dark: "#0F172A",
        light: "#FFFFFF",
      },
    })
      .then((url) => {
        if (active) {
          setDataUrl(url);
          setQrError(null);
        }
      })
      .catch(() => {
        if (active) {
          setQrError("Unable to render QR");
        }
      });
    return () => {
      active = false;
    };
  }, [uri]);

  return (
    <div data-force-light="true" className="w-fit rounded-2xl border border-line bg-white p-2">
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={`SEP-7 payment QR code for invoice #${invoiceId}`}
          className="h-40 w-40 animate-fade rounded-lg object-contain"
        />
      ) : qrError ? (
        <div className="flex h-40 w-40 flex-col items-center justify-center gap-1 text-center text-xs text-slate-500">
          <QrCode className="h-6 w-6" />
          <span>{qrError}</span>
        </div>
      ) : (
        <Skeleton className="h-40 w-40 rounded-lg" />
      )}
    </div>
  );
}

function invoiceState(invoice: InvoiceRecord, paymentSent: boolean) {
  if (invoice.reconciledOnChain || invoice.status === "Paid") {
    return { label: "Paid", tone: "bg-ok-soft text-ok", Icon: Check };
  }
  if (invoice.status === "Cancelled") {
    return { label: "Cancelled", tone: "bg-sunken text-subtle", Icon: Ban };
  }
  if (invoice.reconciliationState === "ready_to_reconcile") {
    return { label: "Payment received, ready to reconcile", tone: "bg-warn-soft text-warn", Icon: Radio };
  }
  if (paymentSent) {
    return { label: "Payment sent, confirming", tone: "bg-warn-soft text-warn", Icon: Radio };
  }
  if (invoice.reconciliationState === "underpaid_detected") {
    return { label: "Partly paid", tone: "bg-warn-soft text-warn", Icon: Radio };
  }
  return { label: "Waiting for payment", tone: "bg-accent-soft text-accent", Icon: Clock };
}

export function InvoicesPage() {
  const {
    contracts,
    activeAccount,
    canSign,
    accountActionBusy,
    createFreshAccount,
    executeSmartAccountCall,
    recordSessionTx,
    refreshSummary,
  } = useMeridian();

  const [invoicesData, setInvoicesData] = useState<InvoicesResponseData | null>(
    null
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create invoice form state (empty by default with clean placeholders)
  const [label, setLabel] = useState<string>("");
  const [expectedAmount, setExpectedAmount] = useState<string>("");
  const [memoNote, setMemoNote] = useState<string>("");
  const [creating, setCreating] = useState<boolean>(false);
  const [syncingNewInvoiceId, setSyncingNewInvoiceId] = useState<string | null>(
    null
  );

  // Per-invoice live action states
  const [payingInvoiceId, setPayingInvoiceId] = useState<string | null>(null);
  const [pollingInvoiceId, setPollingInvoiceId] = useState<string | null>(null);
  const [reconcilingInvoiceId, setReconcilingInvoiceId] = useState<
    string | null
  >(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancellingInvoiceId, setCancellingInvoiceId] = useState<string | null>(
    null
  );
  const { copied, copy } = useCopy();
  const [formOpen, setFormOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [remotePayments, setRemotePayments] = useState<
    Record<string, FaucetPayInvoiceResponse>
  >({});

  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const pollAbortRef = useRef<boolean>(false);
  const activeAccountIdRef = useRef<string | null>(activeAccount?.contractId ?? null);
  activeAccountIdRef.current = activeAccount?.contractId ?? null;
  const loadReqSeqRef = useRef<number>(0);
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  useEffect(() => {
    return () => {
      pollAbortRef.current = true;
    };
  }, []);

  // Clear cross-account banners, form inputs & payment helpers on account change
  useEffect(() => {
    loadReqSeqRef.current += 1;
    pollAbortRef.current = true;
    setInvoicesData(null);
    setLoadError(null);
    setLoading(false);
    setExpandedId(null);
    setConfirmCancelId(null);
    setFilter("all");
    setCreating(false);
    setPayingInvoiceId(null);
    setPollingInvoiceId(null);
    setReconcilingInvoiceId(null);
    setCancellingInvoiceId(null);
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      setRemotePayments({});
      setSyncingNewInvoiceId(null);
      setExpectedAmount("");
      setLabel("");
      setMemoNote("");
      setFormOpen(false);
      noticeAccountRef.current = currId;
    }
  }, [activeAccount?.contractId]);

  const loadInvoices = useCallback(
    async (ownerOverride?: string, silent = false) => {
      const targetOwner =
        ownerOverride ?? activeAccountIdRef.current ?? activeAccount?.contractId;
      const reqSeq = ++loadReqSeqRef.current;

      if (!targetOwner) {
        if (!activeAccountIdRef.current) {
          setInvoicesData(null);
          setLoadError(null);
          setLoading(false);
        }
        return null;
      }

      if (isSameAccount(targetOwner, activeAccountIdRef.current)) {
        if (!silent) setLoading(true);
        setLoadError(null);
      }

      try {
        const res = await fetchInvoices(targetOwner);
        if (
          !shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: loadReqSeqRef.current,
            targetAccountId: targetOwner,
            activeAccountId: activeAccountIdRef.current,
          })
        ) {
          return null;
        }
        setInvoicesData(res.data);
        return res.data;
      } catch (err) {
        if (
          shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: loadReqSeqRef.current,
            targetAccountId: targetOwner,
            activeAccountId: activeAccountIdRef.current,
          })
        ) {
          const msg =
            err instanceof Error
              ? err.message
              : "Failed to load on-chain invoices";
          setLoadError(msg);
        }
        return null;
      } finally {
        if (
          !silent &&
          shouldApplyScopedResponse({
            requestSeq: reqSeq,
            latestSeq: loadReqSeqRef.current,
            targetAccountId: targetOwner,
            activeAccountId: activeAccountIdRef.current,
          })
        ) {
          setLoading(false);
        }
      }
    },
    [activeAccount?.contractId]
  );

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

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

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !canSign) return;

    const trimmedLabel = label.trim();
    const trimmedMemo = memoNote.trim();
    if (!trimmedLabel) {
      setNotice({
        tone: "error",
        title: "Invoice label is required",
        message: "Enter a short client or milestone label (up to 64 characters).",
      });
      return;
    }

    let stroops: bigint;
    try {
      stroops = toStroops(expectedAmount, 7);
      if (stroops <= 0n) throw new Error("Expected amount must be greater than 0");
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invalid USDC amount",
        message:
          err instanceof Error ? err.message : "Enter a valid decimal USDC amount.",
      });
      return;
    }

    const targetAccountId = activeAccount.contractId;
    setCreating(true);
    setNotice(null);
    const previousCount = invoicesData?.totalInvoices ?? 0;
    try {
      const call = buildInvoiceCreateCall({
        owner: targetAccountId,
        label: trimmedLabel,
        expectedAmountStroops: stroops,
        memoNote: trimmedMemo,
        contracts,
      });
      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        txLabel: `Create CAP-84 Invoice "${trimmedLabel}" (${expectedAmount} USDC)`,
        txCategory: "invoice",
        skipSummaryRefresh: true,
      });

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

      const createdId =
        typeof res.returnValue === "bigint" || typeof res.returnValue === "number"
          ? String(res.returnValue)
          : typeof res.returnValue === "string" && /^\d+$/.test(res.returnValue)
            ? res.returnValue
            : null;

      setNotice({
        tone: "success",
        title: createdId
          ? `On-chain CAP-84 Invoice #${createdId} created`
          : "On-chain CAP-84 Invoice created",
        message:
          "Allocated a unique Protocol 30 W... muxed contract address and SEP-7 payment URI gaslessly via relayer.",
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });

      setLabel("");
      setExpectedAmount("");
      setMemoNote("");
      setCreating(false);
      setFormOpen(false);
      setFilter("all");
      setExpandedId(createdId);
      setSyncingNewInvoiceId(createdId ?? "new");
      pollAbortRef.current = false;
      try {
        const loaded = await loadInvoices(targetAccountId, true);
        const isSynced = (data: InvoicesResponseData | null) =>
          Boolean(
            data &&
              (createdId
                ? data.invoices.some((i) => i.id === createdId)
                : data.totalInvoices > previousCount)
          );

        if (
          !isSynced(loaded) &&
          isSameAccount(targetAccountId, activeAccountIdRef.current)
        ) {
          for (let attempt = 1; attempt <= 8; attempt += 1) {
            if (
              pollAbortRef.current ||
              !isSameAccount(targetAccountId, activeAccountIdRef.current)
            ) {
              break;
            }
            await new Promise((r) => setTimeout(r, 1500));
            if (
              pollAbortRef.current ||
              !isSameAccount(targetAccountId, activeAccountIdRef.current)
            ) {
              break;
            }
            const retry = await loadInvoices(targetAccountId, true);
            if (isSynced(retry)) break;
          }
        }
      } finally {
        if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
          setSyncingNewInvoiceId(null);
        }
      }
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: "Invoice creation failed",
          message:
            err instanceof Error
              ? err.message
              : "Could not submit InvoiceRouter.create_invoice.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setCreating(false);
      }
    }
  };

  const pollForMuxedEvent = async (ownerId: string, invoiceId: string) => {
    pollAbortRef.current = false;
    if (isSameAccount(ownerId, activeAccountIdRef.current)) {
      setPollingInvoiceId(invoiceId);
    }
    try {
      // Public soroban-testnet RPC replicas can lag getTransaction by 1-2 ledgers (~2-4s)
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        if (
          pollAbortRef.current ||
          !isSameAccount(ownerId, activeAccountIdRef.current)
        ) {
          break;
        }
        const fresh = await loadInvoices(ownerId, true);
        if (!isSameAccount(ownerId, activeAccountIdRef.current)) break;
        const match = fresh?.invoices.find((inv) => inv.id === invoiceId);
        if (match && (match.readyForReconciliation || match.reconciledOnChain)) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } finally {
      if (isSameAccount(ownerId, activeAccountIdRef.current)) {
        setPollingInvoiceId(null);
      }
    }
  };

  const handleSimulateRemoteClientPayment = async (invoice: InvoiceRecord) => {
    if (!activeAccount) return;
    const targetAccountId = activeAccount.contractId;
    setPayingInvoiceId(invoice.id);
    setNotice(null);

    try {
      const amountStr = formatFixedPointDecimal(
        invoice.expectedAmountFormatted,
        invoice.expectedAmountRaw,
        7
      );
      const idempotencyKey = `inv-${invoice.id}-${invoice.expectedAmountRaw}`;
      const res = await payInvoiceFaucet(
        invoice.muxedAddress,
        amountStr,
        idempotencyKey
      );
      recordSessionTx({
        hash: res.transferTxHash,
        explorerUrl: res.explorerUrl,
        label: `Remote Testnet Client Paid Invoice #${invoice.id} (${res.amountUsdc} USDC -> W...)`,
        category: "invoice",
        accountId: targetAccountId,
        ledger: res.ledger,
      });

      void refreshSummary(targetAccountId);

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

      setRemotePayments((prev) => ({ ...prev, [invoice.id]: res }));
      setNotice({
        tone: "info",
        title: `Real Testnet Client Payment Sent to Invoice #${invoice.id}`,
        message: `Disclosed Testnet remote client payer (${res.clientPublicKey.slice(0, 8)}...) transferred ${res.amountUsdc} Circle Testnet USDC directly to ${invoice.muxedAddress.slice(0, 10)}.... Auto-scanning RPC getEvents for to_muxed_id=${invoice.id}.`,
        txHash: res.transferTxHash,
        explorerUrl: res.explorerUrl,
      });

      await pollForMuxedEvent(targetAccountId, invoice.id);
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: `Remote client payment failed for Invoice #${invoice.id}`,
          message:
            err instanceof Error
              ? err.message
              : "POST /api/faucet/pay-invoice returned an error.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setPayingInvoiceId(null);
      }
    }
  };

  const handleReconcile = async (invoice: InvoiceRecord) => {
    const reconcileArgs = resolveInvoiceReconcileArgs(invoice);
    if (!activeAccount || !canSign || !reconcileArgs) return;
    const targetAccountId = activeAccount.contractId;
    const displayEvent = selectInvoiceDisplayEvent(invoice);
    setReconcilingInvoiceId(invoice.id);
    setNotice(null);

    try {
      const call = buildInvoiceReconcileCall({
        owner: reconcileArgs.owner,
        invoiceId: reconcileArgs.invoiceId,
        payer: reconcileArgs.payer,
        paidAmountStroops: reconcileArgs.paidAmountRaw,
        txHashHex: reconcileArgs.txHashRef,
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        txLabel: `Reconcile CAP-84 Invoice #${invoice.id} On-Chain`,
        txCategory: "invoice",
      });

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

      const reconciledAmountLabel =
        displayEvent?.amountFormatted ?? invoice.expectedAmountFormatted;
      setNotice({
        tone: "success",
        title: `Invoice #${invoice.id} Reconciled & Marked Paid On-Chain`,
        message: `Recorded owner-attested settlement for ${reconciledAmountLabel} ${displayEvent?.assetSymbol ?? invoice.assetSymbol} via InvoiceRouter.record_muxed_settlement (verified against live RPC getEvents; replay-protected by tx hash #5010).`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });

      const loaded = await loadInvoices(targetAccountId);
      const updatedInv = loaded?.invoices.find((i) => i.id === invoice.id);
      if (
        !updatedInv?.reconciledOnChain &&
        isSameAccount(targetAccountId, activeAccountIdRef.current)
      ) {
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          await new Promise((r) => setTimeout(r, 1500));
          if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) break;
          const retry = await loadInvoices(targetAccountId, true);
          if (retry?.invoices.find((i) => i.id === invoice.id)?.reconciledOnChain) break;
        }
      }
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: `Reconciliation failed for Invoice #${invoice.id}`,
          message:
            err instanceof Error
              ? err.message
              : "Could not execute InvoiceRouter.record_muxed_settlement.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setReconcilingInvoiceId(null);
      }
    }
  };

  const handleCancelInvoice = async (invoice: InvoiceRecord) => {
    if (!activeAccount || !canSign || invoice.status !== "Open") return;
    const targetAccountId = activeAccount.contractId;
    setCancellingInvoiceId(invoice.id);
    setNotice(null);

    try {
      const call = buildInvoiceCancelCall({
        owner: targetAccountId,
        invoiceId: invoice.id,
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        txLabel: `Cancel CAP-84 Invoice #${invoice.id}`,
        txCategory: "invoice",
        skipSummaryRefresh: true,
      });

      if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        return;
      }

      setConfirmCancelId(null);
      setNotice({
        tone: "success",
        title: `Invoice #${invoice.id} cancelled on-chain`,
        message: `InvoiceRouter.cancel_invoice marked "${invoice.label}" as Cancelled.`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });

      const loaded = await loadInvoices(targetAccountId);
      const updatedInv = loaded?.invoices.find((i) => i.id === invoice.id);
      if (
        updatedInv?.status !== "Cancelled" &&
        isSameAccount(targetAccountId, activeAccountIdRef.current)
      ) {
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          await new Promise((r) => setTimeout(r, 1500));
          if (!isSameAccount(targetAccountId, activeAccountIdRef.current)) break;
          const retry = await loadInvoices(targetAccountId, true);
          if (retry?.invoices.find((i) => i.id === invoice.id)?.status === "Cancelled") break;
        }
      }
    } catch (err) {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setNotice({
          tone: "error",
          title: `Couldn't cancel Invoice #${invoice.id}`,
          message:
            err instanceof Error
              ? err.message
              : "Could not execute InvoiceRouter.cancel_invoice.",
        });
      }
    } finally {
      if (isSameAccount(targetAccountId, activeAccountIdRef.current)) {
        setCancellingInvoiceId(null);
      }
    }
  };

  const sortedInvoices = [...(invoicesData?.invoices ?? [])].sort(
    (a, b) => Number(b.id) - Number(a.id)
  );

  const isPaid = (i: InvoiceRecord) => i.reconciledOnChain || i.status === "Paid";
  const isReady = (i: InvoiceRecord) =>
    i.status === "Open" && !isPaid(i) && Boolean(i.readyForReconciliation);
  const isOpen = (i: InvoiceRecord) => i.status === "Open" && !isReady(i) && !isPaid(i);
  const matches: Record<Filter, (i: InvoiceRecord) => boolean> = {
    all: () => true,
    open: isOpen,
    ready: isReady,
    paid: isPaid,
  };
  const visible = sortedInvoices.filter(matches[filter]);
  const count = (f: Filter) => (invoicesData ? sortedInvoices.filter(matches[f]).length : null);

  const completeness = classifyInvoiceLoadCompleteness(invoicesData);
  const firstLoad = Boolean(activeAccount) && !invoicesData && !loadError;
  const showForm = formOpen || (canSign && Boolean(invoicesData) && sortedInvoices.length === 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Receive"
        subtitle="Request USDC with a unique CAP-84 MuxedContract (W...) invoice address and QR code."
        actions={
          activeAccount ? (
            <>
              <Button
                variant="outline"
                size="sm"
                loading={loading}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={() => void loadInvoices()}
              >
                Check payments
              </Button>
              {canSign && sortedInvoices.length > 0 ? (
                <Button
                  size="sm"
                  aria-expanded={formOpen}
                  icon={
                    <Plus className={cx("h-3.5 w-3.5 transition-transform duration-300", formOpen && "rotate-45")} />
                  }
                  onClick={() => setFormOpen((v) => !v)}
                >
                  {formOpen ? "Close" : "New invoice"}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="invoices"
          onCreateAndFund={handleCreateAndFund}
          busy={accountActionBusy}
          readOnlyMode={activeAccount?.mode === "inspect"}
        />
      ) : null}

      <ActionToast notice={notice} onDismiss={() => setNotice(null)} />

      {loadError ? (
        <AlertBanner
          tone="error"
          title="Couldn't load invoices"
          action={
            <Button variant="outline" size="sm" onClick={() => void loadInvoices()}>
              Try again
            </Button>
          }
        >
          {loadError}
        </AlertBanner>
      ) : null}

      {completeness.partialInvoiceRead && completeness.partialBannerTitle ? (
        <AlertBanner
          tone="warning"
          title={completeness.partialBannerTitle}
          action={
            <Button variant="outline" size="sm" onClick={() => void loadInvoices()}>
              Retry
            </Button>
          }
        >
          {completeness.partialBannerMessage}
        </AlertBanner>
      ) : null}

      {completeness.scanBannerTitle && completeness.scanBannerMessage ? (
        <AlertBanner
          tone="warning"
          title={completeness.scanBannerTitle}
          action={
            <Button variant="outline" size="sm" onClick={() => void loadInvoices()}>
              Retry
            </Button>
          }
        >
          {completeness.scanBannerMessage}
        </AlertBanner>
      ) : null}

      <Expander open={showForm}>
        <Card title="New invoice">
          <form onSubmit={handleCreateInvoice} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
              <div className="min-w-0 sm:col-span-3">
                <label htmlFor="invoice-amount" className="field-label">
                  Amount (USDC)
                </label>
                <input
                  id="invoice-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  value={expectedAmount}
                  onChange={(e) => setExpectedAmount(e.target.value)}
                  placeholder="e.g. 1.00"
                  className="field mono-num"
                />
              </div>
              <div className="min-w-0 sm:col-span-5">
                <label htmlFor="invoice-label" className="field-label">
                  What is it for?
                </label>
                <input
                  id="invoice-label"
                  type="text"
                  maxLength={64}
                  required
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="e.g. Design milestone"
                  className="field"
                />
              </div>
              <div className="min-w-0 sm:col-span-4">
                <label htmlFor="invoice-memo" className="field-label">
                  Reference <span className="font-normal text-subtle">(optional)</span>
                </label>
                <input
                  id="invoice-memo"
                  type="text"
                  maxLength={128}
                  value={memoNote}
                  onChange={(e) => setMemoNote(e.target.value)}
                  placeholder="e.g. INV-001"
                  className="field"
                />
              </div>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap gap-1.5">
                {AMOUNT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setExpectedAmount(preset)}
                    className={cx(
                      "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors",
                      expectedAmount === preset
                        ? "bg-accent-soft text-accent"
                        : "bg-sunken text-muted hover:text-ink"
                    )}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <Button type="submit" loading={creating} disabled={!canSign}>
                Create invoice
              </Button>
            </div>
          </form>
        </Card>
      </Expander>

      {!activeAccount ? (
        <Card>
          <EmptyState
            icon={<QrCode className="h-5 w-5" />}
            title="No account connected"
            description="Create a test account to send your first invoice."
          />
        </Card>
      ) : (
        <div className="space-y-3">
          <Segmented
            ariaLabel="Filter invoices"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All", count: count("all") },
              { value: "open", label: "Open", count: count("open") },
              { value: "ready", label: "Ready", count: count("ready") },
              { value: "paid", label: "Paid", count: count("paid") },
            ]}
          />

          <Card padding="none">
            {syncingNewInvoiceId ? (
              <div role="status" className="flex items-center gap-3 border-b border-line px-5 py-4">
                <Skeleton className="h-9 w-9 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-2/5" />
                  <p className="text-xs text-subtle">
                    Adding invoice{syncingNewInvoiceId !== "new" ? ` #${syncingNewInvoiceId}` : ""}…
                  </p>
                </div>
                <Skeleton className="h-4 w-20" />
              </div>
            ) : null}

            {firstLoad ? (
              <SkeletonRows rows={3} label="Loading invoices" className="px-5" />
            ) : visible.length === 0 ? (
              syncingNewInvoiceId ? null : (
                <EmptyState
                  icon={<QrCode className="h-5 w-5" />}
                  title={sortedInvoices.length === 0 ? "No invoices yet" : "Nothing here"}
                  description={
                    sortedInvoices.length === 0
                      ? "Invoices you create show up here with their QR code."
                      : "No invoices match this filter."
                  }
                />
              )
            ) : (
              <ul key={filter} className="stagger divide-y divide-line">
                {visible.map((inv) => {
                  const isPolling = pollingInvoiceId === inv.id;
                  const isPaying = payingInvoiceId === inv.id;
                  const isReconciling = reconcilingInvoiceId === inv.id;
                  const isCancelling = cancellingInvoiceId === inv.id;
                  const confirmingCancel = confirmCancelId === inv.id;
                  const remotePayment = remotePayments[inv.id];
                  const state = invoiceState(inv, Boolean(remotePayment));
                  const expanded = expandedId === inv.id;
                  const displayEvent = selectInvoiceDisplayEvent(inv);
                  const detected = inv.readyForReconciliation || Boolean(displayEvent);
                  const paymentLedger = inv.reconciledOnChain
                    ? (inv.paymentLedger ?? displayEvent?.ledger ?? null)
                    : (displayEvent?.ledger ?? inv.paymentLedger ?? null);
                  const canReconcileNow =
                    inv.status === "Open" &&
                    inv.readyForReconciliation &&
                    Boolean(resolveInvoiceReconcileArgs(inv));

                  return (
                    <li key={inv.id}>
                      <div className="flex items-center gap-2 transition-colors hover:bg-sunken/60">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => {
                            if (expanded) setConfirmCancelId(null);
                            setExpandedId(expanded ? null : inv.id);
                          }}
                          className={cx(
                            "flex min-w-0 flex-1 items-center gap-3 py-3.5 pl-5 text-left",
                            canReconcileNow ? "pr-2" : "pr-4"
                          )}
                        >
                          <span className={cx("flex h-9 w-9 shrink-0 items-center justify-center rounded-full", state.tone)}>
                            {isPolling || isPaying || isReconciling || isCancelling ? (
                              <Spinner size="sm" />
                            ) : (
                              <state.Icon className="h-4 w-4" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-ink">{inv.label}</span>
                            <span className="block truncate text-xs text-subtle">
                              #{inv.id} · {state.label}
                            </span>
                          </span>
                          <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">
                            {formatInvoiceAmountDisplay(inv.expectedAmountFormatted)}
                            <span className="ml-1 font-normal text-subtle">{inv.assetSymbol}</span>
                          </span>
                          <ChevronDown
                            aria-hidden="true"
                            className={cx(
                              "ml-1 h-4 w-4 shrink-0 text-subtle transition-transform duration-300",
                              expanded && "rotate-180"
                            )}
                          />
                        </button>
                        {canReconcileNow ? (
                          <div className="shrink-0 pr-4">
                            <Button
                              variant="emerald"
                              size="sm"
                              loading={isReconciling}
                              disabled={!canSign || isCancelling}
                              onClick={() => void handleReconcile(inv)}
                            >
                              Reconcile
                            </Button>
                          </div>
                        ) : null}
                      </div>

                      <Expander open={expanded}>
                        {expanded ? (
                          <div className="flex flex-col gap-5 px-5 pt-1 pb-5 sm:flex-row">
                            {inv.status === "Open" && !inv.reconciledOnChain ? (
                              <div className="flex flex-col items-center gap-2 sm:items-start">
                                <InvoiceQrCode uri={inv.sep7Uri || inv.muxedAddress} invoiceId={inv.id} />
                                {inv.sep7Uri ? (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    fullWidth
                                    icon={
                                      copied === inv.id ? (
                                        <Check className="h-3.5 w-3.5 animate-pop text-ok" />
                                      ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                      )
                                    }
                                    onClick={() => void copy(inv.sep7Uri!, inv.id)}
                                  >
                                    {copied === inv.id ? "Copied" : "Copy payment link"}
                                  </Button>
                                ) : null}
                              </div>
                            ) : (
                              <div className="flex w-full shrink-0 flex-col items-center justify-center rounded-xl border border-line bg-sunken px-4 py-5 text-center sm:w-[152px]">
                                {inv.status === "Cancelled" ? (
                                  <>
                                    <Ban className="h-6 w-6 text-subtle" />
                                    <p className="mt-2 text-xs font-medium text-ink">Invoice cancelled</p>
                                    <p className="mt-1 text-[11px] leading-snug text-subtle">
                                      QR code and payment link disabled.
                                    </p>
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2 className="h-6 w-6 text-ok" />
                                    <p className="mt-2 text-xs font-medium text-ink">Invoice paid</p>
                                    <p className="mt-1 text-[11px] leading-snug text-subtle">
                                      Reconciled on-chain; payment link closed.
                                    </p>
                                  </>
                                )}
                              </div>
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="divide-y divide-line">
                                <DetailRow label="Pay to">
                                  <AddressPill address={inv.muxedAddress} prefixChars={8} suffixChars={6} />
                                </DetailRow>
                                {inv.memoNote ? <DetailRow label="Reference">{inv.memoNote}</DetailRow> : null}
                                {inv.reconciledOnChain && inv.receipt ? (
                                  <>
                                    <DetailRow label="Received">
                                      <span className="tabular-nums">
                                        {inv.receipt.amountFormatted} {inv.assetSymbol}
                                      </span>
                                    </DetailRow>
                                    <DetailRow label="Paid by">
                                      <AddressPill address={inv.receipt.payer} />
                                    </DetailRow>
                                    <DetailRow label="Payment">
                                      {inv.receipt.txRef ? (
                                        <TxHashLink
                                          hash={inv.receipt.txRef}
                                          explorerUrl={inv.receipt.txRefExplorerUrl ?? undefined}
                                        />
                                      ) : displayEvent ? (
                                        <TxHashLink
                                          hash={displayEvent.txHash}
                                          explorerUrl={displayEvent.explorerUrl}
                                        />
                                      ) : (
                                        "—"
                                      )}
                                    </DetailRow>
                                    <DetailRow label="Ledgers">
                                      <span className="tabular-nums">
                                        {paymentLedger ? `paid ${paymentLedger.toLocaleString()} · ` : ""}
                                        reconciled {(inv.reconciledLedger ?? inv.receipt.ledger).toLocaleString()}
                                      </span>
                                    </DetailRow>
                                  </>
                                ) : displayEvent ? (
                                  <>
                                    <DetailRow label="Detected">
                                      <span className="tabular-nums text-ok">
                                        +{displayEvent.amountFormatted} {displayEvent.assetSymbol}
                                      </span>
                                    </DetailRow>
                                    <DetailRow label="From">
                                      <AddressPill address={displayEvent.from} />
                                    </DetailRow>
                                    <DetailRow label="Transfer">
                                      <TxHashLink
                                        hash={displayEvent.txHash}
                                        explorerUrl={displayEvent.explorerUrl}
                                      />
                                    </DetailRow>
                                    <DetailRow label="Payment ledger">
                                      <span className="tabular-nums">
                                        {displayEvent.ledger.toLocaleString()}
                                      </span>
                                    </DetailRow>
                                  </>
                                ) : remotePayment ? (
                                  <DetailRow label="Transfer sent">
                                    <TxHashLink
                                      hash={remotePayment.transferTxHash}
                                      explorerUrl={remotePayment.explorerUrl}
                                      compact
                                    />
                                  </DetailRow>
                                ) : null}
                                <DetailRow label="Created at ledger">
                                  <span className="tabular-nums">{inv.createdLedger.toLocaleString()}</span>
                                </DetailRow>
                              </div>

                              {inv.olderThanScanWindow && inv.status === "Open" && !inv.reconciledOnChain ? (
                                <p className="mt-3 flex items-start gap-2 rounded-xl bg-warn-soft px-3 py-2 text-xs leading-relaxed text-warn">
                                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    This invoice predates the current RPC event retention window
                                    {invoicesData?.scanWindow
                                      ? ` (starts at ledger ${invoicesData.scanWindow.startLedger.toLocaleString()})`
                                      : ""}
                                    . Earlier direct transfers may not appear in live getEvents scans.
                                  </span>
                                </p>
                              ) : null}

                              {isPolling ? (
                                <p role="status" className="mt-3 flex items-center gap-2 text-xs text-subtle">
                                  <Spinner size="xs" />
                                  Waiting for the network to report the payment. This can take a few seconds.
                                </p>
                              ) : null}

                              {canReconcileNow ? (
                                <div className="mt-4 space-y-2 rounded-xl bg-sunken p-3">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                      variant="emerald"
                                      size="sm"
                                      loading={isReconciling}
                                      disabled={!canSign || isCancelling}
                                      onClick={() => void handleReconcile(inv)}
                                    >
                                      Reconcile on-chain
                                    </Button>
                                  </div>
                                  <p className="text-xs leading-relaxed text-subtle">
                                    Records an owner-attested settlement via{" "}
                                    <code className="mono-num text-[11px]">record_muxed_settlement</code>{" "}
                                    verified from live Soroban RPC <code className="mono-num text-[11px]">getEvents</code>{" "}
                                    (Soroban contracts cannot inspect historical SAC transfers directly;
                                    duplicate tx hashes are blocked on-chain via #5010).
                                  </p>
                                </div>
                              ) : null}

                              {inv.status === "Open" ? (
                                <div className="mt-4 space-y-3">
                                  <div className="flex flex-wrap items-center gap-2">
                                    {!detected && !remotePayment ? (
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        loading={isPaying}
                                        disabled={isPolling || isCancelling}
                                        icon={<Send className="h-3.5 w-3.5" />}
                                        onClick={() => void handleSimulateRemoteClientPayment(inv)}
                                      >
                                        Simulate client payment
                                      </Button>
                                    ) : null}
                                    {canSign && !confirmingCancel ? (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled={isPaying || isPolling || isReconciling || isCancelling}
                                        icon={<Ban className="h-3.5 w-3.5" />}
                                        onClick={() => setConfirmCancelId(inv.id)}
                                      >
                                        Cancel invoice
                                      </Button>
                                    ) : null}
                                  </div>

                                  {!detected && !remotePayment ? (
                                    <p className="text-xs text-subtle">
                                      A disclosed Testnet wallet sends real Testnet USDC directly to this W... address.
                                    </p>
                                  ) : null}

                                  {confirmingCancel ? (
                                    <div className="space-y-2.5 rounded-xl bg-bad-soft p-3">
                                      <p className="text-xs leading-relaxed text-ink">
                                        Cancel invoice #{inv.id} on-chain via{" "}
                                        <code className="mono-num text-[11px]">InvoiceRouter.cancel_invoice</code>?
                                        This marks it Cancelled and cannot be undone.
                                      </p>
                                      <div className="flex flex-wrap items-center gap-2">
                                        <Button
                                          variant="danger"
                                          size="sm"
                                          loading={isCancelling}
                                          disabled={!canSign}
                                          onClick={() => void handleCancelInvoice(inv)}
                                        >
                                          Cancel invoice
                                        </Button>
                                        <Button
                                          variant="outline"
                                          size="sm"
                                          disabled={isCancelling}
                                          onClick={() => setConfirmCancelId(null)}
                                        >
                                          Keep
                                        </Button>
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        ) : null}
                      </Expander>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-subtle">
        <span className="flex flex-wrap items-center gap-2">
          <AddressPill
            label="Contract"
            address={contracts.invoiceRouterId}
            explorerUrl={contractExplorerUrl(contracts.invoiceRouterId)}
          />
          {invoicesData?.scanWindow ? (
            <span className="tabular-nums">
              Scanned ledgers {invoicesData.scanWindow.startLedger.toLocaleString()}–
              {invoicesData.scanWindow.latestLedger.toLocaleString()}
              {completeness.footerNote ? ` ${completeness.footerNote}` : ""}
            </span>
          ) : null}
        </span>
        <Link to="/docs" className="link">
          How invoices work
        </Link>
      </div>
    </div>
  );
}

export default InvoicesPage;
