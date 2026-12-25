/**
 * Meridian Phase 4 — Live On-Chain Proof & Honest Status Matrix (`/proof`)
 *
 * Loads live contract deployment verification (`wasmVerifiedOnChain`), Stellar Registry
 * `unverified/` names, WASM SHA-256, SEP-58 `source_sha256`, live relayer & x402 facilitator
 * readiness, verified baseline Stellar Expert tx hashes, and current browser session tx hashes.
 */

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileCode2,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { useMeridian } from "../context/MeridianContext";
import {
  fetchProofManifest,
  fetchRelayerStatus,
  fetchX402Info,
  type ProofManifestData,
  type RelayerStatusResponse,
  type X402InfoData,
} from "../lib/api";
import {
  AddressPill,
  AlertBanner,
  Button,
  Card,
  PageHeader,
  Spinner,
  StatCard,
  StatusBadge,
  TxHashLink,
  truncateMiddle,
} from "../components/UiPrimitives";

interface HonestStatusRow {
  capability: string;
  status: "Working on Testnet" | "Detection / Read-Only" | "Roadmap (Not in MVP)";
  mechanism: string;
  notes: string;
}

const HONEST_STATUS_MATRIX: HonestStatusRow[] = [
  {
    capability: "Canonical OpenZeppelin v0.8.0 Smart Accounts",
    status: "Working on Testnet",
    mechanism: "WASM c514d35e... · Default Ed25519 Testnet session + optional WebAuthn Passkey",
    notes:
      "Default onboarding deploys a gasless Testnet Ed25519 Smart Account (localStorage); hardware-backed WebAuthn Passkeys are supported as an optional Smart Account flow (OZ Smart Account Kit is pre-1.0).",
  },
  {
    capability: "Protocol 30 CAP-87 ML-DSA-65 Post-Quantum Recovery",
    status: "Working on Testnet",
    mechanism: "MeridianMlDsaVerifier (sha256(pk) + 5,261B proof, context meridian-mldsa-v1)",
    notes:
      "Live verified Circle USDC transfer authorized exclusively by FIPS-204 ML-DSA-65 on Stellar Testnet.",
  },
  {
    capability: "x402-Compatible Zero-Event Agent Spending Policy",
    status: "Working on Testnet",
    mechanism: "MeridianAgentPolicy + browser-signed HTTP 402 APIs (/api/x402/*)",
    notes:
      "Browser signs the prepared Soroban AuthEntry locally (agent secret never leaves browser); emits 0 policy events in enforce() so x402 facilitators settle cleanly and enforces #4019 & #4009.",
  },
  {
    capability: "Protocol 30 CAP-84 W... Muxed Invoicing & Reconciliation",
    status: "Working on Testnet",
    mechanism: "InvoiceRouter + SEP-7 QR + live RPC getEvents to_muxed_id scanner",
    notes:
      "Real on-chain settlement via direct W... transfers + record_muxed_settlement; Testnet demo includes a simulated remote client payer faucet alongside real on-chain settlement.",
  },
  {
    capability: "Live 3-Oracle Fail-Closed Median & Spread Guard",
    status: "Working on Testnet",
    mechanism:
      "OracleGuard — USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy · EURC: Reflector CEX + Reflector FX + Chainlink Proxy",
    notes:
      "Enforces >=3 valid sources, spread bps, and heartbeat freshness on-chain; EURC shares the Reflector provider across CEX/FX feeds and Testnet Chainlink feeds operate via proxy with 24h push heartbeats.",
  },
  {
    capability: "Live XOXNO Circle-USDC Yield Buffer",
    status: "Working on Testnet",
    mechanism: "MeridianDeFiRouter -> XOXNO Testnet Lending Hub 1 Core",
    notes:
      "Non-custodial, zero-admin routing; supply_excess & MAX_I128 full exit return USDC straight to your Smart Account.",
  },
  {
    capability: "Oracle-Guarded USDC -> EURC Soroswap Swap-and-Pay",
    status: "Working on Testnet",
    mechanism: "MeridianDeFiRouter + OracleGuard + Canonical Soroswap v1",
    notes:
      "Skewed public Testnet pool fails closed (#7021); parity-seeded Testnet pool + faucet-provisioned supplier counterparties demonstrate real on-chain Circle EURC settlement.",
  },
  {
    capability: "Optional Varial / Freighter Extension Detection",
    status: "Detection / Read-Only",
    mechanism: "@stellar/varial-sdk detection & public-key read",
    notes:
      "Optional detection and classic public-key read only (NOT used for browser transaction signing; core signing runs via Smart Account session keys, Passkeys, or ML-DSA-65).",
  },
  {
    capability: "Confidential Tokens / Private Balances (CAP-75 / ZK)",
    status: "Roadmap (Not in MVP)",
    mechanism: "Future Protocol privacy rail",
    notes: "Explicitly NOT shipped or claimed in this MVP.",
  },
  {
    capability: "Cross-Chain CCTP & Fiat Off-Ramps (SEP-24 / SEP-31)",
    status: "Roadmap (Not in MVP)",
    mechanism: "Circle CCTP / Anchor integrations",
    notes: "Planned post-hackathon; MVP stays focused on native Stellar Testnet rails.",
  },
  {
    capability: "Automated Recurring Sweeps / Mainnet Security Audit",
    status: "Roadmap (Not in MVP)",
    mechanism: "Off-chain keeper & independent third-party audit",
    notes:
      "Prototype runs strictly on Stellar Testnet with unaudited contracts and disclosed Testnet helper faucets (client payer, treasury funding, supplier provisioning, seeded parity AMM pool).",
  },
];

