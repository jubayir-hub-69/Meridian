/**
 * Meridian — Interactive Animated Architecture & Protocol Motion Diagrams
 *
 * Built with Modern Web Guidance best practices:
 * - Pure responsive SVG (`viewBox`) — zero clipping at any mobile/tablet/desktop width.
 * - Compositor-friendly CSS animations (`stroke-dashoffset`, `transform`, `opacity`),
 *   strictly gated by `@media (prefers-reduced-motion: no-preference)`.
 * - WCAG 2.2.2 Pause / Play toggle button on every animated diagram.
 * - Clickable nodes to inspect exact verified Stellar Testnet contract IDs & facts.
 * - 100% honest, project-accurate protocol details (zero fabricated claims).
 */

import { useState, type ReactNode } from "react";
import { Pause, Play, Sparkles } from "lucide-react";

export type DocDiagramId =
  | "architecture-topology"
  | "cap84-muxed-flow"
  | "oracle-guard-amm"
  | "mldsa-recovery"
  | "x402-zero-secret";

function DiagramShell({
  title,
  subtitle,
  badge,
  children,
  inspector,
}: {
  title: string;
  subtitle: string;
  badge: string;
  children: (paused: boolean) => ReactNode;
  inspector?: ReactNode;
}) {
  const [paused, setPaused] = useState(false);

  return (
    <div
      className={`min-w-0 max-w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_2px_8px_rgba(15,23,42,0.05)] ${
        paused ? "meridian-motion-paused" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-slate-50/80 px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#1E3A8A]">
              <Sparkles className="h-2.5 w-2.5" />
              {badge}
            </span>
            <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
        >
          {paused ? (
            <>
              <Play className="h-3.5 w-3.5 text-emerald-600" />
              <span>Play Motion</span>
            </>
          ) : (
            <>
              <Pause className="h-3.5 w-3.5 text-[#1E3A8A]" />
              <span>Pause Motion</span>
            </>
          )}
        </button>
      </div>

      <div className="p-4 sm:p-5">{children(paused)}</div>

      {inspector ? (
        <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs">
          {inspector}
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// 1. Full-Stack Protocol 30 Animated Architecture Topology (Chapter 02)
// ============================================================================

const TOPOLOGY_NODES = {
  web: {
    label: "React 19 Web App (Vite :3000 / Prod :4020)",
    detail:
      "Default Gasless Testnet Ed25519 Smart Account (localStorage) + Optional WebAuthn Passkey (smart-account-kit@0.11.1) + Browser FIPS-204 ML-DSA-65 + Zero-Secret x402 AuthEntry Signing. Optional Varial extension is detection/read-only.",
    id: "9 Routes · Zero Secrets Sent",
  },
  backend: {
    label: "Unified Express Backend (server/index.mjs · :4020)",
    detail:
      "17 core API routes (+ 3 /api/relayer/faucet/* aliases): 15-contract allowlisted gasless relayer (OZ Channels + local sponsor fallback), live RPC/Horizon/XOXNO/CAP-84 indexer, @x402/express paid routes, and zero-CAPTCHA Friendbot→SDEX Circle USDC faucet.",
    id: "17 Core Routes + 3 Aliases",
  },
  sa: {
    label: "Canonical OpenZeppelin v0.8.0 Smart Account (0 XLM)",
    detail:
      "Unmodified canonical OZ v0.8.0 Smart Account WASM (c514d35e...4b9e1) supporting scoped Context Rules: Default Owner, CAP-87 ML-DSA-65 PQ Recovery, and CallContract(USDC_SAC) Agent Session.",
    id: "WASM c514d35e...4b9e1",
  },
  mldsa: {
    label: "1. MeridianMlDsaVerifier (CAP-87)",
    detail:
      "Stateless, zero-storage, non-upgradeable verifier (3,310 B). Validates 32B sha256(pk) commitment + 5,261B wire proof using native Protocol 30 ml_dsa_65_verify (context \"meridian-mldsa-v1\", #4100–#4102).",
    id: "CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI",
  },
  policy: {
    label: "2. MeridianAgentPolicy (Zero-Event x402)",
    detail:
      "OZ v0.8.0 Policy (21,380 B) enforcing per-tx cap, rolling 24h budget, merchant allowlist, expiry, and instant owner revoke() while emitting 0 contract events in enforce() (#4001–#4021).",
    id: "CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5",
  },
  invoice: {
    label: "3. InvoiceRouter (CAP-84 W...)",
    detail:
      "On-chain CAP-84 W... muxed invoice registry (16,610 B). Supports Rail 1 direct W... transfers reconciled via RPC getEvents to_muxed_id (#5010 replay guard) and Rail 2 atomic pay_invoice (#5001–#5012).",
    id: "CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH",
  },
  defi: {
    label: "4. MeridianDeFiRouter (Non-Custodial, Zero-Admin)",
    detail:
      "Immutable zero-admin routing (22,349 B, WASM 73a0d618...). Primary Yield & Public Skewed instance CDZUMBFK... routes XOXNO Hub 1 Core + refuses skewed public AMM (#7021); Parity Swap instance CBYJB3D5... settles USDC→EURC via seeded parity Soroswap pool (#7001–#7022).",
    id: "CDZUMBFK...5MGWVU3 · CBYJB3D5...U3OYU6W",
  },
  oracle: {
    label: "5. OracleGuard (Fail-Closed 3-Oracle Consensus)",
    detail:
      "Fail-closed 14-decimal USD median & spread guard (28,805 B). USDC/XLM: Reflector CEX + RedStone + Chainlink Proxy; EURC: Reflector CEX + Reflector FX + Chainlink Proxy (#5001–#5014).",
    id: "CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA",
  },
} as const;

type TopologyNodeKey = keyof typeof TOPOLOGY_NODES;

function ArchitectureTopologyDiagram() {
  const [selected, setSelected] = useState<TopologyNodeKey>("sa");
  const info = TOPOLOGY_NODES[selected];

  const cardStyle = (key: TopologyNodeKey, accent: string) => {
    const active = selected === key;
    return {
      stroke: active ? accent : "currentColor",
      strokeWidth: active ? 2.4 : 1.2,
      strokeOpacity: active ? 1 : 0.25,
    };
  };

  return (
    <DiagramShell
      title="Meridian Full-Stack Stellar Protocol 30 Architecture"
      subtitle="Click any layer or contract to inspect its exact Testnet Contract ID and trust boundary."
      badge="Interactive Motion"
      inspector={
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <p className="font-semibold text-slate-900">{info.label}</p>
            <p className="leading-relaxed text-slate-600">{info.detail}</p>
          </div>
          <span className="mono-num shrink-0 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-[#1E3A8A]">
            {info.id}
          </span>
        </div>
      }
    >
      {() => (
        <svg
          viewBox="0 0 920 470"
          className="h-auto w-full select-none text-slate-900"
          role="img"
          aria-label="Interactive Meridian Protocol 30 full-stack architecture diagram"
        >
          <defs>
            <linearGradient id="mer-grad-indigo" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#1E3A8A" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#2563EB" stopOpacity="0.04" />
            </linearGradient>
            <linearGradient id="mer-grad-emerald" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#059669" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.04" />
            </linearGradient>
            <linearGradient id="mer-grad-amber" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#D97706" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.04" />
            </linearGradient>
            <marker
              id="mer-arrow-blue"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB" />
            </marker>
            <marker
              id="mer-arrow-emerald"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#10B981" />
            </marker>
          </defs>

          {/* Animated Vertical Flow Connectors */}
          <path
            d="M 460 88 L 460 120"
            fill="none"
            stroke="#2563EB"
            strokeWidth="2.2"
            className="meridian-flow-line"
            markerEnd="url(#mer-arrow-blue)"
          />
          <path
            d="M 460 198 L 460 228"
            fill="none"
            stroke="#2563EB"
            strokeWidth="2.2"
            className="meridian-flow-line"
            markerEnd="url(#mer-arrow-blue)"
          />

          {/* Smart Account -> 4 Primary Modules Connectors */}
          <path
            d="M 270 302 C 270 318, 120 315, 120 338"
            fill="none"
            stroke="#2563EB"
            strokeWidth="1.9"
            className="meridian-flow-line-slow"
            markerEnd="url(#mer-arrow-blue)"
          />
          <path
            d="M 380 302 C 380 318, 345 318, 345 338"
            fill="none"
            stroke="#2563EB"
            strokeWidth="1.9"
            className="meridian-flow-line-slow"
            markerEnd="url(#mer-arrow-blue)"
          />
          <path
            d="M 540 302 C 540 318, 575 318, 575 338"
            fill="none"
            stroke="#2563EB"
            strokeWidth="1.9"
            className="meridian-flow-line-slow"
            markerEnd="url(#mer-arrow-blue)"
          />
          <path
            d="M 650 302 C 650 318, 800 315, 800 338"
            fill="none"
            stroke="#10B981"
            strokeWidth="1.9"
            className="meridian-flow-line-slow"
            markerEnd="url(#mer-arrow-emerald)"
          />

          {/* DeFiRouter -> OracleGuard Connector */}
          <path
            d="M 696 385 L 664 385"
            fill="none"
            stroke="#10B981"
            strokeWidth="2"
            className="meridian-flow-line-reverse"
          />

          {/* LAYER 1: Frontend Web App */}
          <g
            onClick={() => setSelected("web")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("web")}
          >
            <rect
              x="90"
              y="14"
              width="740"
              height="74"
              rx="14"
              fill="url(#mer-grad-indigo)"
              {...cardStyle("web", "#2563EB")}
            />
            <circle cx="116" cy="38" r="5" fill="#2563EB" className="meridian-pulse-node" />
            <text x="130" y="42" fontSize="14" fontWeight="700" fill="currentColor">
              Web App · React 19 + TypeScript + Tailwind v4
            </text>
            <text x="130" y="64" fontSize="11.5" fill="currentColor" opacity="0.72">
              Gasless Ed25519 (default) · Optional WebAuthn Passkey · Local ML-DSA-65 &amp; Zero-Secret x402 Signing
            </text>
            <rect x="688" y="29" width="124" height="24" rx="12" fill="#2563EB" fillOpacity="0.14" />
            <text x="750" y="45" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#2563EB">
              9 Routes · :3000
            </text>
          </g>

          {/* LAYER 2: Unified Express Backend */}
          <g
            onClick={() => setSelected("backend")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("backend")}
          >
            <rect
              x="90"
              y="124"
              width="740"
              height="74"
              rx="14"
              fill="url(#mer-grad-emerald)"
              {...cardStyle("backend", "#059669")}
            />
            <circle cx="116" cy="148" r="5" fill="#10B981" className="meridian-pulse-node" />
            <text x="130" y="152" fontSize="14" fontWeight="700" fill="currentColor">
              Express Backend · 17 Core API Routes (+ 3 Faucet Aliases)
            </text>
            <text x="130" y="174" fontSize="11.5" fill="currentColor" opacity="0.72">
              15-Contract Allowlist Relayer · Live RPC/XOXNO/CAP-84 Indexer · @x402/express · Zero-CAPTCHA Faucet
            </text>
            <rect x="688" y="139" width="124" height="24" rx="12" fill="#10B981" fillOpacity="0.16" />
            <text x="750" y="155" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#059669">
              Port :4020
            </text>
          </g>

          {/* LAYER 3: Canonical OZ v0.8.0 Smart Account */}
          <g
            onClick={() => setSelected("sa")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("sa")}
          >
            <rect
              x="145"
              y="232"
              width="630"
              height="70"
              rx="14"
              fill="url(#mer-grad-indigo)"
              {...cardStyle("sa", "#2563EB")}
            />
            <rect
              x="141"
              y="228"
              width="638"
              height="78"
              rx="17"
              fill="none"
              stroke="#2563EB"
              strokeWidth="1"
              strokeDasharray="4 4"
              className="meridian-orbit-ring"
            />
            <text x="460" y="259" textAnchor="middle" fontSize="14" fontWeight="700" fill="currentColor">
              Canonical OpenZeppelin v0.8.0 Smart Account (0 XLM · Protocol 30)
            </text>
            <text x="460" y="281" textAnchor="middle" fontSize="11.5" fill="currentColor" opacity="0.74">
              WASM c514d35e... · Context Rules: Owner Default · CAP-87 PQ Recovery · CallContract(USDC) Agent
            </text>
          </g>

          {/* LAYER 4: Five Deployed Protocol 30 Smart Contracts */}
          {/* [1] ML-DSA Verifier */}
          <g
            onClick={() => setSelected("mldsa")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("mldsa")}
          >
            <rect
              x="24"
              y="342"
              width="172"
              height="108"
              rx="12"
              fill="url(#mer-grad-indigo)"
              {...cardStyle("mldsa", "#2563EB")}
            />
            <text x="38" y="366" fontSize="11" fontWeight="700" fill="#2563EB">
              [1] CAP-87 PQ
            </text>
            <text x="38" y="386" fontSize="12.5" fontWeight="700" fill="currentColor">
              MlDsaVerifier
            </text>
            <text x="38" y="406" fontSize="10.5" fill="currentColor" opacity="0.7">
              FIPS-204 ML-DSA-65
            </text>
            <text x="38" y="423" fontSize="10" fill="currentColor" opacity="0.62">
              CBJI2UDU... · 3.3 KB
            </text>
            <text x="38" y="439" fontSize="10" fill="currentColor" opacity="0.58">
              #4100–#4102
            </text>
          </g>

          {/* [2] Agent Policy */}
          <g
            onClick={() => setSelected("policy")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("policy")}
          >
            <rect
              x="208"
              y="342"
              width="172"
              height="108"
              rx="12"
              fill="url(#mer-grad-amber)"
              {...cardStyle("policy", "#D97706")}
            />
            <text x="222" y="366" fontSize="11" fontWeight="700" fill="#D97706">
              [2] ZERO-EVENT x402
            </text>
            <text x="222" y="386" fontSize="12.5" fontWeight="700" fill="currentColor">
              AgentPolicy
            </text>
            <text x="222" y="406" fontSize="10.5" fill="currentColor" opacity="0.7">
              Caps · Allowlist · Revoke
            </text>
            <text x="222" y="423" fontSize="10" fill="currentColor" opacity="0.62">
              CB36H7NE... · 21.4 KB
            </text>
            <text x="222" y="439" fontSize="10" fill="currentColor" opacity="0.58">
              #4001–#4021
            </text>
          </g>

          {/* [3] Invoice Router */}
          <g
            onClick={() => setSelected("invoice")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("invoice")}
          >
            <rect
              x="392"
              y="342"
              width="162"
              height="108"
              rx="12"
              fill="url(#mer-grad-indigo)"
              {...cardStyle("invoice", "#2563EB")}
            />
            <text x="406" y="366" fontSize="11" fontWeight="700" fill="#2563EB">
              [3] CAP-84 W...
            </text>
            <text x="406" y="386" fontSize="12.5" fontWeight="700" fill="currentColor">
              InvoiceRouter
            </text>
            <text x="406" y="406" fontSize="10.5" fill="currentColor" opacity="0.7">
              Rail 1 &amp; 2 · SEP-7
            </text>
            <text x="406" y="423" fontSize="10" fill="currentColor" opacity="0.62">
              CDBFKNKN... · 16.6 KB
            </text>
            <text x="406" y="439" fontSize="10" fill="currentColor" opacity="0.58">
              #5001–#5012
            </text>
          </g>

          {/* [5] OracleGuard */}
          <g
            onClick={() => setSelected("oracle")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("oracle")}
          >
            <rect
              x="566"
              y="342"
              width="154"
              height="108"
              rx="12"
              fill="url(#mer-grad-emerald)"
              {...cardStyle("oracle", "#059669")}
            />
            <text x="580" y="366" fontSize="11" fontWeight="700" fill="#059669">
              [5] 3-ORACLE GUARD
            </text>
            <text x="580" y="386" fontSize="12.5" fontWeight="700" fill="currentColor">
              OracleGuard
            </text>
            <text x="580" y="406" fontSize="10.5" fill="currentColor" opacity="0.7">
              Reflector · RedStone · CL
            </text>
            <text x="580" y="423" fontSize="10" fill="currentColor" opacity="0.62">
              CASLGWYL... · 28.8 KB
            </text>
            <text x="580" y="439" fontSize="10" fill="currentColor" opacity="0.58">
              #5001–#5014
            </text>
          </g>

          {/* [4] DeFiRouter */}
          <g
            onClick={() => setSelected("defi")}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && setSelected("defi")}
          >
            <rect
              x="732"
              y="342"
              width="166"
              height="108"
              rx="12"
              fill="url(#mer-grad-emerald)"
              {...cardStyle("defi", "#059669")}
            />
            <text x="746" y="366" fontSize="11" fontWeight="700" fill="#059669">
              [4] ZERO-ADMIN DEFI
            </text>
            <text x="746" y="386" fontSize="12.5" fontWeight="700" fill="currentColor">
              DeFiRouter (x2)
            </text>
            <text x="746" y="406" fontSize="10.5" fill="currentColor" opacity="0.7">
              XOXNO + Soroswap v1
            </text>
            <text x="746" y="423" fontSize="10" fill="currentColor" opacity="0.62">
              CDZUMBFK / CBYJB3D5
            </text>
            <text x="746" y="439" fontSize="10" fill="currentColor" opacity="0.58">
              #7001–#7022
            </text>
          </g>
        </svg>
      )}
    </DiagramShell>
  );
}

// ============================================================================
// 2. Zero-Secret Browser-Signed x402 v2 Sequence Diagram (Chapter 05)
// ============================================================================

function X402SequenceDiagram() {
  return (
    <DiagramShell
      title="Zero-Secret Browser-Signed x402 v2 Protocol Flow"
      subtitle="agentSecretKey stays locked inside the browser; MeridianAgentPolicy emits 0 events inside enforce()."
      badge="Sequence Motion"
      inspector={
        <p className="leading-relaxed text-slate-600">
          <strong className="text-slate-900">Key Security Invariant:</strong>{" "}
          Verify independently via{" "}
          <code className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[11px]">
            git grep agentSecretKey -- web/src/
          </code>{" "}
          (0 matches). Only the signed Soroban transaction XDR crosses HTTP.
        </p>
      }
    >
      {() => (
        <svg
          viewBox="0 0 900 340"
          className="h-auto w-full select-none text-slate-900"
          role="img"
          aria-label="Zero-secret browser-signed x402 v2 sequence diagram"
        >
          <defs>
            <marker id="x402-arr-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB" />
            </marker>
            <marker id="x402-arr-em" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#059669" />
            </marker>
            <marker id="x402-arr-am" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#D97706" />
            </marker>
          </defs>

          {/* Actors */}
          <rect x="24" y="16" width="230" height="46" rx="10" fill="#1E3A8A" fillOpacity="0.12" stroke="#2563EB" strokeWidth="1.4" />
          <text x="139" y="37" textAnchor="middle" fontSize="12.5" fontWeight="700" fill="currentColor">Browser Vault (/agents, /tour)</text>
          <text x="139" y="53" textAnchor="middle" fontSize="10.5" fill="#2563EB">Holds Ephemeral Agent Key Locally</text>

          <rect x="335" y="16" width="230" height="46" rx="10" fill="#059669" fillOpacity="0.12" stroke="#059669" strokeWidth="1.4" />
          <text x="450" y="37" textAnchor="middle" fontSize="12.5" fontWeight="700" fill="currentColor">Meridian x402 Server (:4020)</text>
          <text x="450" y="53" textAnchor="middle" fontSize="10.5" fill="#059669">/api/x402/agent/prepare &amp; /pay</text>

          <rect x="646" y="16" width="230" height="46" rx="10" fill="#D97706" fillOpacity="0.12" stroke="#D97706" strokeWidth="1.4" />
          <text x="761" y="37" textAnchor="middle" fontSize="12.5" fontWeight="700" fill="currentColor">x402 Facilitator + Testnet</text>
          <text x="761" y="53" textAnchor="middle" fontSize="10.5" fill="#D97706">OZ Channels / AgentSmith + Policy</text>

          {/* Lifelines */}
          <line x1="139" y1="62" x2="139" y2="320" stroke="currentColor" strokeOpacity="0.2" strokeDasharray="4 4" />
          <line x1="450" y1="62" x2="450" y2="320" stroke="currentColor" strokeOpacity="0.2" strokeDasharray="4 4" />
          <line x1="761" y1="62" x2="761" y2="320" stroke="currentColor" strokeOpacity="0.2" strokeDasharray="4 4" />

          {/* Step 1: prepare */}
          <line x1="145" y1="96" x2="440" y2="96" stroke="#2563EB" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#x402-arr-blue)" />
          <text x="292" y="88" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">1. POST /api/x402/agent/prepare (public params only)</text>

          {/* Step 2: return unsigned AuthEntry */}
          <line x1="444" y1="132" x2="149" y2="132" stroke="#059669" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#x402-arr-em)" />
          <text x="296" y="124" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">2. Unsigned USDC transfer + AuthEntry XDR (HTTP 402)</text>

          {/* Step 3: Local Sign Box */}
          <rect x="34" y="152" width="210" height="44" rx="10" fill="#1E3A8A" fillOpacity="0.16" stroke="#2563EB" strokeWidth="1.5" />
          <circle cx="50" cy="174" r="5" fill="#2563EB" className="meridian-pulse-node" />
          <text x="63" y="170" fontSize="11" fontWeight="700" fill="currentColor">3. Local Browser Ed25519 Sign</text>
          <text x="63" y="186" fontSize="10" fill="#2563EB">Secret NEVER leaves browser</text>

          {/* Step 4: pay */}
          <line x1="145" y1="224" x2="440" y2="224" stroke="#2563EB" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#x402-arr-blue)" />
          <text x="292" y="216" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">4. POST /api/x402/agent/pay (signedTxXdr)</text>

          {/* Step 5: Facilitator settle */}
          <line x1="456" y1="252" x2="751" y2="252" stroke="#D97706" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#x402-arr-am)" />
          <text x="603" y="244" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">5. Enforce MeridianAgentPolicy (0 policy events)</text>

          {/* Step 6: Settled or Refused */}
          <line x1="755" y1="286" x2="460" y2="286" stroke="#059669" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#x402-arr-em)" />
          <text x="607" y="278" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">6. 1 SAC transfer event → Finalized Tx / #4019 / #4009</text>

          {/* Step 7: HTTP 200 payload */}
          <line x1="444" y1="312" x2="149" y2="312" stroke="#059669" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#x402-arr-em)" />
          <text x="296" y="304" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">7. HTTP 200 Paid JSON + Stellar Expert Tx Link</text>
        </svg>
      )}
    </DiagramShell>
  );
}

// ============================================================================
// 3. CAP-84 W... Muxed Invoice Dual-Rail Flow (Chapter 04)
// ============================================================================

function Cap84MuxedFlowDiagram() {
  return (
    <DiagramShell
      title="Protocol 30 CAP-84 W... Muxed Invoice Dual-Rail Settlement"
      subtitle="Rail 1 supports any external Stellar wallet sending USDC directly to W...; Rail 2 settles atomically in one call."
      badge="CAP-84 Flow"
    >
      {() => (
        <svg
          viewBox="0 0 900 260"
          className="h-auto w-full select-none text-slate-900"
          role="img"
          aria-label="CAP-84 W... muxed invoice settlement diagram"
        >
          <defs>
            <marker id="cap84-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB" />
            </marker>
            <marker id="cap84-em" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#059669" />
            </marker>
          </defs>

          {/* Rail 1 Top Row */}
          <text x="24" y="28" fontSize="11" fontWeight="700" fill="#2563EB">RAIL 1 · DIRECT W... TRANSFER + RPC RECONCILE</text>
          <rect x="24" y="38" width="186" height="72" rx="12" fill="#1E3A8A" fillOpacity="0.1" stroke="#2563EB" strokeWidth="1.3" />
          <text x="117" y="64" textAnchor="middle" fontSize="12" fontWeight="700" fill="currentColor">Client Wallet / SEP-7</text>
          <text x="117" y="84" textAnchor="middle" fontSize="10.5" fill="currentColor" opacity="0.72">Transfers Circle USDC</text>
          <text x="117" y="99" textAnchor="middle" fontSize="10" fill="#2563EB">to W... (id = invoice_id)</text>

          <line x1="210" y1="74" x2="256" y2="74" stroke="#2563EB" strokeWidth="2" className="meridian-flow-line" markerEnd="url(#cap84-blue)" />

          <rect x="262" y="38" width="196" height="72" rx="12" fill="#1E3A8A" fillOpacity="0.1" stroke="#2563EB" strokeWidth="1.3" />
          <text x="360" y="64" textAnchor="middle" fontSize="12" fontWeight="700" fill="currentColor">USDC SAC Event</text>
          <text x="360" y="84" textAnchor="middle" fontSize="10.5" fill="currentColor" opacity="0.72">Credits C... Balance Live</text>
          <text x="360" y="99" textAnchor="middle" fontSize="10" fill="#2563EB">Emits to_muxed_id = #N</text>

          <line x1="458" y1="74" x2="504" y2="74" stroke="#2563EB" strokeWidth="2" className="meridian-flow-line" markerEnd="url(#cap84-blue)" />

          <rect x="510" y="38" width="168" height="72" rx="12" fill="#059669" fillOpacity="0.1" stroke="#059669" strokeWidth="1.3" />
          <text x="594" y="64" textAnchor="middle" fontSize="12" fontWeight="700" fill="currentColor">RPC getEvents</text>
          <text x="594" y="84" textAnchor="middle" fontSize="10.5" fill="currentColor" opacity="0.72">Auto-matches TxHash</text>
          <text x="594" y="99" textAnchor="middle" fontSize="10" fill="#059669">Ready to Reconcile</text>

          <line x1="678" y1="74" x2="718" y2="74" stroke="#059669" strokeWidth="2" className="meridian-flow-line" markerEnd="url(#cap84-em)" />

          <rect x="724" y="38" width="152" height="72" rx="12" fill="#059669" fillOpacity="0.14" stroke="#059669" strokeWidth="1.5" />
          <text x="800" y="64" textAnchor="middle" fontSize="12" fontWeight="700" fill="currentColor">Invoice Paid</text>
          <text x="800" y="84" textAnchor="middle" fontSize="10" fill="currentColor" opacity="0.75">record_muxed_settlement</text>
          <text x="800" y="99" textAnchor="middle" fontSize="10" fill="#059669">Replay Guard #5010</text>

          {/* Rail 2 Bottom Row */}
          <text x="24" y="156" fontSize="11" fontWeight="700" fill="#059669">RAIL 2 · ATOMIC SOROBAN PAY_INVOICE (CEI-SAFE)</text>
          <rect x="24" y="166" width="248" height="72" rx="12" fill="#059669" fillOpacity="0.1" stroke="#059669" strokeWidth="1.3" />
          <text x="148" y="192" textAnchor="middle" fontSize="12" fontWeight="700" fill="currentColor">Soroban Payer → pay_invoice()</text>
          <text x="148" y="212" textAnchor="middle" fontSize="10.5" fill="currentColor" opacity="0.72">Synthesizes ScAddress::MuxedContract</text>
          <text x="148" y="227" textAnchor="middle" fontSize="10" fill="#059669">Updates Paid BEFORE external call</text>

          <line x1="272" y1="202" x2="340" y2="202" stroke="#059669" strokeWidth="2" className="meridian-flow-line" markerEnd="url(#cap84-em)" />

          <rect x="346" y="166" width="530" height="72" rx="12" fill="#059669" fillOpacity="0.14" stroke="#059669" strokeWidth="1.5" />
          <circle cx="370" cy="202" r="5" fill="#10B981" className="meridian-pulse-node" />
          <text x="388" y="195" fontSize="12.5" fontWeight="700" fill="currentColor">Atomic Circle USDC Transfer + On-Chain InvoiceReceipt</text>
          <text x="388" y="216" fontSize="10.5" fill="currentColor" opacity="0.75">
            Emits SAC to_muxed_id = invoice_id · Blocks double-payment fail-closed with #5006 InvoiceNotOpen
          </text>
        </svg>
      )}
    </DiagramShell>
  );
}

// ============================================================================
// 4. 3-Oracle Fail-Closed Guard & Skewed vs Parity AMM Diagram (Chapter 04)
// ============================================================================

function OracleGuardAmmDiagram() {
  return (
    <DiagramShell
      title="Live 3-Oracle Fail-Closed Guard vs Skewed & Parity Soroswap Pools"
      subtitle="OracleGuard enforces 3-source median & spread before funds move — refusing distorted pools (#7021) and settling parity payouts."
      badge="Fail-Closed Guard"
    >
      {() => (
        <svg
          viewBox="0 0 900 280"
          className="h-auto w-full select-none text-slate-900"
          role="img"
          aria-label="3-Oracle fail-closed guard vs skewed and parity Soroswap pools"
        >
          <defs>
            <marker id="og-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB" />
            </marker>
            <marker id="og-rose" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#E11D48" />
            </marker>
            <marker id="og-em" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#059669" />
            </marker>
          </defs>

          {/* Left: 3 Oracles */}
          <rect x="20" y="24" width="215" height="62" rx="10" fill="#1E3A8A" fillOpacity="0.1" stroke="#2563EB" strokeWidth="1.2" />
          <text x="34" y="49" fontSize="12" fontWeight="700" fill="currentColor">Reflector CEX / FX</text>
          <text x="34" y="68" fontSize="10" fill="currentColor" opacity="0.7">CCYOZJCO... · CCSSOHTB...</text>

          <rect x="20" y="108" width="215" height="62" rx="10" fill="#1E3A8A" fillOpacity="0.1" stroke="#2563EB" strokeWidth="1.2" />
          <text x="34" y="133" fontSize="12" fontWeight="700" fill="currentColor">RedStone MultiFeed</text>
          <text x="34" y="152" fontSize="10" fill="currentColor" opacity="0.7">CBIHT4HV... (USDC &amp; XLM)</text>

          <rect x="20" y="192" width="215" height="62" rx="10" fill="#1E3A8A" fillOpacity="0.1" stroke="#2563EB" strokeWidth="1.2" />
          <text x="34" y="217" fontSize="12" fontWeight="700" fill="currentColor">Chainlink Proxy (Testnet)</text>
          <text x="34" y="236" fontSize="10" fill="currentColor" opacity="0.7">CBUF6IAD... · 24h heartbeat</text>

          {/* Feed arrows -> OracleGuard */}
          <path d="M 235 55 C 275 55, 275 125, 312 125" fill="none" stroke="#2563EB" strokeWidth="1.8" className="meridian-flow-line" markerEnd="url(#og-blue)" />
          <path d="M 235 139 L 312 139" fill="none" stroke="#2563EB" strokeWidth="1.8" className="meridian-flow-line" markerEnd="url(#og-blue)" />
          <path d="M 235 223 C 275 223, 275 155, 312 155" fill="none" stroke="#2563EB" strokeWidth="1.8" className="meridian-flow-line" markerEnd="url(#og-blue)" />

          {/* Center: OracleGuard */}
          <rect x="318" y="66" width="222" height="148" rx="14" fill="#1E3A8A" fillOpacity="0.14" stroke="#2563EB" strokeWidth="1.8" />
          <circle cx="338" cy="92" r="5" fill="#2563EB" className="meridian-pulse-node" />
          <text x="352" y="96" fontSize="13" fontWeight="700" fill="currentColor">OracleGuard</text>
          <text x="338" y="118" fontSize="10.5" fill="currentColor" opacity="0.75">CASLGWYL... · 14-dec USD</text>
          <text x="338" y="142" fontSize="10.5" fill="currentColor" opacity="0.82">• Min quorum + heartbeat check</text>
          <text x="338" y="160" fontSize="10.5" fill="currentColor" opacity="0.82">• Cross-oracle spread bps</text>
          <text x="338" y="178" fontSize="10.5" fill="currentColor" opacity="0.82">• 256-bit min_acceptable_out</text>
          <text x="338" y="198" fontSize="10" fontWeight="600" fill="#2563EB">Pre-quote &amp; post-delta checks</text>

          {/* Branch 1: Skewed Public Pool -> REFUSED #7021 */}
          <path d="M 540 112 C 580 112, 580 78, 616 78" fill="none" stroke="#E11D48" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#og-rose)" />
          <rect x="622" y="28" width="258" height="98" rx="12" fill="#E11D48" fillOpacity="0.11" stroke="#E11D48" strokeWidth="1.6" />
          <text x="638" y="54" fontSize="12" fontWeight="700" fill="#E11D48">Public Skewed Pool (CDZUMBFK...)</text>
          <text x="638" y="74" fontSize="10.5" fill="currentColor" opacity="0.78">Pair CDA3ZNR4... trades far off FX</text>
          <text x="638" y="94" fontSize="10.5" fontWeight="700" fill="#E11D48">BLOCKED #7021 SwapPriceGuardRefused</text>
          <text x="638" y="112" fontSize="10" fill="currentColor" opacity="0.7">Verified via live enforcing simulation</text>

          {/* Branch 2: Parity Pool -> DELIVERED EURC */}
          <path d="M 540 168 C 580 168, 580 202, 616 202" fill="none" stroke="#059669" strokeWidth="2.1" className="meridian-flow-line" markerEnd="url(#og-em)" />
          <rect x="622" y="152" width="258" height="98" rx="12" fill="#059669" fillOpacity="0.12" stroke="#059669" strokeWidth="1.6" />
          <text x="638" y="178" fontSize="12" fontWeight="700" fill="#059669">Parity Swap Pool (CBYJB3D5...)</text>
          <text x="638" y="198" fontSize="10.5" fill="currentColor" opacity="0.78">Pair CDAVONSW... seeded at 3-oracle parity</text>
          <text x="638" y="218" fontSize="10.5" fontWeight="700" fill="#059669">APPROVED → Circle EURC to Supplier</text>
          <text x="638" y="236" fontSize="10" fill="currentColor" opacity="0.7">Same WASM 73a0d618... (zero-admin)</text>
        </svg>
      )}
    </DiagramShell>
  );
}

// ============================================================================
// 5. CAP-87 FIPS-204 ML-DSA-65 Post-Quantum Recovery Pipeline (Chapter 04)
// ============================================================================

function MlDsaRecoveryDiagram() {
  return (
    <DiagramShell
      title="Protocol 30 CAP-87 FIPS-204 ML-DSA-65 Verification Pipeline"
      subtitle="Bridges 1,952B post-quantum keys into OZ v0.8.0's 256B external-key limit via 32B sha256(pk) commitment."
      badge="CAP-87 PQ"
    >
      {() => (
        <svg
          viewBox="0 0 900 200"
          className="h-auto w-full select-none text-slate-900"
          role="img"
          aria-label="CAP-87 ML-DSA-65 post-quantum verification pipeline"
        >
          <defs>
            <marker id="pq-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB" />
            </marker>
            <marker id="pq-em" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#059669" />
            </marker>
          </defs>

          <rect x="20" y="34" width="200" height="128" rx="12" fill="#1E3A8A" fillOpacity="0.1" stroke="#2563EB" strokeWidth="1.3" />
          <text x="34" y="60" fontSize="11" fontWeight="700" fill="#2563EB">1. BROWSER KEYGEN</text>
          <text x="34" y="82" fontSize="12.5" fontWeight="700" fill="currentColor">@noble/post-quantum</text>
          <text x="34" y="104" fontSize="10.5" fill="currentColor" opacity="0.75">pk: 1,952 bytes</text>
          <text x="34" y="122" fontSize="10.5" fill="currentColor" opacity="0.75">sig: 3,309 bytes</text>
          <text x="34" y="142" fontSize="10" fontWeight="600" fill="#2563EB">wire = pk || sig (5,261 B)</text>

          <line x1="220" y1="98" x2="262" y2="98" stroke="#2563EB" strokeWidth="2" className="meridian-flow-line" markerEnd="url(#pq-blue)" />

          <rect x="268" y="34" width="194" height="128" rx="12" fill="#1E3A8A" fillOpacity="0.12" stroke="#2563EB" strokeWidth="1.4" />
          <text x="282" y="60" fontSize="11" fontWeight="700" fill="#2563EB">2. OZ v0.8.0 STORAGE</text>
          <text x="282" y="82" fontSize="12.5" fontWeight="700" fill="currentColor">32B Commitment</text>
          <text x="282" y="104" fontSize="10.5" fill="currentColor" opacity="0.75">key_data = sha256(pk)</text>
          <text x="282" y="122" fontSize="10.5" fill="currentColor" opacity="0.75">Fits under 256B OZ cap</text>
          <text x="282" y="142" fontSize="10" fill="currentColor" opacity="0.65">No custom SA WASM</text>

          <line x1="462" y1="98" x2="504" y2="98" stroke="#2563EB" strokeWidth="2" className="meridian-flow-line" markerEnd="url(#pq-blue)" />

          <rect x="510" y="34" width="174" height="128" rx="12" fill="#059669" fillOpacity="0.11" stroke="#059669" strokeWidth="1.4" />
          <text x="524" y="60" fontSize="11" fontWeight="700" fill="#059669">3. VERIFIER CHECK</text>
          <text x="524" y="82" fontSize="12.5" fontWeight="700" fill="currentColor">MlDsaVerifier</text>
          <text x="524" y="104" fontSize="10.5" fill="currentColor" opacity="0.75">#4100 len(key) == 32</text>
          <text x="524" y="122" fontSize="10.5" fill="currentColor" opacity="0.75">#4101 len(sig) == 5,261</text>
          <text x="524" y="142" fontSize="10.5" fill="currentColor" opacity="0.75">#4102 sha256(pk) match</text>

          <line x1="684" y1="98" x2="720" y2="98" stroke="#059669" strokeWidth="2" className="meridian-flow-line" markerEnd="url(#pq-em)" />

          <rect x="726" y="34" width="154" height="128" rx="12" fill="#059669" fillOpacity="0.16" stroke="#059669" strokeWidth="1.6" />
          <circle cx="744" cy="56" r="5" fill="#10B981" className="meridian-pulse-node" />
          <text x="756" y="60" fontSize="10.5" fontWeight="700" fill="#059669">4. HOST CAP-87</text>
          <text x="740" y="84" fontSize="12" fontWeight="700" fill="currentColor">ml_dsa_65_verify</text>
          <text x="740" y="106" fontSize="10" fill="currentColor" opacity="0.75">Context:</text>
          <text x="740" y="122" fontSize="10" fontWeight="600" fill="#059669">"meridian-mldsa-v1"</text>
          <text x="740" y="144" fontSize="10" fill="currentColor" opacity="0.7">Moves USDC on-chain</text>
        </svg>
      )}
    </DiagramShell>
  );
}

export function DocInteractiveDiagram({ id }: { id: DocDiagramId }) {
  switch (id) {
    case "architecture-topology":
      return <ArchitectureTopologyDiagram />;
    case "x402-zero-secret":
      return <X402SequenceDiagram />;
    case "cap84-muxed-flow":
      return <Cap84MuxedFlowDiagram />;
    case "oracle-guard-amm":
      return <OracleGuardAmmDiagram />;
    case "mldsa-recovery":
      return <MlDsaRecoveryDiagram />;
  }
}
