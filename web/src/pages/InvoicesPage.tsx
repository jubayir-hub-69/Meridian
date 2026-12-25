import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import QRCode from "qrcode";
import {
  Check,
  CheckCircle2,
  Copy,
  FilePlus2,
  FileText,
  QrCode,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import {
  fetchInvoices,
  payInvoiceFaucet,
  type FaucetPayInvoiceResponse,
  type InvoiceRecord,
  type InvoicesResponseData,
} from "../lib/api";
import {
  buildInvoiceCreateCall,
  buildInvoiceReconcileCall,
  contractExplorerUrl,
  toStroops,
} from "../lib/stellar";
import { useMeridian } from "../context/MeridianContext";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  EmptyState,
  PageHeader,
  SmartAccountRequiredBanner,
  Spinner,
  StatCard,
  StatusBadge,
  TxHashLink,
} from "../components/UiPrimitives";

const AMOUNT_PRESETS = ["0.25", "1.00", "2.50", "5.00"] as const;

interface ActionNotice {
  tone: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  txHash?: string;
  explorerUrl?: string;
}

function InvoiceQrCode({
  uri,
  invoiceId,
}: {
  uri: string;
  invoiceId: string;
}) {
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
    <div
      data-force-light="true"
      className="flex flex-col items-center rounded-xl border border-slate-200 bg-white p-3"
    >
      <div
        data-force-light="true"
        className="flex h-40 w-40 items-center justify-center rounded-lg bg-white"
      >
        {dataUrl ? (
          <img
            src={dataUrl}
            alt={`SEP-7 payment QR code for invoice #${invoiceId}`}
            className="h-40 w-40 rounded-md object-contain"
          />
        ) : qrError ? (
          <div className="flex flex-col items-center gap-1 text-center text-xs text-slate-400">
            <QrCode className="h-6 w-6" />
            <span>{qrError}</span>
          </div>
        ) : (
          <Spinner size="md" className="text-slate-400" />
        )}
      </div>
      <span className="mt-2 text-[11px] font-medium text-slate-500">
        SEP-7 Payment QR
      </span>
    </div>
  );
}

