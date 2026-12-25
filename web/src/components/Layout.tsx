import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  ArrowLeftRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  Eye,
  FileCheck2,
  Fingerprint,
  LayoutDashboard,
  LogOut,
  Menu,
  PlayCircle,
  PlusCircle,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import {
  VERIFIED_BASELINE_ACCOUNTS,
  useMeridian,
} from "../context/MeridianContext";
import {
  AddressPill,
  Button,
  Spinner,
  StatusBadge,
  truncateMiddle,
} from "./UiPrimitives";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { accountExplorerUrl } from "../lib/stellar";

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  highlight?: boolean;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: "Start",
    items: [
      { to: "/", label: "Overview", icon: LayoutDashboard },
      {
        to: "/tour",
        label: "Verify in 5 Min",
        icon: PlayCircle,
        highlight: true,
      },
    ],
  },
  {
    title: "Money Account",
    items: [
      { to: "/invoices", label: "Receive", icon: Receipt },
      { to: "/grow", label: "Grow", icon: TrendingUp },
      { to: "/pay", label: "Pay", icon: ArrowLeftRight },
      { to: "/agents", label: "Agents (x402)", icon: Bot },
    ],
  },
  {
    title: "Security & Proof",
    items: [
      { to: "/recovery", label: "PQ Recovery", icon: ShieldCheck },
      { to: "/proof", label: "Proof & Status", icon: FileCheck2 },
      { to: "/docs", label: "Docs", icon: BookOpen },
    ],
  },
];

function MeridianLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`flex min-w-0 items-center ${compact ? "gap-1.5" : "gap-2.5"}`}>
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg bg-[#1E3A8A] text-white shadow-xs ${
          compact ? "h-7 w-7 sm:h-8 sm:w-8" : "h-8 w-8"
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          className={compact ? "h-4 w-4 sm:h-4.5 sm:w-4.5" : "h-4.5 w-4.5"}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3a14.5 14.5 0 0 0 0 18 14.5 14.5 0 0 0 0-18" />
          <path d="M3 12h18" />
        </svg>
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span
            className={`font-semibold tracking-tight text-slate-900 ${
              compact ? "whitespace-nowrap text-[13px] sm:text-sm" : "truncate text-sm"
            }`}
          >
            Meridian
          </span>
          {!compact ? (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-slate-600">
              P30
            </span>
          ) : null}
        </div>
        {!compact ? (
          <p className="truncate text-[11px] text-slate-500">
            Stellar Money Account
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function Layout() {
  const location = useLocation();
  const {
    health,
    healthLedger,
    healthLoading,
    savedAccounts,
    activeAccount,
    canSign,
    summary,
    summaryLoading,
    accountActionBusy,
    refreshSummary,
    createFreshAccount,
    fundActiveAccount,
    inspectAccount,
    switchAccount,
    removeAccount,
    clearReadOnlyAccounts,
    resetAccount,
  } = useMeridian();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [inspectInput, setInspectInput] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close mobile drawer and dropdown and reset scroll position on route changes
  useEffect(() => {
    setMobileOpen(false);
    setAccountMenuOpen(false);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      document.documentElement.scrollTop = 0;
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0, left: 0, behavior: "instant" });
        document.documentElement.scrollTop = 0;
      });
    }
  }, [location.pathname]);

  // Close account dropdown on outside click
  useEffect(() => {
    if (!accountMenuOpen) return;
    const handleClick = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [accountMenuOpen]);

  const handleQuickCreateAndFund = async () => {
    setMenuError(null);
    try {
      await createFreshAccount({ fundUsdc: "15" });
      setAccountMenuOpen(false);
    } catch (err) {
      setMenuError(
        err instanceof Error ? err.message : "Failed to deploy Smart Account"
      );
    }
  };

  const handleQuickFund = async () => {
    setMenuError(null);
    try {
      await fundActiveAccount("15");
    } catch (err) {
      setMenuError(
        err instanceof Error ? err.message : "Failed to fund Circle USDC"
      );
    }
  };

  const handleInspectCustomAddress = (e: React.FormEvent) => {
    e.preventDefault();
    setMenuError(null);
    const clean = inspectInput.trim().toUpperCase();
    if (!StrKey.isValidContract(clean)) {
      setMenuError(
        "Enter a valid Stellar Testnet Smart Account contract address (56-character C... address)."
      );
      return;
    }
    inspectAccount(clean, `Inspected Account (${truncateMiddle(clean, 4, 4)})`);
    setInspectInput("");
    setAccountMenuOpen(false);
  };

  const renderSidebarNav = () => (
    <div className="flex h-full flex-col">
      {/* Brand Header */}
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 px-5">
        <NavLink to="/" className="min-w-0 focus:outline-none">
          <MeridianLogo />
        </NavLink>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
          aria-label="Close navigation menu"
        >
          <X className="h-4.5 w-4.5" />
        </button>
      </div>

      {/* Navigation Groups */}
      <nav
        aria-label="Primary navigation"
        className="meridian-scroll flex-1 space-y-6 overflow-y-auto px-3 py-5"
      >
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {group.title}
            </p>
            <ul className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.to === "/"}
                      className={({ isActive }) =>
                        `group flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                          isActive
                            ? "bg-indigo-50 text-[#1E3A8A]"
                            : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900"
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <span className="flex min-w-0 items-center gap-2.5">
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isActive
                                  ? "text-[#1E3A8A]"
                                  : "text-slate-400 group-hover:text-slate-600"
                              }`}
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          {item.highlight ? (
                            <span className="shrink-0 rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-[#1E3A8A]">
                              Live
                            </span>
                          ) : null}
                        </>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Sidebar Network Footer */}
      <div className="shrink-0 border-t border-slate-200 p-3">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium text-slate-700">
              <span
                className={`h-2 w-2 rounded-full ${
                  health?.rpcStatus === "healthy"
                    ? "bg-emerald-500"
                    : healthLoading
                      ? "bg-amber-400"
                      : "bg-rose-500"
                }`}
              />
              Stellar Testnet
            </span>
            <span className="mono-num text-[11px] font-medium text-slate-500">
              {health?.protocolVersion ? `v${health.protocolVersion}` : "P30"}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>Latest ledger</span>
            <span className="mono-num font-medium text-slate-700">
              {healthLedger ? `#${healthLedger.toLocaleString()}` : "Syncing..."}
            </span>
          </div>
        </div>
        <div className="mt-2.5 flex items-center justify-between px-1 text-[11px] text-slate-500">
          <a
            href="https://github.com/jubayir-hub-69/Meridian/blob/main/SECURITY.md"
            target="_blank"
            rel="noreferrer"
            className="hover:text-[#1E3A8A] hover:underline"
          >
            Security Policy
          </a>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <a
            href="https://github.com/jubayir-hub-69/Meridian/blob/main/LICENSE"
            target="_blank"
            rel="noreferrer"
            className="hover:text-[#1E3A8A] hover:underline"
          >
            MIT License
          </a>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Fixed Sidebar (244px) */}
      <aside className="hidden border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F172A] lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-[244px] lg:flex-col lg:border-r">
        {renderSidebarNav()}
      </aside>

      {/* Mobile & Tablet Slide-Over Drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="fixed inset-y-0 left-0 z-50 flex w-[264px] max-w-[85vw] flex-col border-r border-slate-200 bg-white shadow-xl">
            {renderSidebarNav()}
          </aside>
        </div>
      ) : null}

      {/* Main Column */}
      <div className="flex min-h-screen flex-col lg:pl-[244px]">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center justify-between gap-1.5 border-b border-slate-200 bg-white/95 px-3 backdrop-blur sm:gap-3 sm:px-6 lg:px-8">
          {/* Left: Hamburger (mobile/tablet) or Live Ledger Pill (desktop) */}
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="inline-flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 sm:h-9 sm:w-9 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4 sm:h-4.5 sm:w-4.5" />
            </button>
            <div className="min-w-0 lg:hidden">
              <NavLink to="/" className="focus:outline-none">
                <MeridianLogo compact />
              </NavLink>
            </div>
            <div className="hidden min-w-0 items-center gap-2.5 lg:flex">
              <StatusBadge
                variant={health?.rpcStatus === "healthy" ? "emerald" : "amber"}
                dot
              >
                {health?.rpcStatus === "healthy"
                  ? "Live Stellar Testnet"
                  : "Connecting Testnet"}
              </StatusBadge>
              {healthLedger ? (
                <span className="mono-num text-xs text-slate-500">
                  Ledger #{healthLedger.toLocaleString()}
                </span>
              ) : null}
              {health?.protocolVersion ? (
                <span className="text-xs text-slate-400">
                  · Protocol {health.protocolVersion}
                </span>
              ) : null}
            </div>
          </div>

          {/* Right: Single Theme Switcher + Active Account Status & Switcher */}
          <div className="relative flex shrink-0 items-center gap-1.5 sm:gap-2" ref={menuRef}>
            <ThemeSwitcher compact />
            {activeAccount ? (
              <button
                type="button"
                onClick={() => setAccountMenuOpen((prev) => !prev)}
                className="inline-flex max-w-[132px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-800 shadow-2xs transition-colors hover:bg-slate-50 sm:max-w-none sm:gap-2 sm:px-3 sm:text-xs"
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    activeAccount.mode === "inspect"
                      ? "bg-amber-500"
                      : "bg-emerald-500"
                  }`}
                />
                <span className="mono-num truncate font-semibold text-slate-900">
                  {truncateMiddle(activeAccount.contractId, 4, 4)}
                </span>
                {summary ? (
                  <span className="mono-num hidden rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 sm:inline">
                    {Number(summary.balances.USDC.amount).toFixed(2)} USDC
                  </span>
                ) : summaryLoading ? (
                  <Spinner size="xs" className="hidden text-slate-400 sm:inline" />
                ) : null}
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  loading={accountActionBusy}
                  icon={<Wallet className="h-3.5 w-3.5" />}
                  onClick={() => setAccountMenuOpen((prev) => !prev)}
                >
                  <span className="hidden sm:inline">Connect Account</span>
                  <span className="sm:hidden">Account</span>
                </Button>
              </div>
            )}

            {/* Account Popover Menu */}
            {accountMenuOpen ? (
              <div
                role="menu"
                className="meridian-scroll absolute top-12 right-0 z-40 max-h-[82vh] w-[340px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-lg"
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Testnet Smart Account
                    </p>
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {activeAccount ? activeAccount.label : "No Account Active"}
                    </p>
                  </div>
                  {activeAccount ? (
                    <StatusBadge
                      variant={
                        activeAccount.mode === "inspect"
                          ? "amber"
                          : activeAccount.mode === "passkey"
                            ? "indigo"
                            : "emerald"
                      }
                    >
                      {activeAccount.mode === "inspect"
                        ? "Inspect"
                        : activeAccount.mode === "passkey"
                          ? "Passkey"
                          : "Session"}
                    </StatusBadge>
                  ) : null}
                </div>

                {activeAccount ? (
                  <div className="mt-3 space-y-3">
                    <AddressPill
                      address={activeAccount.contractId}
                      label="Account"
                      explorerUrl={accountExplorerUrl(activeAccount.contractId)}
                      className="w-full justify-between"
                    />

                    {summary ? (
                      <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2.5 text-center">
                        <div className="min-w-0">
                          <p className="text-[10px] font-medium text-slate-500">
                            USDC
                          </p>
                          <p className="mono-num truncate text-xs font-semibold text-slate-900">
                            {summary.balances.USDC.amount.toFixed(2)}
                          </p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[10px] font-medium text-slate-500">
                            EURC
                          </p>
                          <p className="mono-num truncate text-xs font-semibold text-slate-900">
                            {summary.balances.EURC.amount.toFixed(2)}
                          </p>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[10px] font-medium text-slate-500">
                            XLM
                          </p>
                          <p className="mono-num truncate text-xs font-semibold text-slate-900">
                            {summary.balances.XLM.amount.toFixed(2)}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    <div className="flex flex-col gap-2">
                      {canSign ? (
                        <Button
                          variant="outline"
                          size="sm"
                          fullWidth
                          loading={accountActionBusy}
                          icon={<Sparkles className="h-3.5 w-3.5" />}
                          onClick={handleQuickFund}
                        >
                          Fund +15 Real Circle USDC
                        </Button>
                      ) : null}
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          icon={<RefreshCw className="h-3.5 w-3.5" />}
                          loading={summaryLoading}
                          onClick={() => void refreshSummary()}
                        >
                          Refresh
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          icon={<LogOut className="h-3.5 w-3.5" />}
                          onClick={() => {
                            resetAccount(false);
                            setAccountMenuOpen(false);
                          }}
                        >
                          Disconnect
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Your Saved Accounts (1-Click Switch & Remove) */}
                {savedAccounts.length > 0 ? (
                  <div className="mt-3 border-t border-slate-100 pt-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Your Saved Accounts ({savedAccounts.length})
                      </p>
                      {savedAccounts.some((a) => a.mode === "inspect") ? (
                        <button
                          type="button"
                          onClick={() => {
                            clearReadOnlyAccounts();
                            setConfirmRemoveId(null);
                          }}
                          className="text-[10px] font-medium text-slate-500 hover:text-rose-600 hover:underline"
                        >
                          Clear Read-Only
                        </button>
                      ) : (
                        <span className="text-[10px] text-slate-400">
                          Switch or remove
                        </span>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {savedAccounts.map((acct) => {
                        const isActive =
                          activeAccount?.contractId === acct.contractId;
                        const isConfirming = confirmRemoveId === acct.contractId;
                        const modeLabel =
                          acct.mode === "passkey"
                            ? "Passkey"
                            : acct.mode === "inspect"
                              ? "Inspect"
                              : "Session";
                        const modeStyle =
                          acct.mode === "passkey"
                            ? "bg-indigo-50 text-[#1E3A8A] border-indigo-200/80"
                            : acct.mode === "inspect"
                              ? "bg-amber-50 text-amber-800 border-amber-200/80"
                              : "bg-emerald-50 text-emerald-800 border-emerald-200/80";

                        return (
                          <div
                            key={acct.contractId}
                            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                              isActive
                                ? "border-indigo-300 bg-indigo-50/50"
                                : "border-slate-200 bg-white hover:bg-slate-50"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                switchAccount(acct.contractId);
                                setConfirmRemoveId(null);
                                setAccountMenuOpen(false);
                              }}
                              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                              aria-label={`Switch to ${acct.label} (${acct.contractId})`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  {isActive ? (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                  ) : null}
                                  <span className="truncate font-medium text-slate-800">
                                    {acct.label}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5">
                                  <span
                                    className={`inline-flex rounded border px-1.5 py-0.25 text-[10px] font-medium ${modeStyle}`}
                                  >
                                    {modeLabel}
                                  </span>
                                  <span className="mono-num truncate text-[11px] text-slate-500">
                                    {truncateMiddle(acct.contractId, 5, 4)}
                                  </span>
                                </div>
                              </div>
                            </button>
                            {isConfirming ? (
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    removeAccount(acct.contractId);
                                    setConfirmRemoveId(null);
                                  }}
                                  className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                                >
                                  Remove
                                </button>
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    setConfirmRemoveId(null);
                                  }}
                                  className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  if (acct.mode === "inspect") {
                                    removeAccount(acct.contractId);
                                  } else {
                                    setConfirmRemoveId(acct.contractId);
                                  }
                                }}
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-slate-200/80 bg-slate-50 text-slate-500 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                                title={
                                  acct.mode === "inspect"
                                    ? "Remove read-only entry"
                                    : "Remove saved account from browser"
                                }
                                aria-label={`Remove ${acct.label}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {/* Create New Accounts (Always Accessible, Never Loses Prior Accounts) */}
                <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Create In-App Account
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    fullWidth
                    loading={accountActionBusy}
                    icon={<PlusCircle className="h-3.5 w-3.5" />}
                    onClick={handleQuickCreateAndFund}
                  >
                    Create New Session Account (+15 USDC)
                  </Button>
                  <NavLink
                    to="/recovery"
                    onClick={() => setAccountMenuOpen(false)}
                    className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900"
                  >
                    <Fingerprint className="h-3.5 w-3.5 shrink-0" />
                    <span>Passkey Account Setup</span>
                  </NavLink>
                </div>

                <div className="mt-3 border-t border-slate-100 pt-3">
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Or Inspect Verified Testnet Accounts
                  </p>
                  <div className="space-y-1.5">
                    {VERIFIED_BASELINE_ACCOUNTS.map((acct) => (
                      <button
                        key={acct.id}
                        type="button"
                        onClick={() => {
                          inspectAccount(acct.id, acct.label);
                          setAccountMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-50"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Eye className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span className="truncate font-medium text-slate-700">
                            {acct.label}
                          </span>
                        </span>
                        <span className="mono-num shrink-0 text-[11px] text-slate-500">
                          {truncateMiddle(acct.id, 4, 4)}
                        </span>
                      </button>
                    ))}
                  </div>

                  {/* Inspect Any Testnet Smart Account by Address (Read-Only) */}
                  <form
                    onSubmit={handleInspectCustomAddress}
                    className="mt-2.5 flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      value={inspectInput}
                      onChange={(e) => setInspectInput(e.target.value)}
                      placeholder="Paste any Testnet C... address"
                      aria-label="Paste any Stellar Testnet C... Smart Account address to inspect"
                      className="mono-num min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] text-slate-900 placeholder:text-slate-400 focus:border-[#1E3A8A]"
                    />
                    <Button type="submit" variant="outline" size="sm">
                      Inspect
                    </Button>
                  </form>
                </div>

                {menuError ? (
                  <p className="mt-2.5 rounded-lg bg-rose-50 px-2.5 py-2 text-xs text-rose-700">
                    {menuError}
                  </p>
                ) : null}

                <p className="mt-3 text-[11px] leading-relaxed text-slate-400">
                  Stellar Testnet only. Saved in browser <code>localStorage</code>;
                  paste any <code>C...</code> address above for read-only inspection.
                </p>
              </div>
            ) : null}
          </div>
        </header>

        {/* Main Content */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>

        {/* Subtle Institutional Footer */}
        <footer className="border-t border-slate-200 bg-white/60">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
            <p>
              Meridian · Stellar Testnet (Protocol 30) · Live on-chain data.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <NavLink to="/proof" className="hover:text-[#1E3A8A]">
                On-Chain Proof
              </NavLink>
              <NavLink to="/docs" className="hover:text-[#1E3A8A]">
                Documentation
              </NavLink>
              <NavLink to="/tour" className="hover:text-[#1E3A8A]">
                5-Min Tour
              </NavLink>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
