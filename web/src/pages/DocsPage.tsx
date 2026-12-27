/**
 * Meridian — Standalone Full-Width Technical Documentation (`/docs`)
 *
 * Dedicated distraction-free documentation shell (no main app sidebar):
 * - Sticky topbar with a single prominent "Back to Meridian" button (`/`),
 *   compact search (single clear button, snippet previews), and ThemeSwitcher.
 * - Interactive animated Protocol 30 architecture & protocol motion graphics
 *   (`DocsDiagrams.tsx`) with Pause/Play accessibility controls.
 * - Full WCAG contrast in both Light and Dark themes, zero clipped diagrams,
 *   and live `/api/proof` synchronization for real-time on-chain verification.
 */

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileCode2,
  Info,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import { useMeridian } from "../context/MeridianContext";
import type {
  ProofContractItem,
  ProofManifestData,
  WasmVerificationStatus,
} from "../lib/api";
import { contractExplorerUrl } from "../lib/stellar";
import {
  AddressPill,
  EmptyState,
  StatusBadge,
  truncateMiddle,
  type StatusBadgeVariant,
} from "../components/UiPrimitives";
import { ThemeSwitcher } from "../components/ThemeSwitcher";
import { DocInteractiveDiagram } from "../components/DocsDiagrams";
import {
  API_ROUTES,
  DOC_CHAPTERS,
  SEP58_ARCHIVE_META,
  VERIFIED_CONTRACTS,
  type DocApiRoute,
  type DocBlock,
  type DocCallout,
  type DocChapter,
  type DocContractSpec,
  type DocStatusItem,
  type DocSubsection,
  type DocTable,
} from "../data/docsContent";

// ============================================================================
// Search Indexing & Snippet Extraction (Clean Snippets, Zero Whole-Section Bloat)
// ============================================================================

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectSubsectionSearchText(sub: DocSubsection): string {
  const parts: string[] = [sub.title, ...sub.keywords];

  for (const block of sub.blocks) {
    switch (block.type) {
      case "paragraph":
        parts.push(block.text);
        break;
      case "bullets":
        for (const item of block.items) {
          parts.push(item.lead, item.text);
        }
        break;
      case "callout":
        parts.push(block.callout.title, block.callout.body);
        break;
      case "code":
        parts.push(block.block.title ?? "", block.block.code);
        break;
      case "ascii":
        parts.push(block.title, block.diagram);
        break;
      case "diagram":
        parts.push(block.title, block.summary);
        break;
      case "table":
        parts.push(block.caption ?? "", ...block.headers, ...block.rows.flat());
        break;
      case "contracts":
        for (const c of VERIFIED_CONTRACTS) {
          parts.push(
            c.name,
            c.contractId,
            c.registryName,
            c.wasmFile,
            c.wasmSha256,
            c.errorRange,
            c.summary,
            ...c.entrypoints.flatMap((e) => [e.signature, e.description])
          );
        }
        break;
      case "apiRoutes":
        for (const r of API_ROUTES) {
          parts.push(
            r.method,
            r.path,
            r.group,
            r.summary,
            r.requestShape ?? "",
            r.responseShape
          );
        }
        break;
      case "statusMatrix":
        for (const item of block.items) {
          parts.push(item.capability, item.status, item.notes);
        }
        break;
      case "actionLinks":
        for (const link of block.links) {
          parts.push(link.label, link.description, link.to);
        }
        break;
    }
  }

  return parts.join(" ").replace(/\s+/g, " ").trim();
}

const SUBSECTION_RAW_TEXT = new Map<string, string>();
const SUBSECTION_LOWER_TEXT = new Map<string, string>();
for (const chapter of DOC_CHAPTERS) {
  for (const sub of chapter.subsections) {
    const key = `${chapter.id}:${sub.id}`;
    const raw = collectSubsectionSearchText(sub);
    SUBSECTION_RAW_TEXT.set(key, raw);
    SUBSECTION_LOWER_TEXT.set(key, raw.toLowerCase());
  }
}

function extractMatchSnippet(rawText: string, query: string): string {
  const lower = rawText.toLowerCase();
  const qLower = query.toLowerCase();
  let idx = lower.indexOf(qLower);
  if (idx < 0) {
    const firstTok = qLower.split(" ").find((t) => t.length > 0) ?? "";
    idx = firstTok ? lower.indexOf(firstTok) : 0;
  }
  const start = Math.max(0, idx - 80);
  const end = Math.min(rawText.length, idx + qLower.length + 140);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < rawText.length ? "…" : "";
  return `${prefix}${rawText.slice(start, end).trim()}${suffix}`;
}

