import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { StrKey } from "@stellar/stellar-sdk";
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  Download,
  Eye,
  FileCheck2,
  Fingerprint,
  Home,
  LogOut,
  MoreHorizontal,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from "lucide-react";
import {
  VERIFIED_BASELINE_ACCOUNTS,
  useMeridian,
} from "../context/MeridianContext";
import {
  ActionToast,
  AddressPill,
  Button,
  Disclosure,
  Skeleton,
  buttonClass,
  cx,
  truncateMiddle,
} from "./UiPrimitives";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { accountExplorerUrl } from "../lib/stellar";

interface NavItem {
  to: string;
  label: string;
  icon: typeof Home;
}

const MONEY_NAV: NavItem[] = [
  { to: "/", label: "Home", icon: Home },
  { to: "/invoices", label: "Receive", icon: ArrowDownLeft },
  { to: "/pay", label: "Pay", icon: ArrowUpRight },
  { to: "/grow", label: "Grow", icon: TrendingUp },
  { to: "/agents", label: "Agents", icon: Bot },
  { to: "/recovery", label: "Security", icon: ShieldCheck },
];

const VERIFY_NAV: NavItem[] = [
  { to: "/tour", label: "Live tour", icon: PlayCircle },
  { to: "/proof", label: "Proof", icon: FileCheck2 },
  { to: "/docs", label: "Docs", icon: BookOpen },
];

const TAB_NAV = MONEY_NAV.slice(0, 4);
const MORE_NAV = [...MONEY_NAV.slice(4), ...VERIFY_NAV];

const REPO_URL = "https://github.com/jubayir-hub-69/Meridian/blob/main";

function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <img
        src="/meridian-logo-mark.png"
        alt=""
        width={32}
        height={32}
        decoding="async"
        className="h-8 w-8 shrink-0 rounded-[9px] shadow-xs"
      />
      <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Meridian</span>
    </span>
  );
}

function NetworkStatus() {
  const { health, healthLedger, healthLoading } = useMeridian();
  const ok = health?.rpcStatus === "healthy";
  return (
    <div
      className="flex items-center gap-2 text-xs text-subtle"
      title={health?.protocolVersion ? `Protocol ${health.protocolVersion}` : undefined}
    >
      <span className="relative flex h-2 w-2 shrink-0">
        {ok ? (
          <span className="absolute inset-0 animate-ping rounded-full bg-ok opacity-40 [animation-duration:2.5s]" />
        ) : null}
        <span
          className={cx(
            "relative h-2 w-2 rounded-full",
            ok ? "bg-ok" : healthLoading ? "bg-warn" : "bg-bad"
          )}
        />
      </span>
      <span>{ok || healthLoading ? "Testnet" : "Testnet offline"}</span>
      <span className="ml-auto">
        {healthLedger ? (
          <span className="mono-num">#{healthLedger.toLocaleString()}</span>
        ) : healthLoading ? (
          <Skeleton className="h-3 w-16" />
        ) : null}
      </span>
    </div>
  );
}

function LegalLinks() {
  return (
    <div className="flex gap-3 text-xs text-subtle">
      <a href={`${REPO_URL}/SECURITY.md`} target="_blank" rel="noreferrer" className="hover:text-ink">
        Security policy
      </a>
      <a href={`${REPO_URL}/LICENSE`} target="_blank" rel="noreferrer" className="hover:text-ink">
        MIT license
      </a>
    </div>
  );
}

