/**
 * Meridian Phase 4 — Live On-Chain Proof & Honest Status Matrix (`/proof`)
 *
 * Loads live contract deployment verification (`verificationStatus`, `localBuildPresent`,
 * `manifestMatched`, `publishedWasmSha256`), Stellar Registry `unverified/` names,
 * WASM SHA-256, SEP-58 `source_sha256`, live relayer & x402 facilitator readiness,
 * fixed baseline Stellar Expert tx hashes, and current browser session tx hashes.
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
  type WasmVerificationStatus,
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
  type StatusBadgeVariant,
} from "../components/UiPrimitives";
import { ACTIVITY_ICONS } from "../components/activityIcons";

interface HonestStatusRow {
  capability: string;
  status: "Working on Testnet" | "Roadmap (Not in MVP)";
  mechanism: string;
  notes: string;
}

const HONEST_STATUS_MATRIX: HonestStatusRow[] = [
  {
    capability: "Canonical OpenZeppelin v0.8.0 Smart Accounts",
    status: "Working on Testnet",
    mechanism:
      "WASM c514d35e... · Default Ed25519 Testnet session + optional WebAuthn Passkey + JSON backup/restore",
    notes:
      "Default onboarding deploys a gasless Testnet Ed25519 Smart Account (stored in browser localStorage with JSON export/restore). Hardware-backed WebAuthn Passkeys are supported as an optional flow (smart-account-kit is pre-1.0).",
  },
  {
    capability: "Protocol 30 CAP-87 ML-DSA-65 Post-Quantum Recovery",
    status: "Working on Testnet",
    mechanism:
      "MeridianMlDsaVerifier (sha256(pk) + 3,309-byte ML-DSA-65 signature / 5,261-byte sigData incl. 1,952-byte public key, context meridian-mldsa-v1) + safe rotation & rule removal",
    notes:
      "Registers a CAP-87 post-quantum signing rule alongside Rule #0 (proves native Protocol 30 ML-DSA-65 verification on live USDC transfers; Rule #0 remains Ed25519 or Passkey (secp256r1) unless removed/replaced).",
  },
  {
    capability: "x402-Compatible Zero-Event Agent Spending Policy",
    status: "Working on Testnet",
    mechanism:
      "MeridianAgentPolicy (inline edit limits, revoke, rule removal) + zero-secret browser-signed HTTP 402 APIs",
    notes:
      "Browser signs prepared Soroban AuthEntries locally (legacy HTTP raw secret mode removed from /api/x402/agent/pay). Policy emits 0 events in enforce() and enforces #4019 & #4009. The /agents page demonstrates real on-chain limits via UI-triggered API payments (no background LLM runs autonomously).",
  },
  {
    capability: "Protocol 30 CAP-84 W... Muxed Invoicing & Reconciliation",
    status: "Working on Testnet",
    mechanism:
      "InvoiceRouter (create, cancel, pay_invoice, owner-attested record_muxed_settlement) + live RPC getEvents scanner",
    notes:
      "CAP-84 W... & SEP-7 QR support varies across Testnet wallets and is verified live via direct SAC transfer and the disclosed Testnet client payer faucet. Reconcile calls owner-attested record_muxed_settlement after live RPC getEvents inspection (Soroban contracts cannot read historical SAC transfers directly; tx-hash replay is blocked via #5010).",
  },
  {
    capability: "Live 3-Oracle Fail-Closed Median & Spread Guard",
    status: "Working on Testnet",
    mechanism:
      "OracleGuard (admin-configured feeds) — USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy · EURC: Reflector CEX + Reflector FX + Chainlink Proxy",
    notes:
      "Enforces quorum, spread bps, and 24h heartbeat freshness fail-closed on-chain. Disclosure: OracleGuard has an admin address for feed configuration (unlike zero-admin MeridianDeFiRouter), EURC shares the Reflector provider across CEX/FX feeds, and Chainlink operates via a Testnet proxy.",
  },
  {
    capability: "Live XOXNO Circle-USDC Yield Buffer",
    status: "Working on Testnet",
    mechanism:
      "MeridianDeFiRouter (immutable, zero-admin) -> XOXNO Testnet Lending Hub 1 Core",
    notes:
      "Non-custodial, zero-admin routing supporting liquid buffer, custom supply amount, renew_position TTL extension, and partial/MAX_I128 full exit straight back to your Smart Account.",
  },
  {
    capability: "Oracle-Guarded USDC -> EURC Soroswap Swap-and-Pay",
    status: "Working on Testnet",
    mechanism:
      "MeridianDeFiRouter + OracleGuard + Canonical Soroswap v1 + dynamic live amount/capacity quotes",
    notes:
      "Skewed public Testnet pool fails closed (#7021); seeded parity Testnet pool + disclosed Testnet supplier helper faucet demonstrate live Circle EURC settlement with honest per-amount quotes and live pool capacity limits.",
  },
  {
    capability: "Testnet Helper Faucets & Baseline Proof History",
    status: "Working on Testnet",
    mechanism:
      "Disclosed Testnet helpers (/api/faucet/*) + fixed baseline Stellar Expert tx manifests",
    notes:
      "Single-user Testnet evaluation uses disclosed helper faucets (treasury USDC faucet, remote client invoice payer, reusable EURC supplier, seeded parity pool) protected by loopback dev binding and stricter IP/contract rate limits. Historical Phase 1–3 proof lists below are fixed verified baseline runs.",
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
      "Prototype runs strictly on Stellar Testnet with unaudited contracts published under unverified/ on Stellar Registry.",
  },
];

function getVerificationBadge(status?: WasmVerificationStatus): {
  variant: StatusBadgeVariant;
  label: string;
} {
  switch (status) {
    case "matched_local":
      return { variant: "emerald", label: "Matched local build" };
    case "matched_manifest":
      return {
        variant: "indigo",
        label: "On-chain (manifest matched · local build not compared)",
      };
    case "mismatch":
      return { variant: "rose", label: "Mismatch" };
    case "missing_on_chain":
      return { variant: "rose", label: "Missing on-chain" };
    case "not_compared":
    default:
      return { variant: "amber", label: "Not compared" };
  }
}

export function ProofPage() {
  const { activeAccount, accountTxs, currentSessionTxs, healthLedger, refreshHealth } = useMeridian();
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

  const effectiveScope: "session" | "account" =
    !scopeUserSelected &&
    activeSessionTxs.length === 0 &&
    accountTxs.length > 0
      ? "account"
      : txScope;
  const displayedSessionTxs =
    effectiveScope === "account" ? accountTxs : activeSessionTxs;

  const loadAll = useCallback(
    async (fresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const [proofRes, relayerRes, x402Res] = await Promise.allSettled([
          fetchProofManifest(fresh),
          fetchRelayerStatus(),
          fetchX402Info(),
        ]);

        if (fresh) {
          void refreshHealth();
        }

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
    },
    [refreshHealth]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const displayedContracts = proof
    ? [
        ...proof.contracts.map((c) =>
          c.key === "defiRouter"
            ? {
                ...c,
                name: "MeridianDeFiRouter (Yield & Skewed-Pool Guard)",
                role: "Zero-Admin XOXNO Lending Yield Router (/grow) & Public Skewed-Pool #7021 Guard Demo (/pay)",
              }
            : c
        ),
        ...(proof.parityDeFiRouter
          ? [
              {
                key: "parityDeFiRouter",
                name: "MeridianDeFiRouter (Parity Swap Router)",
                contractId: proof.parityDeFiRouter.contractId,
                explorerUrl: proof.parityDeFiRouter.explorerUrl,
                registryName: "Same WASM as unverified/meridian-defi-router",
                role: "Zero-Admin Oracle-Guarded USDC -> EURC Soroswap Router (invoked by live /pay)",
                wasmSha256: proof.parityDeFiRouter.onChainWasmSha256,
                onChainWasmSha256: proof.parityDeFiRouter.onChainWasmSha256,
                publishedWasmSha256: proof.parityDeFiRouter.publishedWasmSha256,
                localBuildPresent: proof.parityDeFiRouter.localBuildPresent,
                manifestMatched: proof.parityDeFiRouter.manifestMatched,
                verificationStatus: proof.parityDeFiRouter.verificationStatus,
              },
            ]
          : []),
      ]
    : [];

  const totalCrates = proof?.contracts.length || 5;
  const totalInstances = displayedContracts.length || 6;
  const localVerifiedCount = displayedContracts.filter(
    (c) => c.verificationStatus === "matched_local"
  ).length;
  const manifestMatchedCount = displayedContracts.filter(
    (c) => c.verificationStatus === "matched_manifest"
  ).length;
  const mismatchCount = displayedContracts.filter(
    (c) =>
      c.verificationStatus === "mismatch" ||
      c.verificationStatus === "missing_on_chain"
  ).length;
  const onChainPresentCount = displayedContracts.filter((c) =>
    Boolean(c.onChainWasmSha256)
  ).length;

  let contractFactLabel = "Contracts on-chain";
  let contractFactValue = "—";
  let contractFactDetail = "Comparing on-chain WASM hashes";

  if (proof) {
    if (mismatchCount > 0) {
      contractFactLabel = "WASM verification";
      contractFactValue = `${mismatchCount} of ${totalInstances} mismatch`;
      contractFactDetail = `${localVerifiedCount} local · ${manifestMatchedCount} manifest matched`;
    } else if (localVerifiedCount === totalInstances) {
      contractFactLabel = "Contracts verified";
      contractFactValue = `${localVerifiedCount} of ${totalInstances} instances`;
      contractFactDetail = `${totalCrates} crates · local .wasm matched`;
    } else if (localVerifiedCount > 0) {
      contractFactLabel = "Contracts verified";
      contractFactValue = `${localVerifiedCount} of ${totalInstances} local verified`;
      contractFactDetail = `${manifestMatchedCount} more matched published manifest`;
    } else if (manifestMatchedCount === totalInstances) {
      contractFactLabel = "Contracts on-chain";
      contractFactValue = `${manifestMatchedCount} of ${totalInstances} instances`;
      contractFactDetail = `${totalCrates} crates · manifest matched (no local build)`;
    } else {
      contractFactLabel = "Contracts on-chain";
      contractFactValue = `${onChainPresentCount} of ${totalInstances} instances`;
      contractFactDetail = `${totalCrates} crates · local build not compared`;
    }
  }

  const [openRow, setOpenRow] = useState<string | null>(null);
  const firstLoad = loading && !proof;
  const operational = Boolean(relayerStatus?.ready && x402Info?.ready);
  const ledgerLag =
    healthLedger && ledger && healthLedger > ledger ? healthLedger - ledger : 0;

  const facts: Array<{ label: string; value: ReactNode; detail: ReactNode; pending: boolean }> = [
    {
      label: contractFactLabel,
      value: contractFactValue,
      detail: contractFactDetail,
      pending: firstLoad,
    },
    {
      label: "Network",
      value: proof ? `Protocol ${proof.network.protocolVersion}` : "—",
      detail: ledger
        ? ledgerLag > 2
          ? `Snapshot #${ledger.toLocaleString()} (${ledgerLag} behind live)`
          : `Snapshot #${ledger.toLocaleString()} (15s cache)`
        : "Testnet",
      pending: firstLoad,
    },
    {
      label: "Relayer and x402",
      value: operational ? "Operational" : relayerStatus?.ready ? "Relayer live" : loading ? "Checking" : "Unavailable",
      detail: x402Info?.facilitator.mode || "—",
      pending: loading && !relayerStatus,
    },
    {
      label: "Source archive (v0.1.0)",
      value: proof ? `${proof.sep58.filesArchived} files` : "—",
      detail: proof
        ? `Publish baseline · ${truncateMiddle(proof.sep58.sourceSha256, 6, 4)}`
        : "SEP-58",
      pending: firstLoad,
    },
  ];

  const parityBadge = proof?.parityDeFiRouter?.verificationStatus
    ? getVerificationBadge(proof.parityDeFiRouter.verificationStatus)
    : null;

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
            onClick={() => void loadAll(true)}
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
        subtitle={
          proof && localVerifiedCount < totalInstances
            ? "5 Soroban crates deployed as 6 Testnet instances (MeridianDeFiRouter is immutable and deployed twice from the same WASM: Yield/Skewed Guard + Parity Swap). Self-published under unverified/meridian-*; hosted Docker omits Rust target/ so live Render compares against the published manifest."
            : proof
              ? "5 Soroban crates deployed as 6 Testnet instances (MeridianDeFiRouter deployed twice from the same WASM). Self-published under unverified/meridian-*; local .wasm bytes matched on-chain hashes directly."
              : undefined
        }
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
          <SkeletonRows rows={6} label="Verifying contract hashes" className="px-5" />
        ) : proof ? (
          <ul className="stagger divide-y divide-line">
            {displayedContracts.map((c) => {
              const badge = getVerificationBadge(c.verificationStatus);
              const displayedWasm = c.onChainWasmSha256 || c.wasmSha256;
              return (
                <li key={c.contractId} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-ink">{c.name}</p>
                      <StatusBadge variant={badge.variant} dot>
                        {badge.label}
                      </StatusBadge>
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-subtle">{c.role}</p>
                    <p className="mono-num mt-0.5 text-xs text-subtle">
                      {c.registryName}
                      {c.localBuildPresent ? " · local build present" : ""}
                      {!c.localBuildPresent && c.manifestMatched ? " · manifest hash matched" : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 md:shrink-0 md:flex-col md:items-end">
                    <AddressPill label="ID" address={c.contractId} explorerUrl={c.explorerUrl} prefixChars={5} suffixChars={4} />
                    {displayedWasm ? (
                      <AddressPill label="On-chain WASM" address={displayedWasm} prefixChars={5} suffixChars={4} />
                    ) : null}
                    {c.verificationStatus === "mismatch" && c.publishedWasmSha256 ? (
                      <AddressPill label="Manifest" address={c.publishedWasmSha256} prefixChars={5} suffixChars={4} />
                    ) : null}
                  </div>
                </li>
              );
            })}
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
            description="Transactions you make appear here. Fixed historical baseline runs are listed below."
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
              meta={`Fixed baseline · ${group.transactions.length} transactions`}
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
        subtitle="Shipped Testnet capabilities, explicit trust boundaries & demo helpers, and roadmap items."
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
            <DetailRow label="SEP-58 snapshot">
              <span className="text-right text-xs text-muted">
                {proof.sep58.snapshotLabel || "v0.1.0 contract-publish baseline"}
              </span>
            </DetailRow>
            <DetailRow label="source_sha256">
              <AddressPill address={proof.sep58.sourceSha256} prefixChars={10} suffixChars={8} />
            </DetailRow>
            <DetailRow label="Files archived (v0.1.0)">{proof.sep58.filesArchived}</DetailRow>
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
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  {parityBadge ? (
                    <StatusBadge variant={parityBadge.variant} dot>
                      {parityBadge.label}
                    </StatusBadge>
                  ) : null}
                  <AddressPill
                    address={proof.parityDeFiRouter.contractId}
                    explorerUrl={proof.parityDeFiRouter.explorerUrl}
                  />
                </span>
              </DetailRow>
            ) : null}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-subtle">
            Registry entries use <code className="mono-num">unverified/meridian-*</code>{" "}
            (self-published manifest). Hosted Docker omits <code className="mono-num">target/</code>{" "}
            to stay lean, so live Render reports{" "}
            <span className="font-medium text-muted">
              On-chain (manifest matched · local build not compared)
            </span>
            . Rebuild all 5 crates from source and compare local <code className="mono-num">.wasm</code>{" "}
            SHA-256 hashes directly against live Stellar Testnet RPC (Windows publish host: 6/6
            instances exact; Linux CI: 2/5 cross-OS exact + 3/5 identical byte size with OS
            path-separator hash drift):
          </p>
          <pre className="meridian-scroll mt-1.5 overflow-x-auto rounded-lg bg-sunken px-3 py-2 text-xs text-ink">
            npm run verify:wasm:build
          </pre>
          <p className="mt-2.5 text-xs leading-relaxed text-subtle">
            Verify SEP-58 deterministic source archive at current HEAD:
          </p>
          <pre className="meridian-scroll mt-1.5 overflow-x-auto rounded-lg bg-sunken px-3 py-2 text-xs text-ink">
            {proof.sep58.reproducibleCommand}
          </pre>
        </Disclosure>
      ) : null}
    </div>
  );
}

export default ProofPage;
