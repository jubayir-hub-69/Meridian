/**
 * Meridian Phase 4 — Live In-App Technical Documentation (`/docs`)
 *
 * Clean, calm, Stripe/Vercel-caliber documentation workspace:
 * - Desktop (`lg+`): Sticky left Table of Contents sidebar + crisp `max-w-3xl` prose column + instant section search.
 * - Mobile & Tablet (`< lg`): Clean collapsible "On this page / Chapters" selector dropdown — zero horizontal overflow.
 * - Synced dynamically with live `/api/proof` via `useMeridian()` for real-time on-chain WASM verification status.
 */

import { useMemo, useState } from "react";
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
import type { ProofContractItem, ProofManifestData } from "../lib/api";
import { contractExplorerUrl } from "../lib/stellar";
import {
  AddressPill,
  Card,
  EmptyState,
  PageHeader,
  StatusBadge,
  truncateMiddle,
} from "../components/UiPrimitives";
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
// Search Matching Helper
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
      case "table":
        parts.push(
          block.caption ?? "",
          ...block.headers,
          ...block.rows.flat()
        );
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

  return parts.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
}

const SUBSECTION_SEARCH_INDEX = new Map<string, string>();
for (const chapter of DOC_CHAPTERS) {
  for (const sub of chapter.subsections) {
    SUBSECTION_SEARCH_INDEX.set(
      `${chapter.id}:${sub.id}`,
      collectSubsectionSearchText(sub)
    );
  }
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
      // Ignore clipboard failures in restricted contexts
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
          wrap: "border-rose-200 bg-rose-50/75 text-rose-950",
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
          <p className="text-sm leading-relaxed opacity-90">{callout.body}</p>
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
        <CopyButton value={diagram} label="Copy ASCII" />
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
                Stellar Registry & SEP-58 Reproducible Source Archive
              </span>
              {proof ? (
                <StatusBadge variant="emerald" dot>
                  Live RPC Synced · Ledger #{proof.network.latestLedger.toLocaleString()}
                </StatusBadge>
              ) : null}
            </div>
            <p className="text-xs leading-relaxed text-slate-700">
              All 5 primary contracts are registered &amp; WASM-published (v0.1.0) in the{" "}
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
          liveProofItem?.contractId ||
          liveContractIds[spec.key] ||
          spec.contractId;
        const wasmSha =
          liveProofItem?.onChainWasmSha256 ||
          liveProofItem?.wasmSha256 ||
          (spec.key === "defiRouterParity"
            ? proof?.parityDeFiRouter?.onChainWasmSha256
            : null) ||
          spec.wasmSha256;
        const verifiedOnChain =
          spec.key === "defiRouterParity"
            ? Boolean(proof?.parityDeFiRouter?.onChainWasmSha256)
            : Boolean(liveProofItem?.wasmVerifiedOnChain);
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
                  {verifiedOnChain ? (
                    <StatusBadge variant="emerald" dot>
                      WASM Verified On-Chain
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
                  Stellar Registry & Optimized WASM ({spec.wasmBytes.toLocaleString()} B)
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
                    ) : item.status === "Detection / Read-Only" ? (
                      <StatusBadge variant="indigo" dot>
                        Detection / Read-Only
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
        <div
          key={idx}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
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
// Main DocsPage Component
// ============================================================================

export function DocsPage() {
  const { proof, contracts, healthLedger } = useMeridian();
  const [activeChapterId, setActiveChapterId] = useState<string>(
    DOC_CHAPTERS[0].id
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [mobileTocOpen, setMobileTocOpen] = useState<boolean>(false);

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

    // Pass 1: Exact phrase match with word boundaries so "1 Circle USDC" matches
    // exact "1 Circle USDC" without falsely matching "0.01 Circle USDC" or "16 ... Circle ... USDC".
    const exactPhraseRx = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(normalizedQuery)}(?:$|[^a-z0-9])`
    );
    const exactMatched: { chapter: DocChapter; subsections: DocSubsection[] }[] = [];
    for (const chapter of DOC_CHAPTERS) {
      const matchingSubs = chapter.subsections.filter((sub) => {
        const haystack =
          SUBSECTION_SEARCH_INDEX.get(`${chapter.id}:${sub.id}`) ?? "";
        return exactPhraseRx.test(haystack);
      });
      if (matchingSubs.length > 0) {
        exactMatched.push({ chapter, subsections: matchingSubs });
      }
    }
    if (exactMatched.length > 0) {
      return exactMatched;
    }

    // Pass 2: Word-boundary token match for non-adjacent multi-word queries (e.g. "x402 revoke").
    // Short/numeric tokens require full token boundaries so "1" never matches "1001" or "v0.1.0".
    const tokens = normalizedQuery.split(" ").filter(Boolean);
    const tokenRegexes = tokens.map((tok) => {
      const escaped = escapeRegExp(tok);
      const isShortOrNumeric = tok.length <= 2 || /^\d+$/.test(tok);
      return isShortOrNumeric
        ? new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`)
        : new RegExp(`(?:^|[^a-z0-9])${escaped}`);
    });

    const tokenMatched: { chapter: DocChapter; subsections: DocSubsection[] }[] = [];
    for (const chapter of DOC_CHAPTERS) {
      const chapterTitleLower = chapter.title.toLowerCase();
      const matchingSubs = chapter.subsections.filter((sub) => {
        const haystack =
          SUBSECTION_SEARCH_INDEX.get(`${chapter.id}:${sub.id}`) ?? "";
        return tokenRegexes.every(
          (rx) => rx.test(haystack) || rx.test(chapterTitleLower)
        );
      });
      if (matchingSubs.length > 0) {
        tokenMatched.push({ chapter, subsections: matchingSubs });
      }
    }
    return tokenMatched;
  }, [isSearching, normalizedQuery]);

  const totalMatchingSubsections = useMemo(
    () => searchMatches.reduce((acc, g) => acc + g.subsections.length, 0),
    [searchMatches]
  );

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

  const verifiedCount = proof
    ? proof.contracts.filter((c) => c.wasmVerifiedOnChain).length
    : null;

  return (
    <div className="min-w-0">
      <PageHeader
        eyebrow="Technical Documentation"
        title="Meridian Architecture & Protocol 30 Docs"
        subtitle="Complete developer and judge reference covering all 5 deployed Stellar Protocol 30 contracts (unverified/ registry), contract-scoped error codes (#4001–#7022), zero-event x402 browser-signed agent policies, CAP-84 invoices, 16 core API routes (+ 3 faucet aliases), and honest MVP limits."
        badge={
          verifiedCount !== null ? (
            <StatusBadge variant="emerald" dot>
              {verifiedCount}/{proof?.contracts.length ?? 5} Contracts Live on Testnet
            </StatusBadge>
          ) : (
            <StatusBadge variant="indigo">Protocol 30 · Stellar Testnet</StatusBadge>
          )
        }
        actions={
          <>
            <Link
              to="/tour"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF]"
            >
              <span>5-Min Live Tour</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              to="/proof"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <span>Live Proof</span>
            </Link>
          </>
        }
      />

      {/* Mobile & Tablet (< lg): Search + Collapsible Chapter Selector */}
      <div className="mb-5 space-y-2.5 lg:hidden">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chapters, error codes (#4019, #7021), routes..."
            aria-label="Search documentation"
            className="h-10 w-full rounded-xl border border-slate-200 bg-white pr-9 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute top-1/2 right-2.5 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Clear documentation search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white">
          <button
            type="button"
            onClick={() => setMobileTocOpen((prev) => !prev)}
            aria-expanded={mobileTocOpen}
            className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <BookOpen className="h-4 w-4 shrink-0 text-[#1E3A8A]" />
              <span className="text-xs font-medium text-slate-500 shrink-0">
                Chapters:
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
            <nav
              aria-label="Documentation chapters"
              className="border-t border-slate-100 p-2 space-y-1"
            >
              {DOC_CHAPTERS.map((chapter) => {
                const isActive = !isSearching && chapter.id === activeChapter.id;
                return (
                  <div key={chapter.id}>
                    <button
                      type="button"
                      onClick={() => selectChapter(chapter.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                        isActive
                          ? "bg-indigo-50 text-[#1E3A8A]"
                          : "text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <span className="mono-num text-[11px] opacity-70">
                        {chapter.number}
                      </span>
                      <span className="truncate">{chapter.title}</span>
                    </button>
                    {isActive ? (
                      <div className="mt-1 ml-6 space-y-0.5 border-l border-slate-200 pl-2.5">
                        {chapter.subsections.map((sub) => (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={() => selectChapter(chapter.id, sub.id)}
                            className="block w-full truncate py-1 text-left text-xs text-slate-600 hover:text-[#1E3A8A]"
                          >
                            {sub.title}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </nav>
          ) : null}
        </div>
      </div>

      {/* Main Responsive 2-Column Documentation Workspace */}
      <div className="flex min-w-0 items-start gap-6">
        {/* Desktop (lg+): Sticky Left TOC + Instant Search */}
        <aside className="hidden w-56 shrink-0 lg:sticky lg:top-20 lg:block lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto lg:pr-2">
          <div className="space-y-4">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter docs, #4019, API..."
                aria-label="Search documentation sections"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  aria-label="Clear search"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>

            <nav aria-label="Documentation chapters" className="space-y-1">
              <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Chapters
              </p>
              {DOC_CHAPTERS.map((chapter) => {
                const isActive = !isSearching && chapter.id === activeChapter.id;
                return (
                  <div key={chapter.id}>
                    <button
                      type="button"
                      onClick={() => selectChapter(chapter.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                        isActive
                          ? "bg-indigo-50 font-semibold text-[#1E3A8A]"
                          : "text-slate-700 hover:bg-slate-100/80 hover:text-slate-900"
                      }`}
                    >
                      <span className="mono-num text-[11px] opacity-65">
                        {chapter.number}
                      </span>
                      <span className="truncate">{chapter.shortTitle}</span>
                    </button>

                    {isActive ? (
                      <div className="mt-1 mb-2 ml-4 space-y-0.5 border-l border-slate-200 pl-3">
                        {chapter.subsections.map((sub) => (
                          <a
                            key={sub.id}
                            href={`#${sub.id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              selectChapter(chapter.id, sub.id);
                            }}
                            className="block truncate py-1 text-[11px] leading-snug text-slate-500 transition-colors hover:text-[#1E3A8A]"
                            title={sub.title}
                          >
                            {sub.title}
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </nav>

            <div className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs">
              <p className="font-semibold text-slate-900">Live Testnet Sync</p>
              <p className="mt-1 leading-relaxed text-slate-500">
                {healthLedger
                  ? `Connected to Stellar Testnet Ledger #${healthLedger.toLocaleString()} (Protocol 30).`
                  : "All contract IDs and proofs sync live with Stellar Testnet RPC."}
              </p>
              <div className="mt-2.5 flex flex-col gap-1.5">
                <Link
                  to="/tour"
                  className="inline-flex items-center justify-between rounded-md bg-indigo-50 px-2.5 py-1.5 font-medium text-[#1E3A8A] hover:bg-indigo-100/80"
                >
                  <span>Verify in 5 Minutes</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
                <Link
                  to="/proof"
                  className="inline-flex items-center justify-between rounded-md bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
                >
                  <span>Proof Manifest</span>
                  <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            </div>
          </div>
        </aside>

        {/* Crisp Readable Prose Column */}
        <article className="min-w-0 flex-1 max-w-4xl space-y-6">
          {isSearching ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/60 px-4 py-3 text-xs text-slate-700">
                <span>
                  Found{" "}
                  <strong className="font-semibold text-slate-900">
                    {totalMatchingSubsections}
                  </strong>{" "}
                  matching{" "}
                  {totalMatchingSubsections === 1 ? "section" : "sections"} across{" "}
                  <strong className="font-semibold text-slate-900">
                    {searchMatches.length}
                  </strong>{" "}
                  {searchMatches.length === 1 ? "chapter" : "chapters"} for{" "}
                  <code className="mono-num rounded bg-white px-1.5 py-0.5 text-[#1E3A8A]">
                    {searchQuery.trim()}
                  </code>
                </span>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="font-medium text-[#1E3A8A] hover:underline"
                >
                  Clear filter
                </button>
              </div>

              {searchMatches.length === 0 ? (
                <EmptyState
                  icon={<Search className="h-5 w-5" />}
                  title="No matching documentation sections"
                  description={`No chapters, error codes, contracts, or API routes matched "${searchQuery.trim()}". Try searching for "CAP-84", "#4019", "ML-DSA", "x402", "XOXNO", or "OracleGuard".`}
                  action={
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="inline-flex h-9 items-center rounded-lg bg-[#1E3A8A] px-4 text-xs font-medium text-white hover:bg-[#1E40AF]"
                    >
                      Reset search
                    </button>
                  }
                />
              ) : (
                <div className="space-y-6">
                  {searchMatches.map(({ chapter, subsections }) => (
                    <Card
                      key={chapter.id}
                      title={`${chapter.number} · ${chapter.title}`}
                      subtitle={chapter.summary}
                      headerAction={
                        <button
                          type="button"
                          onClick={() => selectChapter(chapter.id)}
                          className="text-xs font-medium text-[#1E3A8A] hover:underline"
                        >
                          Open full chapter →
                        </button>
                      }
                    >
                      <div className="space-y-8">
                        {subsections.map((sub) => (
                          <section
                            key={sub.id}
                            id={sub.id}
                            className="min-w-0 scroll-mt-24 space-y-3.5"
                          >
                            <h3 className="text-base font-semibold tracking-tight text-slate-900">
                              {sub.title}
                            </h3>
                            <div className="min-w-0 space-y-3.5">
                              {sub.blocks.map((block, bIdx) =>
                                renderDocBlock(
                                  block,
                                  bIdx,
                                  proof,
                                  liveContractIds
                                )
                              )}
                            </div>
                          </section>
                        ))}
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <Card padding="lg">
                <div className="border-b border-slate-100 pb-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mono-num inline-flex items-center rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-[#1E3A8A]">
                      Chapter {activeChapter.number}
                    </span>
                    <span className="text-xs text-slate-400">
                      {activeChapter.subsections.length} sections
                    </span>
                  </div>
                  <h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">
                    {activeChapter.title}
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    {activeChapter.summary}
                  </p>
                </div>

                <div className="mt-6 space-y-9">
                  {activeChapter.subsections.map((sub) => (
                    <section
                      key={sub.id}
                      id={sub.id}
                      className="min-w-0 scroll-mt-24 space-y-4"
                    >
                      <h3 className="text-base font-semibold tracking-tight text-slate-900 sm:text-lg">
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
              </Card>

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
                      Previous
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
                      Next
                      <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                    <span className="mt-1 w-full truncate text-sm font-semibold text-slate-900 group-hover:text-[#1E3A8A]">
                      {nextChapter.number} · {nextChapter.title}
                    </span>
                  </button>
                ) : (
                  <Link
                    to="/tour"
                    className="group flex min-w-0 flex-col items-end rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 text-right transition-colors hover:border-[#1E3A8A]/50 hover:bg-indigo-50"
                  >
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A]">
                      Verify Live
                      <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                    <span className="mt-1 w-full truncate text-sm font-semibold text-[#1E3A8A]">
                      Run 5-Minute Live Testnet Tour
                    </span>
                  </Link>
                )}
              </div>
            </>
          )}
        </article>
      </div>
    </div>
  );
}

export default DocsPage;