function SideNav() {
  const { pathname } = useLocation();
  const ref = useRef<HTMLElement | null>(null);
  const [marker, setMarker] = useState<{ top: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const active = ref.current?.querySelector<HTMLElement>('a[aria-current="page"]');
    setMarker(active ? { top: active.offsetTop, height: active.offsetHeight } : null);
  }, [pathname]);

  const renderItem = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={item.to}
      end={item.to === "/"}
      className={({ isActive }) =>
        cx(
          "relative z-10 flex h-9 items-center gap-3 rounded-[10px] px-3 text-sm font-medium transition-colors",
          isActive ? "text-accent" : "text-muted hover:bg-sunken hover:text-ink"
        )
      }
    >
      <item.icon className="h-[17px] w-[17px] shrink-0" />
      {item.label}
    </NavLink>
  );

  return (
    <nav
      ref={ref}
      aria-label="Primary navigation"
      className="meridian-scroll relative flex-1 overflow-y-auto px-3 py-2"
    >
      {marker ? (
        <span
          aria-hidden="true"
          className="absolute right-3 left-3 rounded-[10px] bg-accent-soft transition-[top] duration-300 ease-out-soft"
          style={{ top: marker.top, height: marker.height }}
        />
      ) : null}
      <div className="space-y-0.5">{MONEY_NAV.map(renderItem)}</div>
      <p className="mt-6 mb-1.5 px-3 text-xs font-medium text-subtle">Verify</p>
      <div className="space-y-0.5">{VERIFY_NAV.map(renderItem)}</div>
    </nav>
  );
}

const MODE_LABEL = { passkey: "Passkey", inspect: "View only", ed25519: "Test account" } as const;