function InvoiceStatusBadge({
  invoice,
  pendingEventDetection = false,
}: {
  invoice: InvoiceRecord;
  pendingEventDetection?: boolean;
}) {
  if (invoice.reconciledOnChain || invoice.status === "Paid") {
    return (
      <StatusBadge variant="emerald" dot>
        Paid &amp; Reconciled
      </StatusBadge>
    );
  }
  if (invoice.reconciliationState === "ready_to_reconcile") {
    return (
      <StatusBadge variant="amber" dot>
        Payment Detected · Ready to Reconcile
      </StatusBadge>
    );
  }
  if (pendingEventDetection) {
    return (
      <StatusBadge variant="amber" dot>
        Payment Sent · Indexing CAP-84 Event
      </StatusBadge>
    );
  }
  if (invoice.reconciliationState === "underpaid_detected") {
    return (
      <StatusBadge variant="amber" dot>
        Partial Transfer Detected
      </StatusBadge>
    );
  }
  if (invoice.status === "Cancelled") {
    return <StatusBadge variant="neutral">Cancelled</StatusBadge>;
  }
  return (
    <StatusBadge variant="indigo" dot>
      Open · Awaiting Payment
    </StatusBadge>
  );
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

  // Create invoice form state
  const [label, setLabel] = useState<string>("Design Sprint — Milestone 1");
  const [expectedAmount, setExpectedAmount] = useState<string>("1.00");
  const [memoNote, setMemoNote] = useState<string>("INV-2026-001");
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
  const [copiedUriId, setCopiedUriId] = useState<string | null>(null);
  const [remotePayments, setRemotePayments] = useState<
    Record<string, FaucetPayInvoiceResponse>
  >({});

  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const pollAbortRef = useRef<boolean>(false);
  const noticeAccountRef = useRef<string | null>(activeAccount?.contractId ?? null);

  useEffect(() => {
    return () => {
      pollAbortRef.current = true;
    };
  }, []);

  // Clear cross-account banners & payment helpers on account change
  useEffect(() => {
    const currId = activeAccount?.contractId ?? null;
    if (noticeAccountRef.current !== currId) {
      setNotice(null);
      setRemotePayments({});
      setSyncingNewInvoiceId(null);
      noticeAccountRef.current = currId;
    }
  }, [activeAccount?.contractId]);

  const loadInvoices = useCallback(
    async (ownerOverride?: string, silent = false) => {
      const targetOwner = ownerOverride ?? activeAccount?.contractId;
      if (!targetOwner) {
        setInvoicesData(null);
        setLoadError(null);
        return null;
      }
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const res = await fetchInvoices(targetOwner);
        setInvoicesData(res.data);
        return res.data;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Failed to load on-chain invoices";
        setLoadError(msg);
        return null;
      } finally {
        if (!silent) setLoading(false);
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

    setCreating(true);
    setNotice(null);
    const previousCount = invoicesData?.totalInvoices ?? 0;
    try {
      const call = buildInvoiceCreateCall({
        owner: activeAccount.contractId,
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

      setCreating(false);
      setSyncingNewInvoiceId(createdId ?? "new");
      pollAbortRef.current = false;
      try {
        const loaded = await loadInvoices(activeAccount.contractId, true);
        const isSynced = (data: InvoicesResponseData | null) =>
          Boolean(
            data &&
              (createdId
                ? data.invoices.some((i) => i.id === createdId)
                : data.totalInvoices > previousCount)
          );

        if (!isSynced(loaded)) {
          for (let attempt = 1; attempt <= 8; attempt += 1) {
            if (pollAbortRef.current) break;
            await new Promise((r) => setTimeout(r, 1500));
            if (pollAbortRef.current) break;
            const retry = await loadInvoices(activeAccount.contractId, true);
            if (isSynced(retry)) break;
          }
        }
      } finally {
        setSyncingNewInvoiceId(null);
      }
    } catch (err) {
      setNotice({
        tone: "error",
        title: "Invoice creation failed",
        message:
          err instanceof Error
            ? err.message
            : "Could not submit InvoiceRouter.create_invoice.",
      });
    } finally {
      setCreating(false);
    }
  };

  const pollForMuxedEvent = async (ownerId: string, invoiceId: string) => {
    pollAbortRef.current = false;
    setPollingInvoiceId(invoiceId);
    try {
      // Public soroban-testnet RPC replicas can lag getTransaction by 1-2 ledgers (~2-4s)
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        if (pollAbortRef.current) break;
        const fresh = await loadInvoices(ownerId, true);
        const match = fresh?.invoices.find((inv) => inv.id === invoiceId);
        if (match && (match.readyForReconciliation || match.reconciledOnChain)) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } finally {
      setPollingInvoiceId(null);
    }
  };

  const handleSimulateRemoteClientPayment = async (invoice: InvoiceRecord) => {
    if (!activeAccount) return;
    setPayingInvoiceId(invoice.id);
    setNotice(null);

    try {
      const amountStr = Number(invoice.expectedAmountFormatted).toString();
      const idempotencyKey = `inv-${invoice.id}-${invoice.expectedAmountRaw}`;
      const res = await payInvoiceFaucet(
        invoice.muxedAddress,
        amountStr,
        idempotencyKey
      );
      setRemotePayments((prev) => ({ ...prev, [invoice.id]: res }));
      recordSessionTx({
        hash: res.transferTxHash,
        explorerUrl: res.explorerUrl,
        label: `Remote Testnet Client Paid Invoice #${invoice.id} (${res.amountUsdc} USDC -> W...)`,
        category: "invoice",
        ledger: res.ledger,
      });

      setNotice({
        tone: "info",
        title: `Real Testnet Client Payment Sent to Invoice #${invoice.id}`,
        message: `Disclosed Testnet remote client payer (${res.clientPublicKey.slice(0, 8)}...) transferred ${res.amountUsdc} Circle Testnet USDC directly to ${invoice.muxedAddress.slice(0, 10)}.... Auto-scanning RPC getEvents for to_muxed_id=${invoice.id}.`,
        txHash: res.transferTxHash,
        explorerUrl: res.explorerUrl,
      });

      void refreshSummary(activeAccount.contractId);
      await pollForMuxedEvent(activeAccount.contractId, invoice.id);
    } catch (err) {
      setNotice({
        tone: "error",
        title: `Remote client payment failed for Invoice #${invoice.id}`,
        message:
          err instanceof Error
            ? err.message
            : "POST /api/faucet/pay-invoice returned an error.",
      });
    } finally {
      setPayingInvoiceId(null);
    }
  };

  const handleReconcile = async (invoice: InvoiceRecord) => {
    if (!activeAccount || !canSign || !invoice.reconcileSuggestion) return;
    setReconcilingInvoiceId(invoice.id);
    setNotice(null);

    try {
      const { args } = invoice.reconcileSuggestion;
      const call = buildInvoiceReconcileCall({
        owner: args.owner,
        invoiceId: args.invoiceId,
        payer: args.payer,
        paidAmountStroops: args.paidAmountRaw,
        txHashHex: args.txHashRef,
        contracts,
      });

      const res = await executeSmartAccountCall({
        contractId: call.contractId,
        method: call.method,
        args: call.args,
        txLabel: `Reconcile CAP-84 Invoice #${invoice.id} On-Chain`,
        txCategory: "invoice",
      });

      setNotice({
        tone: "success",
        title: `Invoice #${invoice.id} Reconciled & Marked Paid On-Chain`,
        message: `InvoiceRouter.record_muxed_settlement recorded the replay-protected receipt for ${invoice.expectedAmountFormatted} USDC.`,
        txHash: res.hash,
        explorerUrl: res.explorerUrl,
      });

      const loaded = await loadInvoices(activeAccount.contractId);
      // If RPC replica hasn't caught up with the reconciled Paid state yet, poll cleanly up to 3x
      const updatedInv = loaded?.invoices.find((i) => i.id === invoice.id);
      if (!updatedInv?.reconciledOnChain) {
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          await new Promise((r) => setTimeout(r, 1500));
          const retry = await loadInvoices(activeAccount.contractId, true);
          if (retry?.invoices.find((i) => i.id === invoice.id)?.reconciledOnChain) break;
        }
      }
    } catch (err) {
      setNotice({
        tone: "error",
        title: `Reconciliation failed for Invoice #${invoice.id}`,
        message:
          err instanceof Error
            ? err.message
            : "Could not execute InvoiceRouter.record_muxed_settlement.",
      });
    } finally {
      setReconcilingInvoiceId(null);
    }
  };

  const handleCopySep7 = async (invoiceId: string, uri: string) => {
    try {
      await navigator.clipboard.writeText(uri);
      setCopiedUriId(invoiceId);
      setTimeout(() => setCopiedUriId(null), 1600);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const sortedInvoices = [...(invoicesData?.invoices ?? [])].sort(
    (a, b) => Number(b.id) - Number(a.id)
  );

  // Mutually exclusive KPI counts that always sum cleanly:
  // Total = Awaiting Payment + Ready to Reconcile + Paid & Reconciled (+ Cancelled if any)
  const awaitingPaymentCount = invoicesData
    ? (invoicesData.awaitingPaymentCount ??
      invoicesData.invoices.filter(
        (i) => i.status === "Open" && !i.readyForReconciliation
      ).length)
    : null;
  const readyToReconcileCount = invoicesData
    ? invoicesData.readyToReconcileCount
    : null;
  const paidCount = invoicesData ? invoicesData.paidCount : null;
  const cancelledCount = invoicesData
    ? (invoicesData.cancelledCount ??
      invoicesData.invoices.filter((i) => i.status === "Cancelled").length)
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Receive · CAP-84"
        title="Muxed Invoices"
        subtitle="Create Circle USDC invoices with unique W... addresses, SEP-7 QR codes, and live RPC reconciliation."
        badge={
          <StatusBadge variant="indigo" dot>
            CAP-84 W... Routing
          </StatusBadge>
        }
        actions={
          activeAccount ? (
            <Button
              variant="outline"
              size="sm"
              loading={loading}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => void loadInvoices()}
            >
              Scan Events
            </Button>
          ) : null
        }
      />

      {!canSign ? (
        <SmartAccountRequiredBanner
          featureName="CAP-84 Muxed Invoices"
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

      {loadError ? (
        <AlertBanner tone="error" title="Failed to load invoices">
          {loadError}
        </AlertBanner>
      ) : null}

      {/* KPI Row — mutually exclusive buckets summing cleanly to Total Invoices */}
      {activeAccount ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Total Invoices"
            value={invoicesData ? invoicesData.totalInvoices : "—"}
            subvalue={
              syncingNewInvoiceId
                ? `Syncing new invoice #${syncingNewInvoiceId}...`
                : cancelledCount > 0
                  ? `Includes ${cancelledCount} cancelled`
                  : "Awaiting + Ready + Paid"
            }
            icon={<FileText className="h-4 w-4" />}
            loading={loading && !invoicesData}
          />
          <StatCard
            label="Awaiting Payment"
            value={awaitingPaymentCount !== null ? awaitingPaymentCount : "—"}
            subvalue={
              syncingNewInvoiceId
                ? "Updating from Testnet RPC..."
                : "Open · no transfer detected yet"
            }
            icon={<QrCode className="h-4 w-4" />}
            tone="indigo"
            loading={loading && !invoicesData}
          />
          <StatCard
            label="Ready to Reconcile"
            value={readyToReconcileCount !== null ? readyToReconcileCount : "—"}
            subvalue="Live to_muxed_id event detected"
            icon={<Radio className="h-4 w-4" />}
            tone="amber"
            loading={loading && !invoicesData}
          />
          <StatCard
            label="Paid & Reconciled"
            value={paidCount !== null ? paidCount : "—"}
            subvalue="Replay-protected on-chain receipt"
            icon={<CheckCircle2 className="h-4 w-4" />}
            tone="emerald"
            loading={loading && !invoicesData}
          />
        </div>
      ) : null}

      {/* Create Invoice Form */}
      <Card
        title="Create On-Chain CAP-84 Invoice"
        subtitle="Mints a unique W... muxed address and SEP-7 QR code gaslessly."
        headerAction={
          <AddressPill
            label="InvoiceRouter"
            address={contracts.invoiceRouterId}
            explorerUrl={contractExplorerUrl(contracts.invoiceRouterId)}
          />
        }
      >
        <form onSubmit={handleCreateInvoice} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <div className="min-w-0 md:col-span-5">
              <label
                htmlFor="invoice-label"
                className="mb-1.5 block text-xs font-medium text-slate-700"
              >
                Invoice Label
              </label>
              <input
                id="invoice-label"
                type="text"
                maxLength={64}
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Q4 Product Design Retainer"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A]"
              />
            </div>

            <div className="min-w-0 md:col-span-3">
              <label
                htmlFor="invoice-amount"
                className="mb-1.5 block text-xs font-medium text-slate-700"
              >
                Amount (Circle USDC)
              </label>
              <input
                id="invoice-amount"
                type="text"
                inputMode="decimal"
                required
                value={expectedAmount}
                onChange={(e) => setExpectedAmount(e.target.value)}
                placeholder="1.00"
                className="mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A]"
              />
            </div>

            <div className="min-w-0 md:col-span-4">
              <label
                htmlFor="invoice-memo"
                className="mb-1.5 block text-xs font-medium text-slate-700"
              >
                Reference Memo (Optional)
              </label>
              <input
                id="invoice-memo"
                type="text"
                maxLength={128}
                value={memoNote}
                onChange={(e) => setMemoNote(e.target.value)}
                placeholder="PO number or client note"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A]"
              />
            </div>
          </div>

          <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-slate-500">Quick amounts:</span>
              {AMOUNT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setExpectedAmount(preset)}
                  className={`mono-num rounded-md border px-2 py-0.5 text-xs font-medium transition-colors ${
                    expectedAmount === preset
                      ? "border-[#1E3A8A] bg-indigo-50 text-[#1E3A8A]"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {preset} USDC
                </button>
              ))}
            </div>

            <Button
              type="submit"
              variant="primary"
              loading={creating}
              disabled={!canSign}
              icon={<FilePlus2 className="h-4 w-4" />}
            >
              Create CAP-84 Invoice
            </Button>
          </div>
        </form>
      </Card>

      {/* Live Invoices List */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="border-l-2 border-[#1E3A8A] pl-2.5 text-base font-semibold tracking-tight text-slate-900">
              Live On-Chain Invoices
            </h2>
            <p className="mt-0.5 pl-3 text-xs text-slate-500">
              Global Testnet invoice counter; direct{" "}
              <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">
                W...
              </code>{" "}
              payments credit USDC immediately and mark Paid on Reconcile.
            </p>
          </div>
          {invoicesData?.scanWindow ? (
            <StatusBadge variant="neutral">
              RPC Scan: Ledger {invoicesData.scanWindow.startLedger.toLocaleString()}–
              {invoicesData.scanWindow.latestLedger.toLocaleString()}
            </StatusBadge>
          ) : null}
        </div>

        {syncingNewInvoiceId ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-xs font-medium text-[#1E3A8A]">
            <Spinner size="xs" />
            <span>
              Syncing new invoice{" "}
              {syncingNewInvoiceId !== "new" ? `#${syncingNewInvoiceId} ` : ""}
              from Testnet RPC...
            </span>
          </div>
        ) : null}

        {!activeAccount ? (
          <EmptyState
            icon={<QrCode className="h-5 w-5" />}
            title="No Smart Account Active"
            description="Create a gasless Stellar Testnet Smart Account above to generate real Protocol 30 CAP-84 W... invoices and test end-to-end client payments."
          />
        ) : loading && !invoicesData ? (
          <Card>
            <div className="flex items-center justify-center gap-3 py-10 text-sm text-slate-500">
              <Spinner size="md" />
              <span>Reading live invoices and CAP-84 SAC events from Testnet RPC...</span>
            </div>
          </Card>
        ) : sortedInvoices.length === 0 ? (
          <EmptyState
            icon={<FileText className="h-5 w-5" />}
            title="No invoices issued yet"
            description="Submit the form above to register your first on-chain CAP-84 invoice and mint its unique W... address and SEP-7 payment QR."
          />
        ) : (
          <div className="space-y-4">
            {sortedInvoices.map((inv) => {
              const qrTarget = inv.sep7Uri || inv.muxedAddress;
              const isPolling = pollingInvoiceId === inv.id;
              const isPaying = payingInvoiceId === inv.id;
              const isReconciling = reconcilingInvoiceId === inv.id;
              const remotePayment = remotePayments[inv.id];

              return (
                <Card
                  key={inv.id}
                  padding="md"
                  className={
                    inv.readyForReconciliation
                      ? "border-amber-300/90 ring-1 ring-amber-200/70"
                      : inv.reconciledOnChain
                        ? "border-emerald-200/90"
                        : ""
                  }
                >
                  {/* Top invoice header row */}
                  <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="mono-num rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                          #{inv.id}
                        </span>
                        <h3 className="truncate text-base font-semibold text-slate-900">
                          {inv.label}
                        </h3>
                        <InvoiceStatusBadge
                          invoice={inv}
                          pendingEventDetection={Boolean(remotePayment)}
                        />
                      </div>
                      <p className="text-xs text-slate-500">
                        Created ledger{" "}
                        <span className="mono-num font-medium text-slate-700">
                          {inv.createdLedger.toLocaleString()}
                        </span>
                        {inv.memoNote ? (
                          <>
                            {" "}
                            · Note:{" "}
                            <span className="font-medium text-slate-700">
                              {inv.memoNote}
                            </span>
                          </>
                        ) : null}
                      </p>
                    </div>

                    <div className="shrink-0 sm:text-right">
                      <div className="mono-num text-xl font-semibold text-slate-900">
                        {inv.expectedAmountFormatted}{" "}
                        <span className="text-sm font-medium text-slate-500">
                          {inv.assetSymbol}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Circle Testnet {inv.assetSymbol} SAC
                      </p>
                    </div>
                  </div>

                  {/* Main invoice body: QR + Technical Routing & Actions */}
                  <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-[188px_1fr]">
                    <div className="flex flex-col items-center md:items-start">
                      <InvoiceQrCode uri={qrTarget} invoiceId={inv.id} />
                    </div>

                    <div className="min-w-0 space-y-3.5">
                      {/* CAP-84 W... Muxed Contract Address */}
                      <div className="space-y-1">
                        <p className="text-xs font-medium text-slate-500">
                          Protocol 30 CAP-84 Muxed Address (to_muxed_id = {inv.id})
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <AddressPill
                            label="W..."
                            address={inv.muxedAddress}
                            prefixChars={10}
                            suffixChars={8}
                          />
                        </div>
                      </div>

                      {/* Copyable SEP-7 URI */}
                      {inv.sep7Uri ? (
                        <div className="space-y-1">
                          <p className="text-xs font-medium text-slate-500">
                            Standard SEP-7 Payment URI
                          </p>
                          <div className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                            <code className="min-w-0 flex-1 truncate text-xs text-slate-700">
                              {inv.sep7Uri}
                            </code>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopySep7(inv.id, inv.sep7Uri!)
                              }
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
                            >
                              {copiedUriId === inv.id ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-600" />
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  <span>Copy URI</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {/* Live RPC Event Auto-Detection Banner */}
                      {isPolling ? (
                        <div className="flex items-center gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-xs text-[#1E3A8A]">
                          <Spinner size="xs" />
                          <span>
                            Polling live Soroban RPC{" "}
                            <code className="font-semibold">getEvents</code> for{" "}
                            <code className="font-semibold">
                              to_muxed_id={inv.id}
                            </code>{" "}
                            (handling 1-ledger Testnet replica lag)...
                          </span>
                        </div>
                      ) : null}

                      {inv.latestMuxedEvent && !inv.reconciledOnChain ? (
                        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-950">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-amber-900">
                              <Radio className="h-3.5 w-3.5 text-amber-600" />
                              Live CAP-84 Transfer Detected on RPC (to_muxed_id=
                              {inv.latestMuxedEvent.toMuxedId})
                            </span>
                            <span className="mono-num font-semibold text-amber-900">
                              +{inv.latestMuxedEvent.amountFormatted}{" "}
                              {inv.latestMuxedEvent.assetSymbol}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <AddressPill
                              label="Payer"
                              address={inv.latestMuxedEvent.from}
                            />
                            <TxHashLink
                              hash={inv.latestMuxedEvent.txHash}
                              explorerUrl={inv.latestMuxedEvent.explorerUrl}
                              label="Transfer Tx"
                            />
                            <span className="mono-num text-[11px] text-amber-800">
                              Ledger {inv.latestMuxedEvent.ledger.toLocaleString()}
                            </span>
                          </div>
                        </div>
                      ) : null}

                      {/* Paid & Reconciled On-Chain Receipt */}
                      {inv.reconciledOnChain && inv.receipt ? (
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-900">
                              <ShieldCheck className="h-4 w-4 text-emerald-600" />
                              Reconciled On-Chain Receipt (Replay-Protected)
                            </span>
                            <span className="mono-num font-semibold text-emerald-900">
                              {inv.receipt.amountFormatted} {inv.assetSymbol}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <AddressPill
                              label="Payer"
                              address={inv.receipt.payer}
                            />
                            {inv.receipt.txRef ? (
                              <TxHashLink
                                hash={inv.receipt.txRef}
                                explorerUrl={
                                  inv.receipt.txRefExplorerUrl ?? undefined
                                }
                                label="Settled Transfer"
                              />
                            ) : inv.latestMuxedEvent ? (
                              <TxHashLink
                                hash={inv.latestMuxedEvent.txHash}
                                explorerUrl={inv.latestMuxedEvent.explorerUrl}
                                label="Transfer Tx"
                              />
                            ) : null}
                            {(() => {
                              const paymentLedger =
                                inv.paymentLedger ??
                                inv.latestMuxedEvent?.ledger ??
                                null;
                              const reconciledLedger =
                                inv.reconciledLedger ?? inv.receipt.ledger;
                              return (
                                <>
                                  {paymentLedger ? (
                                    <span className="mono-num text-[11px] text-emerald-800">
                                      Payment ledger #{paymentLedger.toLocaleString()}
                                    </span>
                                  ) : null}
                                  <span className="mono-num text-[11px] text-emerald-800">
                                    Reconciled ledger #{reconciledLedger.toLocaleString()}
                                  </span>
                                </>
                              );
                            })()}
                          </div>
                        </div>
                      ) : null}

                      {/* Remote payment helper receipt if still waiting on RPC */}
                      {remotePayment &&
                      !inv.latestMuxedEvent &&
                      !inv.reconciledOnChain ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                          <span>Remote Testnet transfer confirmed:</span>
                          <TxHashLink
                            hash={remotePayment.transferTxHash}
                            explorerUrl={remotePayment.explorerUrl}
                            compact
                          />
                        </div>
                      ) : null}

                      {/* Action Row */}
                      {inv.status === "Open" ? (
                        <div className="flex flex-col gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2.5">
                            {inv.readyForReconciliation &&
                            inv.reconcileSuggestion ? (
                              <Button
                                variant="emerald"
                                size="sm"
                                loading={isReconciling}
                                disabled={!canSign}
                                icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                                onClick={() => void handleReconcile(inv)}
                              >
                                Reconcile On-Chain
                              </Button>
                            ) : null}

                            <Button
                              variant={
                                inv.readyForReconciliation ||
                                Boolean(inv.latestMuxedEvent)
                                  ? "outline"
                                  : "secondary"
                              }
                              size="sm"
                              className="max-w-full"
                              loading={isPaying}
                              disabled={
                                isPolling ||
                                inv.readyForReconciliation ||
                                Boolean(inv.latestMuxedEvent) ||
                                Boolean(remotePayment)
                              }
                              icon={<Send className="h-3.5 w-3.5" />}
                              onClick={() =>
                                void handleSimulateRemoteClientPayment(inv)
                              }
                            >
                              {inv.readyForReconciliation ||
                              Boolean(inv.latestMuxedEvent)
                                ? "Payment Detected — Ready to Reconcile"
                                : remotePayment
                                  ? "Payment Sent — Detecting Event..."
                                  : "Simulate Real Testnet Client Payment"}
                            </Button>
                          </div>
                          <p className="text-[11px] leading-relaxed text-slate-500">
                            {inv.readyForReconciliation
                              ? "USDC is already credited to your balance — click Reconcile On-Chain to record the Paid receipt."
                              : "Disclosed Testnet client payer transfers USDC directly to this W... address."}
                          </p>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex justify-end text-xs">
        <Link
          to="/docs"
          className="inline-flex items-center font-medium text-[#1E3A8A] hover:underline"
        >
          CAP-84 invoice &amp; SEP-7 specs in Docs →
        </Link>
      </div>
    </div>
  );
}

export default InvoicesPage;