function HighlightedSnippet({
  snippet,
  query,
}: {
  snippet: string;
  query: string;
}) {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return <>{snippet}</>;

  const rx = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
  const parts = snippet.split(rx);
  return (
    <>
      {parts.map((part, i) =>
        tokens.some((t) => t.toLowerCase() === part.toLowerCase()) ? (
          <mark
            key={i}
            className="rounded bg-indigo-100 px-1 py-0.25 font-semibold text-[#1E3A8A]"
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

// ============================================================================
// Modular Prose Renderers
// ============================================================================

function CopyButton({
  value,
  label = "Copy",
  dark = false,
}: {
  value: string;
  label?: string;
  dark?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
        dark
          ? "border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700 hover:text-white"
          : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900"
      }`}
      aria-label={label}
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-500" />
          <span>Copied</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

function DocCalloutBox({ callout }: { callout: DocCallout }) {
  const styles =
    callout.tone === "fail-closed"
      ? {
          wrap: "border-rose-200 bg-rose-50/70 text-rose-950",
          badge: "bg-rose-100 text-rose-800 border-rose-200",
          label: "Fail-Closed",
          Icon: AlertTriangle,
          iconColor: "text-rose-600",
        }
      : callout.tone === "security"
        ? {
            wrap: "border-emerald-200 bg-emerald-50/70 text-emerald-950",
            badge: "bg-emerald-100 text-emerald-800 border-emerald-200",
            label: "Security",
            Icon: Shield,
            iconColor: "text-emerald-700",
          }
        : {
            wrap: "border-indigo-200 bg-indigo-50/60 text-slate-900",
            badge: "bg-indigo-100 text-[#1E3A8A] border-indigo-200",
            label: "Note",
            Icon: Info,
            iconColor: "text-[#1E3A8A]",
          };

  const Icon = styles.Icon;

  return (
    <div className={`min-w-0 rounded-xl border p-4 ${styles.wrap}`}>
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${styles.iconColor}`} />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${styles.badge}`}
            >
              {styles.label}
            </span>
            <p className="text-sm font-semibold leading-snug">{callout.title}</p>
          </div>
          <p className="text-sm leading-relaxed">{callout.body}</p>
        </div>
      </div>
    </div>
  );
}

function DocCodeSnippet({
  title,
  language,
  code,
}: {
  title?: string;
  language: string;
  code: string;
}) {
  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950 shadow-xs">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="truncate text-xs font-medium text-slate-300">
            {title || language.toUpperCase()}
          </span>
        </div>
        <CopyButton value={code} label="Copy" dark />
      </div>
      <div className="max-w-full overflow-x-auto p-3.5">
        <pre className="font-mono text-xs leading-relaxed text-slate-100 whitespace-pre">
          <code>{code}</code>
        </pre>
      </div>
    </div>
  );
}

function DocAsciiDiagram({
  title,
  diagram,
}: {
  title: string;
  diagram: string;
}) {
  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-3.5 py-2">
        <span className="truncate text-xs font-semibold text-slate-700">
          {title}
        </span>
        <CopyButton value={diagram} label="Copy" />
      </div>
      <div className="max-w-full overflow-x-auto bg-slate-50/40 p-4">
        <pre className="font-mono text-[11px] leading-[1.45] text-slate-800 whitespace-pre sm:text-xs">
          <code>{diagram}</code>
        </pre>
      </div>
    </div>
  );
}

function DocDataTable({ table }: { table: DocTable }) {
  const monoSet = new Set(table.monoColumns ?? []);
  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white">
      {table.caption ? (
        <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-2.5 text-xs font-semibold text-slate-700">
          {table.caption}
        </div>
      ) : null}
      <div
        className="meridian-table-region meridian-scroll"
        role="region"
        tabIndex={0}
        aria-label={table.caption || "Documentation reference table"}
      >
        <table className="meridian-responsive-table w-full border-collapse text-left text-xs sm:text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {table.headers.map((header) => (
                <th key={header} className="px-3.5 py-2.5">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {table.rows.map((row, rIdx) => (
              <tr
                key={`${rIdx}-${row[0]}`}
                className="align-top transition-colors hover:bg-slate-50/70"
              >
                {row.map((cell, cIdx) => {
                  const isMono = monoSet.has(cIdx);
                  const keepSingleLine = isMono && cell.length <= 12;
                  return (
                    <td
                      key={cIdx}
                      data-label={table.headers[cIdx] ?? ""}
                      className={`px-3.5 py-2.5 leading-relaxed ${
                        isMono
                          ? `mono-num font-medium text-slate-900 ${
                              keepSingleLine ? "whitespace-nowrap" : "break-words"
                            }`
                          : "break-words text-slate-700"
                      }`}
                    >
                      {cell}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function getDocsVerificationBadge(status?: WasmVerificationStatus): {
  variant: StatusBadgeVariant;
  label: string;
} {
  switch (status) {
    case "matched_local":
      return { variant: "emerald", label: "Matched Local Build" };
    case "matched_manifest":
      return {
        variant: "indigo",
        label: "On-Chain (Manifest Matched · Local Not Compared)",
      };
    case "mismatch":
      return { variant: "rose", label: "WASM Mismatch" };
    case "missing_on_chain":
      return { variant: "rose", label: "Missing On-Chain" };
    case "not_compared":
    default:
      return { variant: "amber", label: "Local Build Not Compared" };
  }
}

function ContractsReferenceGrid({
  proof,
  liveContractIds,
}: {
  proof: ProofManifestData | null;
  liveContractIds: Record<string, string | undefined>;
}) {
  const proofByKey = useMemo(() => {
    const map = new Map<string, ProofContractItem>();
    for (const item of proof?.contracts ?? []) {
      map.set(item.key, item);
    }
    return map;
  }, [proof]);

  const sep58Sha = proof?.sep58?.sourceSha256 ?? SEP58_ARCHIVE_META.sourceSha256;
  const sep58Files = proof?.sep58?.filesArchived ?? SEP58_ARCHIVE_META.filesArchived;
  const registryId =
    proof?.stellarRegistry?.contractId ?? SEP58_ARCHIVE_META.registryContractId;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#1E3A8A]" />
              <span className="text-xs font-semibold uppercase tracking-wider text-[#1E3A8A]">
                Stellar Registry &amp; SEP-58 Reproducible Source Archive
              </span>
              {proof ? (
                <StatusBadge variant="emerald" dot>
                  Live RPC Synced · Ledger #{proof.network.latestLedger.toLocaleString()}
                </StatusBadge>
              ) : null}
            </div>
            <p className="text-xs leading-relaxed text-slate-700">
              All 5 Soroban contract crates (deployed as 6 Testnet instances —{" "}
              <code className="mono-num font-medium text-slate-900">MeridianDeFiRouter</code> is
              immutable and deployed twice from the same WASM) are registered &amp; WASM-published
              (v0.1.0) in the{" "}
              <code className="mono-num font-medium text-slate-900">unverified/</code>{" "}
              namespace on Stellar Registry{" "}
              <span className="mono-num font-medium text-slate-900">
                {truncateMiddle(registryId, 8, 6)}
              </span>
              . SEP-58 baseline snapshot ({sep58Files} files):{" "}
              <span className="mono-num font-medium text-slate-900 break-all">
                {truncateMiddle(sep58Sha, 14, 10)}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <CopyButton value={sep58Sha} label="Copy SEP-58 SHA-256" />
            <Link
              to="/proof"
              className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white px-2.5 py-1 text-xs font-medium text-[#1E3A8A] transition-colors hover:bg-indigo-50"
            >
              <span>Live /proof</span>
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </div>

      {VERIFIED_CONTRACTS.map((spec: DocContractSpec) => {
        const liveProofItem = proofByKey.get(spec.key);
        const contractId =
          liveProofItem?.contractId || liveContractIds[spec.key] || spec.contractId;
        const wasmSha =
          liveProofItem?.onChainWasmSha256 ||
          liveProofItem?.wasmSha256 ||
          (spec.key === "defiRouterParity"
            ? proof?.parityDeFiRouter?.onChainWasmSha256
            : null) ||
          spec.wasmSha256;
        const liveStatus: WasmVerificationStatus | undefined =
          spec.key === "defiRouterParity"
            ? proof?.parityDeFiRouter?.verificationStatus
            : liveProofItem?.verificationStatus;
        const statusBadge = liveStatus
          ? getDocsVerificationBadge(liveStatus)
          : null;
        const explorerHref =
          liveProofItem?.explorerUrl || contractExplorerUrl(contractId);

        return (
          <div
            key={spec.key}
            className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5"
          >
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <FileCode2 className="h-4 w-4 shrink-0 text-[#1E3A8A]" />
                  <h4 className="text-sm font-semibold text-slate-900 sm:text-base">
                    {spec.name}
                  </h4>
                  <StatusBadge variant="neutral">{spec.errorRange}</StatusBadge>
                  {statusBadge ? (
                    <StatusBadge variant={statusBadge.variant} dot>
                      {statusBadge.label}
                    </StatusBadge>
                  ) : null}
                </div>
                <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
                  {spec.summary}
                </p>
              </div>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="min-w-0 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  Deployed Testnet Contract ID
                </p>
                <div className="mt-1">
                  <AddressPill
                    address={contractId}
                    explorerUrl={explorerHref}
                    prefixChars={8}
                    suffixChars={6}
                    className="bg-white"
                  />
                </div>
              </div>
              <div className="min-w-0 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  Stellar Registry &amp; Optimized WASM ({spec.wasmBytes.toLocaleString()} B)
                </p>
                <p className="mono-num mt-1 truncate text-xs font-medium text-slate-900">
                  {spec.registryName}
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <span
                    className="mono-num min-w-0 truncate text-[11px] text-slate-600"
                    title={wasmSha}
                  >
                    SHA-256: {truncateMiddle(wasmSha, 12, 8)}
                  </span>
                  <CopyButton value={wasmSha} label="Copy" />
                </div>
              </div>
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Exported Entrypoints
              </p>
              <div className="space-y-2">
                {spec.entrypoints.map((ep) => (
                  <div
                    key={ep.signature}
                    className="min-w-0 rounded-lg border border-slate-100 bg-slate-50/40 px-3 py-2"
                  >
                    <p className="mono-num overflow-x-auto text-xs font-medium text-[#1E3A8A] whitespace-nowrap">
                      {ep.signature}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      {ep.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ApiRoutesCatalog() {
  const groups: DocApiRoute["group"][] = [
    "Indexer & Proof",
    "Gasless Relayer",
    "Zero-CAPTCHA Testnet Faucet",
    "Live x402 Paid API & Agent",
  ];

  return (
    <div className="space-y-5">
      {groups.map((group) => {
        const routes = API_ROUTES.filter((r) => r.group === group);
        return (
          <div key={group} className="space-y-2.5">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 shrink-0 text-[#1E3A8A]" />
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                {group} ({routes.length})
              </h4>
            </div>
            <div className="space-y-2.5">
              {routes.map((route) => (
                <div
                  key={`${route.method}-${route.path}`}
                  className="min-w-0 rounded-xl border border-slate-200 bg-white p-3.5 sm:p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                        route.method === "GET"
                          ? "border-indigo-200 bg-indigo-50 text-[#1E3A8A]"
                          : "border-emerald-200 bg-emerald-50 text-emerald-800"
                      }`}
                    >
                      {route.method}
                    </span>
                    <code className="mono-num min-w-0 break-all text-xs font-semibold text-slate-900 sm:text-sm">
                      {route.path}
                    </code>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-600 sm:text-sm">
                    {route.summary}
                  </p>
                  <div className="mt-2.5 space-y-1.5">
                    {route.requestShape ? (
                      <div className="min-w-0 overflow-x-auto rounded-lg border border-slate-100 bg-slate-50 px-3 py-1.5">
                        <span className="mr-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Request:
                        </span>
                        <code className="font-mono text-[11px] text-slate-800 whitespace-pre">
                          {route.requestShape}
                        </code>
                      </div>
                    ) : null}
                    <div className="min-w-0 overflow-x-auto rounded-lg border border-slate-100 bg-slate-50 px-3 py-1.5">
                      <span className="mr-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Response:
                      </span>
                      <code className="font-mono text-[11px] text-slate-800 whitespace-pre">
                        {route.responseShape}
                      </code>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StatusMatrixList({ items }: { items: DocStatusItem[] }) {
  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div
        className="meridian-table-region meridian-scroll"
        role="region"
        tabIndex={0}
        aria-label="Honest Feature Status Matrix"
      >
        <table className="meridian-responsive-table w-full border-collapse text-left text-xs sm:text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="w-[38%] px-3.5 py-2.5">Capability &amp; Status</th>
              <th className="w-[62%] px-3.5 py-2.5">Verification &amp; Scope</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <tr
                key={item.capability}
                className="align-top transition-colors hover:bg-slate-50/70"
              >
                <td data-label="Capability & Status" className="px-3.5 py-3">
                  <p className="font-medium text-slate-900">{item.capability}</p>
                  <div className="mt-1.5">
                    {item.status === "Working on Testnet" ? (
                      <StatusBadge variant="emerald" dot>
                        Working on Testnet
                      </StatusBadge>
                    ) : (
                      <StatusBadge variant="amber">
                        Roadmap (Not Shipped)
                      </StatusBadge>
                    )}
                  </div>
                </td>
                <td
                  data-label="Verification & Scope"
                  className="px-3.5 py-3 leading-relaxed break-words text-slate-600"
                >
                  {item.notes}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function renderDocBlock(
  block: DocBlock,
  idx: number,
  proof: ProofManifestData | null,
  liveContractIds: Record<string, string | undefined>
) {
  switch (block.type) {
    case "paragraph":
      return (
        <p key={idx} className="text-sm leading-7 text-slate-700">
          {block.text}
        </p>
      );

    case "bullets":
      return (
        <ul key={idx} className="space-y-2.5">
          {block.items.map((item) => (
            <li
              key={item.lead}
              className="flex items-start gap-2.5 text-sm leading-relaxed text-slate-700"
            >
              <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-[#1E3A8A]" />
              <div className="min-w-0 flex-1">
                <span className="font-semibold text-slate-900">{item.lead} </span>
                <span>{item.text}</span>
              </div>
            </li>
          ))}
        </ul>
      );

    case "callout":
      return <DocCalloutBox key={idx} callout={block.callout} />;

    case "code":
      return (
        <DocCodeSnippet
          key={idx}
          title={block.block.title}
          language={block.block.language}
          code={block.block.code}
        />
      );

    case "ascii":
      return (
        <DocAsciiDiagram
          key={idx}
          title={block.title}
          diagram={block.diagram}
        />
      );

    case "diagram":
      return <DocInteractiveDiagram key={idx} id={block.id} />;

    case "table":
      return <DocDataTable key={idx} table={block} />;

    case "contracts":
      return (
        <ContractsReferenceGrid
          key={idx}
          proof={proof}
          liveContractIds={liveContractIds}
        />
      );

    case "apiRoutes":
      return <ApiRoutesCatalog key={idx} />;

    case "statusMatrix":
      return <StatusMatrixList key={idx} items={block.items} />;

    case "actionLinks":
      return (
        <div key={idx} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {block.links.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className="group min-w-0 rounded-xl border border-slate-200 bg-white p-4 transition-all hover:border-[#1E3A8A]/40 hover:bg-indigo-50/30"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 group-hover:text-[#1E3A8A]">
                  {link.label}
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-[#1E3A8A]" />
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                {link.description}
              </p>
            </Link>
          ))}
        </div>
      );
  }
}

// ============================================================================
// Standalone Full-Width DocsPage Component (Zero Main App Sidebar)
// ============================================================================

export function DocsPage() {
  const { proof, contracts, healthLedger } = useMeridian();
  const [activeChapterId, setActiveChapterId] = useState<string>(
    DOC_CHAPTERS[0].id
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [mobileTocOpen, setMobileTocOpen] = useState<boolean>(false);

  // Reset scroll to top on entry into /docs
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      document.documentElement.scrollTop = 0;
    }
  }, []);

  const normalizedQuery = searchQuery.trim().replace(/\s+/g, " ").toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const liveContractIds = useMemo(
    () => ({
      mldsaVerifier: contracts.mldsaVerifierId,
      agentPolicy: contracts.agentPolicyId,
      invoiceRouter: contracts.invoiceRouterId,
      oracleGuard: contracts.oracleGuardId,
      defiRouter: contracts.defiRouterId,
      defiRouterParity: contracts.defiRouterParityId,
    }),
    [contracts]
  );

  const searchMatches = useMemo(() => {
    if (!isSearching) return [];

    // Pass 1: Exact phrase match with word boundaries
    const exactPhraseRx = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(normalizedQuery)}(?:$|[^a-z0-9])`
    );
    const exactMatched: Array<{
      chapter: DocChapter;
      sub: DocSubsection;
      snippet: string;
    }> = [];

    for (const chapter of DOC_CHAPTERS) {
      for (const sub of chapter.subsections) {
        const key = `${chapter.id}:${sub.id}`;
        const lower = SUBSECTION_LOWER_TEXT.get(key) ?? "";
        if (exactPhraseRx.test(lower)) {
          exactMatched.push({
            chapter,
            sub,
            snippet: extractMatchSnippet(
              SUBSECTION_RAW_TEXT.get(key) ?? "",
              normalizedQuery
            ),
          });
        }
      }
    }
    if (exactMatched.length > 0) return exactMatched;

    // Pass 2: Multi-word token match with safe short/numeric boundaries
    const tokens = normalizedQuery.split(" ").filter(Boolean);
    const tokenRegexes = tokens.map((tok) => {
      const escaped = escapeRegExp(tok);
      const isShortOrNumeric = tok.length <= 2 || /^\d+$/.test(tok);
      return isShortOrNumeric
        ? new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`)
        : new RegExp(`(?:^|[^a-z0-9])${escaped}`);
    });

    const tokenMatched: Array<{
      chapter: DocChapter;
      sub: DocSubsection;
      snippet: string;
    }> = [];
    for (const chapter of DOC_CHAPTERS) {
      const chapterTitleLower = chapter.title.toLowerCase();
      for (const sub of chapter.subsections) {
        const key = `${chapter.id}:${sub.id}`;
        const lower = SUBSECTION_LOWER_TEXT.get(key) ?? "";
        if (
          tokenRegexes.every(
            (rx) => rx.test(lower) || rx.test(chapterTitleLower)
          )
        ) {
          tokenMatched.push({
            chapter,
            sub,
            snippet: extractMatchSnippet(
              SUBSECTION_RAW_TEXT.get(key) ?? "",
              normalizedQuery
            ),
          });
        }
      }
    }
    return tokenMatched;
  }, [isSearching, normalizedQuery]);

  const activeChapterIndex = Math.max(
    0,
    DOC_CHAPTERS.findIndex((c) => c.id === activeChapterId)
  );
  const activeChapter = DOC_CHAPTERS[activeChapterIndex] ?? DOC_CHAPTERS[0];
  const prevChapter =
    activeChapterIndex > 0 ? DOC_CHAPTERS[activeChapterIndex - 1] : null;
  const nextChapter =
    activeChapterIndex < DOC_CHAPTERS.length - 1
      ? DOC_CHAPTERS[activeChapterIndex + 1]
      : null;

  const selectChapter = (chapterId: string, anchorId?: string) => {
    setActiveChapterId(chapterId);
    setSearchQuery("");
    setMobileTocOpen(false);

    if (anchorId) {
      requestAnimationFrame(() => {
        const el = document.getElementById(anchorId);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const proofInstances = useMemo(
    () =>
      proof
        ? [
            ...proof.contracts,
            ...(proof.parityDeFiRouter ? [proof.parityDeFiRouter] : []),
          ]
        : [],
    [proof]
  );
  const totalContracts = proofInstances.length || 6;
  const localVerifiedCount = proof
    ? proofInstances.filter((c) => c.verificationStatus === "matched_local").length
    : null;
  const manifestMatchedCount = proof
    ? proofInstances.filter((c) => c.verificationStatus === "matched_manifest").length
    : 0;
  const mismatchCount = proof
    ? proofInstances.filter(
        (c) =>
          c.verificationStatus === "mismatch" ||
          c.verificationStatus === "missing_on_chain"
      ).length
    : 0;

  let heroProofBadge: { variant: StatusBadgeVariant; label: string } | null = null;
  if (proof && localVerifiedCount !== null) {
    if (mismatchCount > 0) {
      heroProofBadge = {
        variant: "rose",
        label: `${mismatchCount}/${totalContracts} WASM Mismatch`,
      };
    } else if (localVerifiedCount === totalContracts) {
      heroProofBadge = {
        variant: "emerald",
        label: `${localVerifiedCount}/${totalContracts} Local Builds Verified`,
      };
    } else if (localVerifiedCount > 0) {
      heroProofBadge = {
        variant: "emerald",
        label: `${localVerifiedCount}/${totalContracts} Local Verified · ${manifestMatchedCount} Manifest`,
      };
    } else if (manifestMatchedCount === totalContracts) {
      heroProofBadge = {
        variant: "indigo",
        label: `${manifestMatchedCount}/${totalContracts} On-Chain · Local Not Compared`,
      };
    } else {
      heroProofBadge = {
        variant: "amber",
        label: `${manifestMatchedCount}/${totalContracts} Manifest · Local Not Compared`,
      };
    }
  }

  return (
    <div className="docs-root min-h-screen bg-canvas text-ink">
      {/* Standalone Topbar — Single "Back to Meridian" Button, Zero Main App Sidebar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-7xl items-center justify-between gap-2 px-4 sm:gap-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3.5">
            <Link
              to="/"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#1E40AF] sm:px-3.5 sm:text-sm"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" />
              <span>Back to Meridian</span>
            </Link>

            <div className="hidden min-w-0 items-center gap-2 border-l border-slate-200 pl-3.5 sm:flex">
              <img
                src="/meridian-logo-mark.png"
                alt=""
                width={26}
                height={26}
                decoding="async"
                className="h-[26px] w-[26px] shrink-0 rounded-[7px]"
              />
              <span className="truncate text-sm font-semibold tracking-tight text-slate-900">
                Meridian Docs
              </span>
              <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-[#1E3A8A]">
                Protocol 30
              </span>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            {/* Single Clean Search Box (type="text" avoids duplicate native browser clear X) */}
            <div className="relative hidden w-56 md:block lg:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search docs..."
                aria-label="Search Meridian documentation"
                className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pr-8 pl-9 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <ThemeSwitcher />
          </div>
        </div>
      </header>

      {/* Main Standalone Full-Width Container */}
      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {/* Highlighted Hero Banner */}
        <section className="mb-6 rounded-2xl border border-indigo-200/80 bg-white px-5 py-6 shadow-[0_2px_10px_rgba(15,23,42,0.04)] sm:px-7">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0 max-w-3xl space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#1E3A8A]">
                  <BookOpen className="h-3 w-3" />
                  Technical Reference · 7 Chapters
                </span>
                {heroProofBadge ? (
                  <StatusBadge variant={heroProofBadge.variant} dot>
                    {heroProofBadge.label}
                  </StatusBadge>
                ) : (
                  <StatusBadge variant="indigo">Stellar Testnet · Protocol 30</StatusBadge>
                )}
                {healthLedger ? (
                  <span className="mono-num text-xs text-slate-500">
                    Ledger #{healthLedger.toLocaleString()}
                  </span>
                ) : null}
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                Meridian Architecture &amp; Protocol 30 Documentation
              </h1>
              <p className="text-sm leading-relaxed text-slate-600">
                Complete specification for all 5 custom Protocol 30 contracts (6 deployed instances,{" "}
                <code className="mono-num text-xs">unverified/</code> registry), interactive
                architecture diagrams, contract-scoped error codes (
                <code className="mono-num text-xs">#4001–#7022</code>), 17 core API routes (+ 3
                faucet aliases), and honest MVP boundaries.
              </p>
            </div>
          </div>

          {/* Chapter Quick Navigation Strip */}
          <div className="mt-5 flex flex-wrap gap-1.5 border-t border-slate-100 pt-4">
            {DOC_CHAPTERS.map((chapter) => {
              const isActive = !isSearching && chapter.id === activeChapter.id;
              return (
                <button
                  key={chapter.id}
                  type="button"
                  onClick={() => selectChapter(chapter.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    isActive
                      ? "border-[#1E3A8A] bg-[#1E3A8A] text-white shadow-xs"
                      : "border-slate-200 bg-slate-50/80 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-[#1E3A8A]"
                  }`}
                >
                  <span className="mono-num text-[11px] opacity-80">
                    {chapter.number}
                  </span>
                  <span>{chapter.shortTitle}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Mobile/Tablet Search + Collapsible Section Selector (< lg) */}
        <div className="mb-5 space-y-2.5 lg:hidden">
          <div className="relative md:hidden">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search docs..."
              aria-label="Search Meridian documentation"
              className="h-10 w-full rounded-xl border border-slate-200 bg-white pr-9 pl-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-2.5 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          {!isSearching ? (
            <div className="rounded-xl border border-slate-200 bg-white">
              <button
                type="button"
                onClick={() => setMobileTocOpen((prev) => !prev)}
                aria-expanded={mobileTocOpen}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-xs font-medium text-slate-500 shrink-0">
                    On this chapter:
                  </span>
                  <span className="truncate text-sm font-semibold text-slate-900">
                    {activeChapter.number} · {activeChapter.shortTitle}
                  </span>
                </div>
                {mobileTocOpen ? (
                  <ChevronUp className="h-4 w-4 shrink-0 text-slate-500" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
                )}
              </button>
              {mobileTocOpen ? (
                <div className="space-y-1 border-t border-slate-100 p-2.5">
                  {activeChapter.subsections.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => selectChapter(activeChapter.id, sub.id)}
                      className="block w-full truncate rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-indigo-50 hover:text-[#1E3A8A]"
                    >
                      {sub.title}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Full-Width 2-Column Reading Layout (On-Page TOC Rail + Wide Content Column) */}
        <div className="flex min-w-0 items-start gap-8">
          {/* Desktop On-This-Page Outline Rail (Docs sections only — ZERO main app links) */}
          {!isSearching ? (
            <aside className="hidden w-60 shrink-0 lg:sticky lg:top-24 lg:block lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Chapter {activeChapter.number} Outline
                </p>
                <nav
                  aria-label="Chapter section outline"
                  className="mt-3 space-y-1 border-l border-slate-200 pl-3"
                >
                  {activeChapter.subsections.map((sub) => (
                    <a
                      key={sub.id}
                      href={`#${sub.id}`}
                      onClick={(e) => {
                        e.preventDefault();
                        selectChapter(activeChapter.id, sub.id);
                      }}
                      className="block rounded-md px-2 py-1.5 text-xs leading-snug text-slate-600 transition-colors hover:bg-indigo-50/70 hover:text-[#1E3A8A]"
                    >
                      {sub.title}
                    </a>
                  ))}
                </nav>
              </div>
            </aside>
          ) : null}

          {/* Main Readable Content Column */}
          <article className="min-w-0 flex-1 space-y-6">
            {isSearching ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/60 px-4 py-3 text-xs text-slate-700">
                  <span>
                    Found{" "}
                    <strong className="font-semibold text-slate-900">
                      {searchMatches.length}
                    </strong>{" "}
                    matching {searchMatches.length === 1 ? "section" : "sections"} for{" "}
                    <code className="mono-num rounded bg-white px-1.5 py-0.5 text-[#1E3A8A]">
                      {searchQuery.trim()}
                    </code>
                  </span>
                  <span className="text-slate-500">
                    Click any result to jump straight to that section
                  </span>
                </div>

                {searchMatches.length === 0 ? (
                  <EmptyState
                    icon={<Search className="h-5 w-5" />}
                    title="No matching documentation sections"
                    description={`No chapters, error codes, contracts, or API routes matched "${searchQuery.trim()}". Try "CAP-84", "#4019", "#7021", "ML-DSA", "x402", or "OracleGuard".`}
                    action={
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        className="inline-flex h-9 items-center rounded-lg bg-[#1E3A8A] px-4 text-xs font-medium text-white hover:bg-[#1E40AF]"
                      >
                        Reset Search
                      </button>
                    }
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-3">
                    {searchMatches.map(({ chapter, sub, snippet }) => (
                      <button
                        key={`${chapter.id}:${sub.id}`}
                        type="button"
                        onClick={() => selectChapter(chapter.id, sub.id)}
                        className="group flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-4 text-left transition-all hover:border-indigo-300 hover:shadow-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="mono-num rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-[#1E3A8A]">
                              Ch {chapter.number} · {chapter.shortTitle}
                            </span>
                            <h3 className="text-sm font-semibold text-slate-900 group-hover:text-[#1E3A8A]">
                              {sub.title}
                            </h3>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A]">
                            <span>Jump to section</span>
                            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-600">
                          <HighlightedSnippet
                            snippet={snippet}
                            query={normalizedQuery}
                          />
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div
                key={activeChapter.id}
                className="meridian-chapter-enter space-y-6"
              >
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
                  <div className="border-b border-slate-200/80 bg-slate-50/70 px-6 py-5 sm:px-7">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="mono-num inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-[#1E3A8A]">
                        Chapter {activeChapter.number}
                      </span>
                      <span className="text-xs text-slate-500">
                        {activeChapter.subsections.length} sections
                      </span>
                    </div>
                    <h2 className="mt-2 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
                      {activeChapter.title}
                    </h2>
                    <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                      {activeChapter.summary}
                    </p>
                  </div>

                  <div className="space-y-10 p-6 sm:p-7">
                    {activeChapter.subsections.map((sub) => (
                      <section
                        key={sub.id}
                        id={sub.id}
                        className="min-w-0 scroll-mt-24 space-y-4"
                      >
                        <h3 className="border-l-3 border-[#1E3A8A] pl-3 text-base font-semibold tracking-tight text-slate-900 sm:text-lg">
                          {sub.title}
                        </h3>
                        <div className="min-w-0 space-y-4">
                          {sub.blocks.map((block, bIdx) =>
                            renderDocBlock(block, bIdx, proof, liveContractIds)
                          )}
                        </div>
                      </section>
                    ))}
                  </div>
                </div>

                {/* Chapter Previous / Next Footer */}
                <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
                  {prevChapter ? (
                    <button
                      type="button"
                      onClick={() => selectChapter(prevChapter.id)}
                      className="group flex min-w-0 flex-col items-start rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-[#1E3A8A]/40 hover:bg-indigo-50/20"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
                        <ArrowLeft className="h-3.5 w-3.5" />
                        Previous Chapter
                      </span>
                      <span className="mt-1 w-full truncate text-sm font-semibold text-slate-900 group-hover:text-[#1E3A8A]">
                        {prevChapter.number} · {prevChapter.title}
                      </span>
                    </button>
                  ) : (
                    <div className="hidden sm:block" />
                  )}

                  {nextChapter ? (
                    <button
                      type="button"
                      onClick={() => selectChapter(nextChapter.id)}
                      className="group flex min-w-0 flex-col items-end rounded-xl border border-slate-200 bg-white p-4 text-right transition-colors hover:border-[#1E3A8A]/40 hover:bg-indigo-50/20"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
                        Next Chapter
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                      <span className="mt-1 w-full truncate text-sm font-semibold text-slate-900 group-hover:text-[#1E3A8A]">
                        {nextChapter.number} · {nextChapter.title}
                      </span>
                    </button>
                  ) : (
                    <Link
                      to="/"
                      className="group flex min-w-0 flex-col items-end rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 text-right transition-colors hover:border-[#1E3A8A]/50 hover:bg-indigo-50"
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A]">
                        Return to App
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                      <span className="mt-1 w-full truncate text-sm font-semibold text-[#1E3A8A]">
                        Back to Meridian Overview
                      </span>
                    </Link>
                  )}
                </div>
              </div>
            )}
          </article>
        </div>
      </div>
    </div>
  );
}

export default DocsPage;