function AccountPanel({ onClose }: { onClose: () => void }) {
  const {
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
    exportAccountBackupJson,
    importAccountBackupJson,
  } = useMeridian();

  const [menuError, setMenuError] = useState<string | null>(null);
  const [menuNotice, setMenuNotice] = useState<string | null>(null);
  const [inspectInput, setInspectInput] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportBackup = () => {
    setMenuError(null);
    setMenuNotice(null);
    try {
      const json = exportAccountBackupJson();
      const shortId = activeAccount
        ? activeAccount.contractId.slice(0, 8).toLowerCase()
        : "account";
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `meridian-testnet-backup-${shortId}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMenuNotice("Downloaded Testnet account backup JSON.");
    } catch (err) {
      setMenuError(
        err instanceof Error ? err.message : "Failed to export account backup."
      );
    }
  };

  const handleRestoreBackupFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setMenuError(null);
    setMenuNotice(null);
    try {
      const raw = await file.text();
      const restored = importAccountBackupJson(raw);
      setMenuNotice(
        `Restored "${restored.label}" (${truncateMiddle(restored.contractId, 4, 4)}).`
      );
    } catch (err) {
      setMenuError(
        err instanceof Error ? err.message : "Invalid account backup file."
      );
    }
  };

  const handleCreateAndFund = async () => {
    setMenuError(null);
    setMenuNotice(null);
    try {
      await createFreshAccount({ fundUsdc: "15" });
      onClose();
    } catch (err) {
      setMenuError(err instanceof Error ? err.message : "Failed to deploy Smart Account");
    }
  };

  const handleFund = async () => {
    setMenuError(null);
    setMenuNotice(null);
    try {
      await fundActiveAccount("15");
    } catch (err) {
      setMenuError(err instanceof Error ? err.message : "Failed to fund Circle USDC");
    }
  };

  const handleInspect = (e: React.FormEvent) => {
    e.preventDefault();
    setMenuError(null);
    setMenuNotice(null);
    const clean = inspectInput.trim().toUpperCase();
    if (!StrKey.isValidContract(clean)) {
      setMenuError("Enter a valid Testnet Smart Account address (56 characters, starts with C).");
      return;
    }
    inspectAccount(clean, `Inspected Account (${truncateMiddle(clean, 4, 4)})`);
    onClose();
  };

  return (
    <div className="space-y-4">
      {activeAccount ? (
        <div className="space-y-3">
          <div>
            <p className="truncate text-sm font-semibold text-ink">{activeAccount.label}</p>
            <p className="text-xs text-subtle">{MODE_LABEL[activeAccount.mode]}</p>
          </div>
          <AddressPill
            address={activeAccount.contractId}
            explorerUrl={accountExplorerUrl(activeAccount.contractId)}
            prefixChars={10}
            suffixChars={8}
          />
          <div className="flex flex-wrap gap-2">
            {canSign ? (
              <Button size="sm" loading={accountActionBusy} icon={<Plus className="h-3.5 w-3.5" />} onClick={handleFund}>
                Add 15 USDC
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              loading={summaryLoading}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => void refreshSummary()}
            >
              Refresh
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<LogOut className="h-3.5 w-3.5" />}
              onClick={() => {
                resetAccount(false);
                onClose();
              }}
            >
              Disconnect
            </Button>
          </div>
          {summary && summary.balances.XLM.amount > 0 ? (
            <p className="text-xs text-subtle">
              Also holds {summary.balances.XLM.amount.toFixed(2)} XLM
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-[13px] text-subtle">No account connected.</p>
      )}

      {savedAccounts.length > 0 ? (
        <div className="border-t border-line pt-3">
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-xs font-medium text-subtle">Your saved accounts</p>
            {savedAccounts.some((a) => a.mode === "inspect") ? (
              <button
                type="button"
                onClick={() => {
                  clearReadOnlyAccounts();
                  setConfirmRemoveId(null);
                }}
                className="text-xs text-subtle hover:text-bad"
              >
                Clear view-only
              </button>
            ) : null}
          </div>
          <ul className="-mx-2">
            {savedAccounts.map((acct) => {
              const isActive = activeAccount?.contractId === acct.contractId;
              return (
                <li key={acct.contractId} className="group flex items-center gap-1 rounded-lg px-2 hover:bg-sunken">
                  <button
                    type="button"
                    onClick={() => {
                      switchAccount(acct.contractId);
                      onClose();
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left"
                    aria-label={`Switch to ${acct.label} (${acct.contractId})`}
                  >
                    <span className="flex w-4 shrink-0 justify-center">
                      {isActive ? <Check className="h-4 w-4 text-accent" /> : null}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium text-ink">{acct.label}</span>
                      <span className="block text-xs text-subtle">
                        {MODE_LABEL[acct.mode]} · <span className="mono-num">{truncateMiddle(acct.contractId, 4, 4)}</span>
                      </span>
                    </span>
                  </button>
                  {confirmRemoveId === acct.contractId ? (
                    <span className="flex shrink-0 gap-1">
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          removeAccount(acct.contractId);
                          setConfirmRemoveId(null);
                        }}
                      >
                        Remove
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConfirmRemoveId(null)}>
                        Keep
                      </Button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        acct.mode === "inspect"
                          ? removeAccount(acct.contractId)
                          : setConfirmRemoveId(acct.contractId)
                      }
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-subtle hover:bg-bad-soft hover:text-bad"
                      aria-label={`Remove ${acct.label}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="space-y-2 border-t border-line pt-3">
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant={activeAccount && canSign ? "outline" : "primary"}
            size="sm"
            loading={accountActionBusy}
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={handleCreateAndFund}
          >
            New account
          </Button>
          <NavLink to="/recovery" onClick={onClose} className={buttonClass("outline", "sm")}>
            <Fingerprint className="h-3.5 w-3.5 shrink-0" />
            <span>Use a passkey</span>
          </NavLink>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!activeAccount}
            icon={<Download className="h-3.5 w-3.5" />}
            onClick={handleExportBackup}
          >
            Export backup
          </Button>
          <Button
            variant="outline"
            size="sm"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => restoreInputRef.current?.click()}
          >
            Restore backup
          </Button>
          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            aria-label="Restore Testnet account backup JSON"
            onChange={(e) => void handleRestoreBackupFile(e)}
          />
        </div>
      </div>

      <Disclosure title={<span className="text-[13px] font-medium">View another account</span>}>
        <div className="space-y-2">
          {VERIFIED_BASELINE_ACCOUNTS.map((acct) => (
            <button
              key={acct.id}
              type="button"
              onClick={() => {
                inspectAccount(acct.id, acct.label);
                onClose();
              }}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-sunken"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Eye className="h-3.5 w-3.5 shrink-0 text-subtle" />
                <span className="truncate text-ink">{acct.label}</span>
              </span>
              <span className="mono-num shrink-0 text-xs text-subtle">{truncateMiddle(acct.id, 4, 4)}</span>
            </button>
          ))}
          <form onSubmit={handleInspect} className="flex gap-2 pt-1">
            <input
              type="text"
              value={inspectInput}
              onChange={(e) => setInspectInput(e.target.value)}
              placeholder="Paste a C… address"
              aria-label="Paste any Stellar Testnet C... Smart Account address to inspect"
              className="field mono-num !h-8 flex-1 !text-xs"
            />
            <Button type="submit" variant="outline" size="sm">
              View
            </Button>
          </form>
        </div>
      </Disclosure>

      {menuNotice ? (
        <p role="status" className="animate-rise rounded-lg bg-ok-soft px-3 py-2 text-xs text-ok">
          {menuNotice}
        </p>
      ) : null}

      {menuError ? (
        <p role="alert" className="animate-rise rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad">
          {menuError}
        </p>
      ) : null}

      <p className="rounded-lg bg-warn-soft px-3 py-2 text-xs leading-relaxed text-muted">
        <strong className="font-semibold text-ink">Testnet prototype:</strong> demo keys and JSON
        backups are stored in plaintext in browser <code className="mono-num">localStorage</code>.
        Never use real Mainnet funds.
      </p>
    </div>
  );
}