export function ProofPage() {
  const { activeAccount, accountTxs, currentSessionTxs } = useMeridian();
  const [proof, setProof] = useState<ProofManifestData | null>(null);
  const [relayerStatus, setRelayerStatus] = useState<RelayerStatusResponse | null>(null);
  const [x402Info, setX402Info] = useState<X402InfoData | null>(null);
  const [ledger, setLedger] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [txScope, setTxScope] = useState<"session" | "account">("session");
  const [scopeUserSelected, setScopeUserSelected] = useState<boolean>(false);

  // Reset manual tab override when switching active accounts
  useEffect(() => {
    setScopeUserSelected(false);
    setTxScope("session");
  }, [activeAccount?.contractId]);

  const activeSessionTxs = activeAccount
    ? currentSessionTxs.filter(
        (tx) => !tx.accountId || tx.accountId === activeAccount.contractId
      )
    : currentSessionTxs;

  // Auto-show recorded active-account history on initial load in a fresh tab where
  // sessionStorage has 0 txs yet — while ALWAYS honoring explicit clicks on "This Session (0)".
  const effectiveScope: "session" | "account" =
    !scopeUserSelected &&
    activeSessionTxs.length === 0 &&
    accountTxs.length > 0
      ? "account"
      : txScope;
  const displayedSessionTxs =
    effectiveScope === "account" ? accountTxs : activeSessionTxs;

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [proofRes, relayerRes, x402Res] = await Promise.allSettled([
        fetchProofManifest(),
        fetchRelayerStatus(),
        fetchX402Info(),
      ]);

      if (proofRes.status === "fulfilled") {
        setProof(proofRes.value.data);
        setLedger(proofRes.value.ledger ?? proofRes.value.data.network.latestLedger);
      } else {
        throw proofRes.reason;
      }
      if (relayerRes.status === "fulfilled") {
        setRelayerStatus(relayerRes.value);
      }
      if (x402Res.status === "fulfilled") {
        setX402Info(x402Res.value.data);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load live proof manifest"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const verifiedCount =
    proof?.contracts.filter((c) => c.wasmVerifiedOnChain).length ?? 0;
  const totalContracts = proof?.contracts.length ?? 5;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Live Verification · Stellar Testnet"
        title="On-Chain Proof & Honest Status Matrix"
        subtitle="Real-time verification of all 5 deployed Protocol 30 Soroban contracts, Stellar Registry records, reproducible SEP-58 archive metadata, verified Stellar Expert transaction proofs, and transparent MVP vs. Roadmap scope."
        badge={
          proof ? (
            <StatusBadge
              variant={verifiedCount === totalContracts ? "emerald" : "amber"}
              dot
            >
              {verifiedCount}/{totalContracts} Verified On-Chain
            </StatusBadge>
          ) : null
        }
        actions={
          <Button
            variant="outline"
            size="md"
            loading={loading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadAll()}
          >
            Re-Verify Live
          </Button>
        }
      />

      {error ? (
        <AlertBanner tone="error" title="Proof Manifest Error">
          {error}
        </AlertBanner>
      ) : null}

      {/* Top Live Verification Stats */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Meridian Contracts Verified"
          loading={loading && !proof}
          value={proof ? `${verifiedCount} / ${totalContracts}` : "—"}
          subvalue="On-chain WASM hash matched via RPC getLedgerEntries"
          icon={<ShieldCheck className="h-4 w-4" />}
          tone="emerald"
        />
        <StatCard
          label="Stellar Protocol & Ledger"
          loading={loading && !proof}
          value={proof ? `Protocol ${proof.network.protocolVersion}` : "—"}
          subvalue={
            ledger
              ? `Live Ledger #${ledger.toLocaleString()}`
              : "Querying Testnet RPC..."
          }
          icon={<Cpu className="h-4 w-4" />}
          tone="indigo"
        />
        <StatCard
          label="SEP-58 Source Archive"
          loading={loading && !proof}
          value={proof ? `${proof.sep58.filesArchived} files` : "—"}
          subvalue={
            proof
              ? `SHA-256 ${truncateMiddle(proof.sep58.sourceSha256, 8, 6)}`
              : "Reproducible build archive"
          }
          icon={<FileCode2 className="h-4 w-4" />}
          tone="default"
        />
        <StatCard
          label="Relayer & x402 Facilitator"
          loading={loading && !relayerStatus}
          value={
            relayerStatus?.ready && x402Info?.ready
              ? "Operational"
              : relayerStatus?.ready
                ? "Relayer Live"
                : "Checking"
          }
          subvalue={
            relayerStatus
              ? `${relayerStatus.allowedContracts.length} allowlisted contracts · ${x402Info?.facilitator.mode || "x402"}`
              : "Checking /api/relayer/status"
          }
          icon={<Server className="h-4 w-4" />}
          tone={relayerStatus?.ready ? "emerald" : "amber"}
        />
      </div>

      {/* Deployed 5 Meridian Contracts Table */}
      <Card
        title="5 Deployed Meridian Protocol 30 Contracts"
        subtitle="Each Contract ID, Stellar Registry entry, and on-chain WASM SHA-256 is verified directly against live Stellar Testnet RPC"
        padding="none"
        headerAction={
          proof ? (
            <a
              href={proof.stellarRegistry.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A] hover:underline"
            >
              <span>Stellar Registry ({proof.stellarRegistry.namespace}/)</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : null
        }
      >
        {loading && !proof ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
            <Spinner size="sm" />
            <span>Verifying contract WASM hashes on Stellar Testnet...</span>
          </div>
        ) : proof ? (
          <div
            className="meridian-table-region meridian-scroll"
            role="region"
            tabIndex={0}
            aria-label="5 Deployed Meridian Protocol 30 Contracts"
          >
            <table className="meridian-responsive-table meridian-responsive-table-wide w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-3">Contract &amp; Registry</th>
                  <th className="px-3 py-3">Contract ID</th>
                  <th className="px-3 py-3">WASM SHA-256</th>
                  <th className="px-4 py-3 text-right whitespace-nowrap">On-Chain Check</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {proof.contracts.map((c) => (
                  <tr key={c.contractId} className="hover:bg-slate-50/60">
                    <td data-label="Contract & Registry" className="px-4 py-3.5 align-top">
                      <p className="font-semibold text-slate-900">{c.name}</p>
                      <a
                        href={proof.stellarRegistry.explorerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mono-num mt-1 inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-slate-700 hover:text-[#1E3A8A]"
                      >
                        <span>{c.registryName}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                        {c.role}
                      </p>
                    </td>
                    <td data-label="Contract ID" className="px-3 py-3.5 align-top">
                      <AddressPill
                        address={c.contractId}
                        explorerUrl={c.explorerUrl}
                        prefixChars={5}
                        suffixChars={4}
                      />
                    </td>
                    <td data-label="WASM SHA-256" className="px-3 py-3.5 align-top">
                      {c.wasmSha256 ? (
                        <AddressPill
                          address={c.wasmSha256}
                          prefixChars={6}
                          suffixChars={4}
                        />
                      ) : (
                        <span className="text-slate-400">Unavailable</span>
                      )}
                      {c.wasmBytes ? (
                        <p className="mono-num mt-1 text-[10px] text-slate-400">
                          {(c.wasmBytes / 1024).toFixed(1)} KB
                        </p>
                      ) : null}
                    </td>
                    <td data-label="On-Chain Check" className="px-4 py-3.5 text-right align-top whitespace-nowrap">
                      <StatusBadge
                        variant={c.wasmVerifiedOnChain ? "emerald" : "amber"}
                        dot
                      >
                        {c.wasmVerifiedOnChain ? "Verified" : "Unchecked"}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>

      {/* SEP-58 Archive, Parity Router & Canonical OZ References */}
      {proof ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card
            title="SEP-58 Reproducible Source Archive"
            subtitle="Deterministic Rust contract source fingerprint verifiable locally"
          >
            <dl className="space-y-3 text-xs">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-medium text-slate-500">source_sha256</dt>
                <dd>
                  <AddressPill
                    address={proof.sep58.sourceSha256}
                    prefixChars={10}
                    suffixChars={8}
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="font-medium text-slate-500">Files Archived</dt>
                <dd className="mono-num font-semibold text-slate-900">
                  {proof.sep58.filesArchived}
                </dd>
              </div>
              <div className="space-y-1">
                <dt className="font-medium text-slate-500">Verify Locally</dt>
                <dd className="meridian-scroll overflow-x-auto rounded-lg bg-slate-900 px-3 py-2 font-mono text-[11px] text-slate-100">
                  {proof.sep58.reproducibleCommand}
                </dd>
              </div>
            </dl>
          </Card>

          <Card
            title="Canonical OpenZeppelin v0.8.0 & Parity Pool Router"
            subtitle="Reused unmodified public contracts & oracle-aligned Testnet swap instance"
          >
            <dl className="space-y-3 text-xs">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-medium text-slate-500">
                  OZ Smart Account WASM
                </dt>
                <dd>
                  <AddressPill
                    address={proof.openZeppelin.smartAccountWasmHash}
                    prefixChars={8}
                    suffixChars={6}
                  />
                </dd>
              </div>
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-medium text-slate-500">
                  OZ WebAuthn Verifier
                </dt>
                <dd>
                  <AddressPill
                    address={proof.openZeppelin.webauthnVerifier.contractId}
                    explorerUrl={proof.openZeppelin.webauthnVerifier.explorerUrl}
                  />
                </dd>
              </div>
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-medium text-slate-500">
                  OZ Ed25519 Verifier
                </dt>
                <dd>
                  <AddressPill
                    address={proof.openZeppelin.ed25519Verifier.contractId}
                    explorerUrl={proof.openZeppelin.ed25519Verifier.explorerUrl}
                  />
                </dd>
              </div>
              {proof.parityDeFiRouter ? (
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <dt className="font-medium text-slate-500">
                    DeFiRouter (Parity Pool)
                  </dt>
                  <dd>
                    <AddressPill
                      address={proof.parityDeFiRouter.contractId}
                      explorerUrl={proof.parityDeFiRouter.explorerUrl}
                    />
                  </dd>
                </div>
              ) : null}
            </dl>
          </Card>
        </div>
      ) : null}

      {/* Honest Status Matrix */}
      <Card
        title="Honest Status Matrix — Working on Testnet vs. Roadmap"
        subtitle="Zero overclaims: every shipped capability is backed by live Testnet transactions; unbuilt items are explicitly listed as Roadmap."
        padding="none"
      >
        <div
          className="meridian-table-region meridian-scroll"
          role="region"
          tabIndex={0}
          aria-label="Honest Status Matrix"
        >
          <table className="meridian-responsive-table w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="w-[30%] px-4 py-3">Capability &amp; Status</th>
                <th className="w-[32%] px-3 py-3">On-Chain Mechanism</th>
                <th className="w-[38%] px-4 py-3">Honest Notes &amp; Limits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {HONEST_STATUS_MATRIX.map((row) => (
                <tr key={row.capability} className="hover:bg-slate-50/60">
                  <td data-label="Capability & Status" className="px-4 py-3.5 align-top">
                    <p className="font-medium text-slate-900">{row.capability}</p>
                    <div className="mt-1.5">
                      <StatusBadge
                        variant={
                          row.status === "Working on Testnet"
                            ? "emerald"
                            : row.status === "Detection / Read-Only"
                              ? "indigo"
                              : "neutral"
                        }
                        dot
                      >
                        {row.status}
                      </StatusBadge>
                    </div>
                  </td>
                  <td
                    data-label="On-Chain Mechanism"
                    className="px-3 py-3.5 align-top font-mono text-[11px] leading-relaxed break-words text-slate-600"
                  >
                    {row.mechanism}
                  </td>
                  <td
                    data-label="Honest Notes & Limits"
                    className="px-4 py-3.5 align-top leading-relaxed text-slate-600"
                  >
                    {row.notes}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Active Account & Current Session Transactions */}
      <Card
        title={
          effectiveScope === "account"
            ? displayedSessionTxs.length > 0
              ? `Recorded Active Account Transactions (${displayedSessionTxs.length})`
              : "Recorded Active Account Transactions"
            : displayedSessionTxs.length > 0
              ? `Current Session Transactions (${displayedSessionTxs.length})`
              : "Current Session Transactions"
        }
        subtitle={
          effectiveScope === "account"
            ? "All live Stellar Testnet transactions recorded in this browser for the currently selected Smart Account"
            : "Live Stellar Testnet transactions executed during this browser tab session for the currently selected Smart Account"
        }
        headerAction={
          activeAccount ? (
            <div
              role="tablist"
              aria-label="Transaction history scope"
              className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-medium"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveScope === "session"}
                onClick={() => {
                  setScopeUserSelected(true);
                  setTxScope("session");
                }}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  effectiveScope === "session"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                This Session ({activeSessionTxs.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveScope === "account"}
                onClick={() => {
                  setScopeUserSelected(true);
                  setTxScope("account");
                }}
                className={`rounded-md px-2.5 py-1 transition-colors ${
                  effectiveScope === "account"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Active Account ({accountTxs.length})
              </button>
            </div>
          ) : null
        }
        padding="none"
      >
        {displayedSessionTxs.length > 0 ? (
          <ul className="divide-y divide-slate-100">
            {displayedSessionTxs.map((tx) => (
              <li
                key={tx.id}
                className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span className="text-sm font-medium text-slate-900">
                      {tx.label}
                    </span>
                    <StatusBadge variant="indigo">{tx.category}</StatusBadge>
                  </div>
                  <p className="text-xs text-slate-500">
                    {tx.ledger ? `Ledger #${tx.ledger.toLocaleString()} · ` : ""}
                    {tx.sponsorMode ? `Sponsor: ${tx.sponsorMode} · ` : ""}
                    {new Date(tx.timestamp).toLocaleString()}
                  </p>
                </div>
                <div className="shrink-0">
                  <TxHashLink hash={tx.hash} explorerUrl={tx.explorerUrl} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-col gap-3 px-5 py-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <p className="leading-relaxed">
              {effectiveScope === "session"
                ? "No transactions executed in this browser tab session yet for the active account. Run any live flow to populate this tab, or inspect prior recorded transactions."
                : "No transactions recorded yet in this browser for the active account. Verified baseline proofs from prior Testnet verification runs are listed below."}
            </p>
            {effectiveScope === "session" && accountTxs.length > 0 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setScopeUserSelected(true);
                  setTxScope("account");
                }}
              >
                View Active Account ({accountTxs.length})
              </Button>
            ) : null}
          </div>
        )}
      </Card>

      {/* Verified Baseline Proofs (Clearly Separated from Current Session) */}
      {proof ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Verified Baseline Proofs
              </h2>
              <p className="text-xs text-slate-500">
                Auditable historical Testnet transactions confirmed during
                Meridian&apos;s baseline verification runs
              </p>
            </div>
            <StatusBadge variant="emerald" dot>
              Auditable on Stellar Expert
            </StatusBadge>
          </div>
          {Object.entries(proof.verifiedProofs).map(([phaseKey, group]) => (
            <Card
              key={phaseKey}
              title={`Verified Baseline Proofs · ${group.label}`}
              subtitle="Auditable baseline transactions confirmed on live Stellar Testnet"
              padding="none"
              headerAction={
                group.smartAccountId ? (
                  <AddressPill
                    address={group.smartAccountId}
                    label="Account"
                    explorerUrl={group.smartAccountExplorerUrl ?? undefined}
                  />
                ) : null
              }
            >
              <ul className="divide-y divide-slate-100">
                {group.transactions.map((tx) => (
                  <li
                    key={tx.txHash}
                    className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span className="text-sm font-medium text-slate-900">
                        {tx.proof}
                      </span>
                    </div>
                    <div className="shrink-0">
                      <TxHashLink hash={tx.txHash} explorerUrl={tx.explorerUrl} />
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default ProofPage;
