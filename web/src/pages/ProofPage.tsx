/**
 * Meridian Phase 4 — Live On-Chain Proof & Honest Status Matrix (`/proof`)
 *
 * Loads live contract deployment verification (`wasmVerifiedOnChain`), Stellar Registry
 * `unverified/` names, WASM SHA-256, SEP-58 `source_sha256`, live relayer & x402 facilitator
 * readiness, verified baseline Stellar Expert tx hashes, and current browser session tx hashes.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ExternalLink,
  RefreshCw,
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
  ActivityRow,
  AddressPill,
  AlertBanner,
  Button,
  Card,
  DetailRow,
  Disclosure,
  EmptyState,
  Expander,
  PageHeader,
  Segmented,
  Skeleton,
  SkeletonRows,
  StatusBadge,
  TxHashLink,
  cx,
  truncateMiddle,
} from "../components/UiPrimitives";
import { ACTIVITY_ICONS } from "../components/activityIcons";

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

  const [openRow, setOpenRow] = useState<string | null>(null);
  const firstLoad = loading && !proof;
  const operational = Boolean(relayerStatus?.ready && x402Info?.ready);

  const facts: Array<{ label: string; value: ReactNode; detail: ReactNode; pending: boolean }> = [
    {
      label: "Contracts verified",
      value: proof ? `${verifiedCount} of ${totalContracts}` : "—",
      detail: "WASM hash matched on-chain",
      pending: firstLoad,
    },
    {
      label: "Network",
      value: proof ? `Protocol ${proof.network.protocolVersion}` : "—",
      detail: ledger ? `Ledger ${ledger.toLocaleString()}` : "Testnet",
      pending: firstLoad,
    },
    {
      label: "Relayer and x402",
      value: operational ? "Operational" : relayerStatus?.ready ? "Relayer live" : loading ? "Checking" : "Unavailable",
      detail: x402Info?.facilitator.mode || "—",
      pending: loading && !relayerStatus,
    },
    {
      label: "Source archive",
      value: proof ? `${proof.sep58.filesArchived} files` : "—",
      detail: proof ? truncateMiddle(proof.sep58.sourceSha256, 8, 6) : "SEP-58",
      pending: firstLoad,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Proof"
        subtitle="Deployed contracts, recorded transactions, and what isn't built yet."
        actions={
          <Button
            variant="outline"
            size="sm"
            loading={loading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadAll()}
          >
            Verify again
          </Button>
        }
      />

      {error ? (
        <AlertBanner tone="error" title="Couldn't load the proof manifest">
          {error}
        </AlertBanner>
      ) : null}

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line lg:grid-cols-4">
        {facts.map((fact) => (
          <div key={fact.label} className="min-w-0 bg-surface p-4">
            <dt className="text-xs text-subtle">{fact.label}</dt>
            {fact.pending ? (
              <dd className="mt-2 space-y-2">
                <Skeleton className="h-5 w-24" />
                <Skeleton className="h-3 w-32" />
              </dd>
            ) : (
              <dd className="mt-1 animate-fade">
                <span className="block text-lg font-semibold tracking-[-0.01em] tabular-nums text-ink">
                  {fact.value}
                </span>
                <span className="block truncate text-xs text-subtle">{fact.detail}</span>
              </dd>
            )}
          </div>
        ))}
      </dl>

      <Card
        title="Deployed contracts"
        padding="none"
        headerAction={
          proof ? (
            <a
              href={proof.stellarRegistry.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="link inline-flex items-center gap-1 text-[13px]"
            >
              Stellar Registry ({proof.stellarRegistry.namespace}/)
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : null
        }
      >
        {firstLoad ? (
          <SkeletonRows rows={5} label="Verifying contract hashes" className="px-5" />
        ) : proof ? (
          <ul className="stagger divide-y divide-line">
            {proof.contracts.map((c) => (
              <li key={c.contractId} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-ink">{c.name}</p>
                    <StatusBadge variant={c.wasmVerifiedOnChain ? "emerald" : "amber"} dot>
                      {c.wasmVerifiedOnChain ? "Verified" : "Unchecked"}
                    </StatusBadge>
                  </div>
                  <p className="mt-0.5 text-xs leading-relaxed text-subtle">{c.role}</p>
                  <p className="mono-num mt-0.5 text-xs text-subtle">{c.registryName}</p>
                </div>
                <div className="flex flex-wrap gap-2 md:shrink-0 md:flex-col md:items-end">
                  <AddressPill label="ID" address={c.contractId} explorerUrl={c.explorerUrl} prefixChars={5} suffixChars={4} />
                  {c.wasmSha256 ? (
                    <AddressPill label="WASM" address={c.wasmSha256} prefixChars={5} suffixChars={4} />
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Unavailable" description="Press Verify again to retry." />
        )}
      </Card>

      <Card
        title="Your transactions"
        padding="none"
        headerAction={
          activeAccount ? (
            <Segmented
              ariaLabel="Transaction history scope"
              value={effectiveScope}
              onChange={(scope) => {
                setScopeUserSelected(true);
                setTxScope(scope);
              }}
              options={[
                { value: "session", label: "This session", count: activeSessionTxs.length },
                { value: "account", label: "This account", count: accountTxs.length },
              ]}
            />
          ) : null
        }
      >
        {displayedSessionTxs.length > 0 ? (
          <ul key={effectiveScope} className="meridian-scroll stagger max-h-[420px] divide-y divide-line overflow-y-auto">
            {displayedSessionTxs.map((tx) => {
              const Icon = ACTIVITY_ICONS[tx.category] ?? ShieldCheck;
              return (
                <ActivityRow
                  key={tx.id}
                  icon={<Icon className="h-4 w-4" />}
                  title={tx.label}
                  meta={`${tx.ledger ? `Ledger ${tx.ledger.toLocaleString()} · ` : ""}${tx.sponsorMode ? `Sponsor ${tx.sponsorMode} · ` : ""}${new Date(tx.timestamp).toLocaleString()}`}
                  trailing={<TxHashLink hash={tx.hash} explorerUrl={tx.explorerUrl} compact />}
                />
              );
            })}
          </ul>
        ) : (
          <EmptyState
            title={effectiveScope === "session" ? "Nothing run in this tab yet" : "Nothing recorded yet"}
            description="Transactions you make appear here. Verified runs from before are listed below."
            action={
              effectiveScope === "session" && accountTxs.length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setScopeUserSelected(true);
                    setTxScope("account");
                  }}
                >
                  Show this account ({accountTxs.length})
                </Button>
              ) : undefined
            }
          />
        )}
      </Card>

      {proof
        ? Object.entries(proof.verifiedProofs).map(([phaseKey, group]) => (
            <Disclosure
              key={phaseKey}
              title={group.label}
              meta={`${group.transactions.length} verified transactions`}
            >
              {group.smartAccountId ? (
                <AddressPill
                  address={group.smartAccountId}
                  label="Account"
                  explorerUrl={group.smartAccountExplorerUrl ?? undefined}
                />
              ) : null}
              <ul className="mt-2 divide-y divide-line">
                {group.transactions.map((tx) => (
                  <li key={tx.txHash} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <span className="flex min-w-0 items-start gap-2 text-[13px] text-ink">
                      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
                      {tx.proof}
                    </span>
                    <TxHashLink hash={tx.txHash} explorerUrl={tx.explorerUrl} compact className="sm:shrink-0" />
                  </li>
                ))}
              </ul>
            </Disclosure>
          ))
        : null}

      <Card
        title="What works, and what doesn't yet"
        subtitle="Shipped features are backed by live Testnet transactions. The rest is marked roadmap."
        padding="none"
      >
        <ul className="divide-y divide-line">
          {HONEST_STATUS_MATRIX.map((row) => {
            const open = openRow === row.capability;
            return (
              <li key={row.capability}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenRow(open ? null : row.capability)}
                  className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-sunken/60"
                >
                  <span
                    className={cx(
                      "h-2 w-2 shrink-0 rounded-full",
                      row.status === "Working on Testnet"
                        ? "bg-ok"
                        : row.status === "Detection / Read-Only"
                          ? "bg-accent"
                          : "border border-subtle"
                    )}
                  />
                  <span className="min-w-0 flex-1 text-[13px] font-medium text-ink">{row.capability}</span>
                  <span className="hidden text-xs text-subtle sm:block">{row.status}</span>
                  <ChevronDown
                    className={cx("h-4 w-4 shrink-0 text-subtle transition-transform duration-300", open && "rotate-180")}
                  />
                </button>
                <Expander open={open}>
                  <div className="space-y-2 pr-5 pb-4 pl-10 text-[13px] leading-relaxed">
                    <p className="text-xs font-medium text-subtle sm:hidden">{row.status}</p>
                    <p className="mono-num text-xs break-words text-subtle">{row.mechanism}</p>
                    <p className="text-muted">{row.notes}</p>
                  </div>
                </Expander>
              </li>
            );
          })}
        </ul>
      </Card>

      {proof ? (
        <Disclosure title="Build verification and dependencies">
          <div className="divide-y divide-line">
            <DetailRow label="source_sha256">
              <AddressPill address={proof.sep58.sourceSha256} prefixChars={10} suffixChars={8} />
            </DetailRow>
            <DetailRow label="Files archived">{proof.sep58.filesArchived}</DetailRow>
            <DetailRow label="OZ smart account WASM">
              <AddressPill address={proof.openZeppelin.smartAccountWasmHash} prefixChars={8} suffixChars={6} />
            </DetailRow>
            <DetailRow label="OZ WebAuthn verifier">
              <AddressPill
                address={proof.openZeppelin.webauthnVerifier.contractId}
                explorerUrl={proof.openZeppelin.webauthnVerifier.explorerUrl}
              />
            </DetailRow>
            <DetailRow label="OZ Ed25519 verifier">
              <AddressPill
                address={proof.openZeppelin.ed25519Verifier.contractId}
                explorerUrl={proof.openZeppelin.ed25519Verifier.explorerUrl}
              />
            </DetailRow>
            {proof.parityDeFiRouter ? (
              <DetailRow label="DeFi router (parity pool)">
                <AddressPill
                  address={proof.parityDeFiRouter.contractId}
                  explorerUrl={proof.parityDeFiRouter.explorerUrl}
                />
              </DetailRow>
            ) : null}
          </div>
          <p className="mt-3 text-xs text-subtle">Verify locally</p>
          <pre className="meridian-scroll mt-1 overflow-x-auto rounded-lg bg-sunken px-3 py-2 text-xs text-ink">
            {proof.sep58.reproducibleCommand}
          </pre>
        </Disclosure>
      ) : null}
    </div>
  );
}

export default ProofPage;