/** Bottom sheet on phones, anchored panel from `sm` up. */
function Sheet({
  title,
  onClose,
  children,
  anchored = false,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  anchored?: boolean;
}) {
  return (
    <>
      <div
        className={cx("fixed inset-0 z-40 animate-fade bg-black/40", anchored && "sm:bg-transparent")}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-label={title}
        className={cx(
          "meridian-scroll fixed inset-x-0 bottom-0 z-50 max-h-[86vh] animate-sheet overflow-y-auto rounded-t-3xl border border-line bg-raised p-5 text-left shadow-pop",
          anchored &&
            "sm:absolute sm:inset-x-auto sm:top-11 sm:right-0 sm:bottom-auto sm:w-[360px] sm:max-h-[80vh] sm:animate-pop sm:rounded-2xl"
        )}
      >
        <div className={cx("mb-3 flex items-center justify-between", anchored && "sm:hidden")}>
          <p className="text-sm font-semibold text-ink">{title}</p>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-sunken text-muted"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </>
  );
}

function AccountButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { activeAccount, summary, summaryLoading } = useMeridian();

  if (!activeAccount) {
    return (
      <Button size="sm" onClick={onToggle} aria-expanded={open} aria-haspopup="dialog">
        Connect account
      </Button>
    );
  }

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-haspopup="dialog"
      className="inline-flex h-9 items-center gap-2 rounded-full border border-line bg-surface pr-2.5 pl-3 text-[13px] font-medium text-ink transition-colors hover:border-line-strong"
    >
      <span
        className={cx(
          "h-2 w-2 shrink-0 rounded-full",
          activeAccount.mode === "inspect" ? "bg-warn" : "bg-ok"
        )}
      />
      <span className="mono-num">{truncateMiddle(activeAccount.contractId, 4, 4)}</span>
      {summary ? (
        <span className="hidden border-l border-line pl-2 tabular-nums text-muted sm:inline">
          {summary.balances.USDC.amount.toFixed(2)} USDC
        </span>
      ) : summaryLoading ? (
        <Skeleton className="hidden h-3 w-16 sm:block" />
      ) : null}
      <ChevronDown
        className={cx("h-3.5 w-3.5 shrink-0 text-subtle transition-transform duration-200", open && "rotate-180")}
      />
    </button>
  );
}

export function Layout() {
  const { pathname } = useLocation();
  const { globalNotice, dismissGlobalNotice } = useMeridian();
  const [accountOpen, setAccountOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  // Close overlays and start each page from the top
  useEffect(() => {
    setAccountOpen(false);
    setMoreOpen(false);
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [pathname]);

  useEffect(() => {
    if (!accountOpen && !moreOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setAccountOpen(false);
        setMoreOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [accountOpen, moreOpen]);

  const moreActive = MORE_NAV.some((i) => i.to === pathname);

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <ActionToast notice={globalNotice} onDismiss={dismissGlobalNotice} />
      <aside className="hidden border-r border-line bg-surface lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-[232px] lg:flex-col">
        <NavLink to="/" className="flex h-16 shrink-0 items-center px-5">
          <Logo />
        </NavLink>
        <SideNav />
        <div className="space-y-3 border-t border-line px-5 py-4">
          <NetworkStatus />
          <LegalLinks />
        </div>
      </aside>

      <div className="flex min-h-screen flex-col lg:pl-[232px]">
        <header className="sticky top-0 z-40 flex h-16 shrink-0 items-center justify-between gap-3 bg-canvas px-4 sm:px-6 lg:px-8">
          <NavLink to="/" className="lg:hidden">
            <Logo />
          </NavLink>
          <div className="relative ml-auto flex items-center gap-3">
            <div className="hidden sm:block">
              <ThemeSwitcher />
            </div>
            <AccountButton open={accountOpen} onToggle={() => setAccountOpen((v) => !v)} />
            {accountOpen ? (
              <Sheet title="Account" anchored onClose={() => setAccountOpen(false)}>
                <AccountPanel onClose={() => setAccountOpen(false)} />
              </Sheet>
            ) : null}
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-2 pb-28 sm:px-6 lg:px-8 lg:pb-16">
          <div key={pathname} className="animate-rise">
            <Outlet />
          </div>
        </main>
      </div>

      {/* Phone / tablet tab bar */}
      <nav
        aria-label="Primary navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        {TAB_NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === "/"}
            className={({ isActive }) =>
              cx(
                "flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors",
                isActive ? "text-accent" : "text-subtle"
              )
            }
          >
            {({ isActive }) => (
              <>
                <span
                  className={cx(
                    "flex h-7 w-12 items-center justify-center rounded-full transition-colors duration-200",
                    isActive && "bg-accent-soft"
                  )}
                >
                  <item.icon className="h-[18px] w-[18px]" />
                </span>
                {item.label}
              </>
            )}
          </NavLink>
        ))}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-haspopup="dialog"
          className={cx(
            "flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium",
            moreActive ? "text-accent" : "text-subtle"
          )}
        >
          <span className={cx("flex h-7 w-12 items-center justify-center rounded-full", moreActive && "bg-accent-soft")}>
            <MoreHorizontal className="h-[18px] w-[18px]" />
          </span>
          More
        </button>
      </nav>

      {moreOpen ? (
        <div className="lg:hidden">
          <Sheet title="More" onClose={() => setMoreOpen(false)}>
            <div className="grid grid-cols-3 gap-2">
              {MORE_NAV.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    cx(
                      "flex flex-col items-center gap-2 rounded-2xl px-2 py-4 text-xs font-medium",
                      isActive ? "bg-accent-soft text-accent" : "bg-sunken text-ink"
                    )
                  }
                >
                  <item.icon className="h-5 w-5" />
                  {item.label}
                </NavLink>
              ))}
            </div>
            <div className="mt-5 flex items-center justify-between gap-3 sm:hidden">
              <span className="text-[13px] text-muted">Theme</span>
              <ThemeSwitcher />
            </div>
            <div className="mt-4 space-y-3 border-t border-line pt-4">
              <NetworkStatus />
              <LegalLinks />
            </div>
          </Sheet>
        </div>
      ) : null}
    </div>
  );
}

export default Layout;
