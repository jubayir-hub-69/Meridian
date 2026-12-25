/**
 * Meridian UI primitives.
 *
 * Every component styles itself with the semantic tokens from `index.css`
 * (surface, ink, line, accent, ...), so light and dark need no per-component work.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Eye,
  Info,
  Loader2,
  X,
} from "lucide-react";
import { txExplorerUrl } from "../lib/stellar";

// ============================================================================
// Utilities
// ============================================================================

export function truncateMiddle(
  value: string,
  prefixChars = 6,
  suffixChars = 5
): string {
  if (!value) return "";
  if (value.length <= prefixChars + suffixChars + 3) return value;
  return `${value.slice(0, prefixChars)}...${value.slice(-suffixChars)}`;
}

export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = useCallback(async (value: string, key: string = value) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      // Clipboard can be unavailable in restricted contexts
    }
  }, []);
  return { copied, copy };
}

// ============================================================================
// Page header
// ============================================================================

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, subtitle, badge, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink sm:text-[28px]">
            {title}
          </h1>
          {badge}
        </div>
        {subtitle ? (
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-subtle">
            {subtitle}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{actions}</div>
      ) : null}
    </header>
  );
}

// ============================================================================
// Card
// ============================================================================

export interface CardProps {
  children: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  headerAction?: ReactNode;
  padding?: "none" | "sm" | "md" | "lg";
  className?: string;
}

const CARD_PADDING = {
  none: "",
  sm: "p-4",
  md: "p-5",
  lg: "p-5 sm:p-7",
} as const;

export function Card({
  children,
  title,
  subtitle,
  headerAction,
  padding = "md",
  className = "",
}: CardProps) {
  const hasHeader = Boolean(title || headerAction);
  return (
    <section
      className={cx(
        "min-w-0 overflow-hidden rounded-2xl border border-line bg-surface shadow-card",
        className
      )}
    >
      {hasHeader ? (
        <div
          className={cx(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pt-4",
            padding === "none" && "border-b border-line pb-4"
          )}
        >
          <div className="min-w-0">
            {title ? (
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">
                {title}
              </h2>
            ) : null}
            {subtitle ? (
              <p className="mt-0.5 text-[13px] leading-relaxed text-subtle">{subtitle}</p>
            ) : null}
          </div>
          {headerAction ? (
            <div className="flex max-w-full flex-wrap items-center gap-2">{headerAction}</div>
          ) : null}
        </div>
      ) : null}
      <div className={cx("min-w-0", CARD_PADDING[padding], hasHeader && padding !== "none" && "pt-4")}>
        {children}
      </div>
    </section>
  );
}

// ============================================================================
// Status badge
// ============================================================================

export type StatusBadgeVariant = "neutral" | "indigo" | "emerald" | "amber" | "rose";

export interface StatusBadgeProps {
  variant?: StatusBadgeVariant;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

const BADGE_STYLES: Record<StatusBadgeVariant, string> = {
  neutral: "bg-sunken text-muted",
  indigo: "bg-accent-soft text-accent",
  emerald: "bg-ok-soft text-ok",
  amber: "bg-warn-soft text-warn",
  rose: "bg-bad-soft text-bad",
};

export function StatusBadge({
  variant = "neutral",
  dot = false,
  children,
  className = "",
}: StatusBadgeProps) {
  return (
    <span
      className={cx(
        "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
        BADGE_STYLES[variant],
        className
      )}
    >
      {dot ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

// ============================================================================
// Address + transaction references
// ============================================================================

const ICON_ACTION =
  "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-subtle transition-colors hover:bg-line hover:text-ink";

export interface AddressPillProps {
  address: string;
  label?: string;
  explorerUrl?: string;
  prefixChars?: number;
  suffixChars?: number;
  className?: string;
}

export function AddressPill({
  address,
  label,
  explorerUrl,
  prefixChars = 6,
  suffixChars = 5,
  className = "",
}: AddressPillProps) {
  const { copied, copy } = useCopy();

  return (
    <span
      className={cx(
        "inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-lg bg-sunken py-1 pr-1.5 pl-2.5 text-xs",
        className
      )}
      title={address}
    >
      {label ? <span className="shrink-0 text-subtle">{label}</span> : null}
      <span className="mono-num shrink-0 whitespace-nowrap text-ink">
        {truncateMiddle(address, prefixChars, suffixChars)}
      </span>
      <span className="inline-flex shrink-0 items-center">
        <button
          type="button"
          onClick={() => void copy(address)}
          className={ICON_ACTION}
          aria-label={`Copy ${label || "address"}`}
          title="Copy full address"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 animate-pop text-ok" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
        {explorerUrl ? (
          <a
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={ICON_ACTION}
            aria-label={`Inspect ${label || "address"} on Stellar Expert`}
            title="View on Stellar Expert (Testnet)"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        ) : null}
      </span>
    </span>
  );
}

export interface TxHashLinkProps {
  hash: string;
  explorerUrl?: string;
  label?: string;
  compact?: boolean;
  className?: string;
}

export function TxHashLink({
  hash,
  explorerUrl,
  label,
  compact = false,
  className = "",
}: TxHashLinkProps) {
  const { copied, copy } = useCopy();
  const href = explorerUrl || txExplorerUrl(hash);

  return (
    <span
      className={cx("inline-flex max-w-full min-w-0 items-center gap-1 text-xs", className)}
      title={hash}
    >
      {label ? <span className="shrink-0 text-subtle">{label}</span> : null}
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="link mono-num inline-flex min-w-0 items-center gap-1"
      >
        <span className="truncate">
          {truncateMiddle(hash, compact ? 4 : 6, 4)}
        </span>
        <ExternalLink className="h-3 w-3 shrink-0" />
      </a>
      <button
        type="button"
        onClick={() => void copy(hash)}
        className={ICON_ACTION}
        aria-label="Copy transaction hash"
        title="Copy transaction hash"
      >
        {copied ? <Check className="h-3 w-3 animate-pop text-ok" /> : <Copy className="h-3 w-3" />}
      </button>
    </span>
  );
}

// ============================================================================
// Spinner + buttons
// ============================================================================

export interface SpinnerProps {
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}

const SPINNER_SIZES = {
  xs: "h-3.5 w-3.5",
  sm: "h-4 w-4",
  md: "h-5 w-5",
  lg: "h-7 w-7",
} as const;

export function Spinner({ size = "sm", className = "" }: SpinnerProps) {
  return (
    <Loader2
      className={cx("animate-spin", SPINNER_SIZES[size], className)}
      aria-hidden="true"
    />
  );
}

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger"
  | "emerald";

export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  fullWidth?: boolean;
}

const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center font-medium select-none transition-[background-color,border-color,color,transform,opacity] duration-150 active:scale-[0.975] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-primary text-white enabled:hover:bg-primary-hover [a&]:hover:bg-primary-hover",
  secondary: "bg-ink text-canvas enabled:hover:opacity-90",
  outline:
    "border border-line-strong bg-surface text-ink enabled:hover:bg-sunken [a&]:hover:bg-sunken",
  ghost: "text-muted enabled:hover:bg-sunken enabled:hover:text-ink [a&]:hover:bg-sunken",
  danger: "bg-bad-soft text-bad enabled:hover:brightness-95",
  emerald: "bg-[#0C7350] text-white enabled:hover:bg-[#0A6344]",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 rounded-lg px-3 text-[13px]",
  md: "h-10 gap-2 rounded-[10px] px-4 text-sm",
  lg: "h-12 gap-2 rounded-xl px-5 text-[15px]",
};

export function buttonClass(
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
  extra = ""
): string {
  return cx(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], extra);
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  icon,
  fullWidth = false,
  disabled,
  children,
  className = "",
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClass(variant, size, cx(fullWidth && "w-full", className))}
      {...rest}
    >
      {loading ? (
        <Spinner size="xs" />
      ) : icon ? (
        <span className="shrink-0">{icon}</span>
      ) : null}
      {children ? <span className="truncate">{children}</span> : null}
    </button>
  );
}

export interface LinkButtonProps {
  to: string;
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  className?: string;
}

export function LinkButton({
  to,
  children,
  variant = "outline",
  size = "md",
  icon,
  className = "",
}: LinkButtonProps) {
  return (
    <Link to={to} className={buttonClass(variant, size, className)}>
      {icon ? <span className="shrink-0">{icon}</span> : null}
      <span className="truncate">{children}</span>
    </Link>
  );
}

// ============================================================================
// Alerts + toasts
// ============================================================================

export type AlertTone = "info" | "success" | "warning" | "error";

export interface AlertBannerProps {
  tone?: AlertTone;
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}

const ALERT_STYLES: Record<AlertTone, string> = {
  info: "bg-accent-soft",
  success: "bg-ok-soft",
  warning: "bg-warn-soft",
  error: "bg-bad-soft",
};

const ALERT_ICONS = {
  info: { Icon: Info, color: "text-accent" },
  success: { Icon: CheckCircle2, color: "text-ok" },
  warning: { Icon: AlertTriangle, color: "text-warn" },
  error: { Icon: AlertCircle, color: "text-bad" },
} as const;

/** Inline message for conditions that stay true until fixed. */
export function AlertBanner({
  tone = "info",
  title,
  children,
  action,
  onDismiss,
  className = "",
}: AlertBannerProps) {
  const { Icon, color } = ALERT_ICONS[tone];

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cx("min-w-0 animate-rise rounded-xl p-4 text-sm", ALERT_STYLES[tone], className)}
    >
      <div className="flex items-start gap-3">
        <Icon className={cx("mt-0.5 h-4 w-4 shrink-0", color)} />
        <div className="min-w-0 flex-1 space-y-1 break-words">
          {title ? <p className="font-semibold leading-snug text-ink">{title}</p> : null}
          <div className="text-[13px] leading-relaxed text-muted">{children}</div>
          {action ? <div className="pt-1.5">{action}</div> : null}
        </div>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className={ICON_ACTION}
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function toastRoot(): HTMLElement {
  let root = document.getElementById("toast-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "toast-root";
    root.className =
      "pointer-events-none fixed inset-x-3 bottom-20 z-[60] flex flex-col items-end gap-2 lg:inset-x-auto lg:right-5 lg:bottom-5";
    document.body.appendChild(root);
  }
  return root;
}

const TOAST_LIFETIME_MS = 10_000;

/**
 * Result of an action the user just took. Floats above the page so nothing shifts.
 * Successes and notes close themselves (paused while hovered or focused);
 * warnings and errors stay until dismissed.
 */
export function Toast({ tone = "info", title, children, action, onDismiss }: AlertBannerProps) {
  const { Icon, color } = ALERT_ICONS[tone];
  const [paused, setPaused] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const autoCloses = tone === "success" || tone === "info";

  useEffect(() => {
    if (!autoCloses || paused) return;
    const timer = window.setTimeout(() => dismissRef.current?.(), TOAST_LIFETIME_MS);
    return () => window.clearTimeout(timer);
  }, [autoCloses, paused, title]);

  return createPortal(
    <div
      role={tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="pointer-events-auto w-full max-w-sm animate-toast rounded-2xl border border-line bg-raised p-4 shadow-pop"
    >
      <div className="flex items-start gap-3">
        <Icon className={cx("mt-0.5 h-[18px] w-[18px] shrink-0", color)} />
        <div className="min-w-0 flex-1 break-words">
          {title ? <p className="text-sm font-semibold leading-snug text-ink">{title}</p> : null}
          <div className="meridian-scroll mt-1 max-h-48 overflow-y-auto text-[13px] leading-relaxed text-muted">
            {children}
          </div>
          {action ? <div className="pt-2">{action}</div> : null}
        </div>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className={ICON_ACTION}
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>,
    toastRoot()
  );
}

// ============================================================================
// Empty state + account prompt
// ============================================================================

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  secondaryAction?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  secondaryAction,
  className = "",
}: EmptyStateProps) {
  return (
    <div
      className={cx(
        "flex animate-fade flex-col items-center justify-center px-6 py-10 text-center",
        className
      )}
    >
      {icon ? (
        <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-full bg-sunken text-subtle">
          {icon}
        </div>
      ) : null}
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-subtle">{description}</p>
      {action || secondaryAction ? (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}

export interface SmartAccountRequiredBannerProps {
  featureName: string;
  onCreateAndFund: () => void;
  busy?: boolean;
  readOnlyMode?: boolean;
}

export function SmartAccountRequiredBanner({
  featureName,
  onCreateAndFund,
  busy = false,
  readOnlyMode = false,
}: SmartAccountRequiredBannerProps) {
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-accent-soft py-2.5 pr-2.5 pl-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="flex min-w-0 items-center gap-2.5 text-[13px] text-ink">
        <Eye className="h-4 w-4 shrink-0 text-accent" />
        <span>
          {readOnlyMode
            ? "You're viewing a demo account. Create your own to make changes."
            : `Create a free test account to use ${featureName}.`}
        </span>
      </p>
      <Button size="sm" loading={busy} onClick={onCreateAndFund}>
        Create & Fund 15 USDC
      </Button>
    </div>
  );
}

// ============================================================================
// Loading placeholders
// ============================================================================

export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={cx("skeleton block", className)} />;
}

/** Placeholder for a list of two-line rows with a trailing value. */
export function SkeletonRows({
  rows = 3,
  label = "Loading",
  className = "",
}: {
  rows?: number;
  label?: string;
  className?: string;
}) {
  return (
    <div role="status" className={cx("divide-y divide-line", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 py-3.5">
          <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={cx("h-3.5", i % 2 ? "w-2/5" : "w-3/5")} />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

// ============================================================================
// Segmented control with a sliding indicator
// ============================================================================

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: ReactNode;
  count?: number | null;
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  full = false,
  className = "",
}: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  full?: boolean;
  className?: string;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const measure = () => {
      const active = track.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!active) {
        setIndicator(null);
        return;
      }
      setIndicator((prev) =>
        prev && prev.left === active.offsetLeft && prev.width === active.offsetWidth
          ? prev
          : { left: active.offsetLeft, width: active.offsetWidth }
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    track.querySelectorAll("button").forEach((b) => observer.observe(b));
    return () => observer.disconnect();
  }, [value, options]);

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={ariaLabel}
      className={cx(
        "meridian-scroll relative max-w-full overflow-x-auto rounded-[10px] bg-sunken p-1",
        full ? "flex" : "inline-flex",
        className
      )}
    >
      {indicator ? (
        <span
          aria-hidden="true"
          className="absolute top-1 bottom-1 rounded-[7px] bg-raised shadow-[0_1px_3px_rgba(16,18,27,0.12)] transition-[left,width] duration-300 ease-out-soft dark:bg-line-strong"
          style={{ left: indicator.left, width: indicator.width }}
        />
      ) : null}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={cx(
              "relative z-10 inline-flex h-8 items-center justify-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors",
              full && "flex-1",
              active ? "text-ink" : "text-subtle hover:text-ink"
            )}
          >
            {opt.label}
            {opt.count !== undefined && opt.count !== null ? (
              <span className="text-xs tabular-nums text-subtle">{opt.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

// ============================================================================
// Expanding sections
// ============================================================================

export function Expander({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="expander" data-open={open}>
      <div>{children}</div>
    </div>
  );
}

export function Disclosure({
  title,
  meta,
  children,
  defaultOpen = false,
  className = "",
}: {
  title: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section
      className={cx("min-w-0 rounded-2xl border border-line bg-surface shadow-card", className)}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 rounded-2xl px-5 py-4 text-left"
      >
        <span className="min-w-0 text-[15px] font-semibold text-ink">{title}</span>
        <span className="flex shrink-0 items-center gap-2.5 text-xs text-subtle">
          {meta}
          <ChevronDown
            className={cx("h-4 w-4 transition-transform duration-300", open && "rotate-180")}
          />
        </span>
      </button>
      <Expander open={open}>
        <div className="border-t border-line px-5 py-4">{children}</div>
      </Expander>
    </section>
  );
}

/** Label / value line for technical details. */
export function DetailRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-[13px]">
      <span className="text-subtle">{label}</span>
      <span className="min-w-0 text-right font-medium text-ink">{children}</span>
    </div>
  );
}

// ============================================================================
// Numbers that move when they change
// ============================================================================

/** Tweens between the old and new value so a balance change is visible. */
export function AnimatedNumber({ value, decimals = 2 }: { value: number; decimals?: number }) {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);

  useEffect(() => {
    const from = shownRef.current;
    if (from === value) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduced ? 0 : 700;
    const startedAt = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = duration === 0 ? 1 : Math.min(1, (now - startedAt) / duration);
      const next = t === 1 ? value : from + (value - from) * (1 - Math.pow(1 - t, 3));
      shownRef.current = next;
      setShown(next);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return (
    <span className="tabular-nums">
      {shown.toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })}
    </span>
  );
}

// ============================================================================
// Activity row (transactions, receipts, proofs)
// ============================================================================

export function ActivityRow({
  icon,
  title,
  meta,
  trailing,
}: {
  icon: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3 px-5 py-3.5 transition-colors hover:bg-sunken/60">
      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sunken text-muted">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium break-words text-ink">{title}</p>
          {meta ? <p className="mt-0.5 text-xs text-subtle">{meta}</p> : null}
        </div>
        {trailing ? <div className="min-w-0 sm:shrink-0">{trailing}</div> : null}
      </div>
    </li>
  );
}

// ============================================================================
// Result of a page action
// ============================================================================

export interface ActionNotice {
  tone: AlertTone;
  title: string;
  message: string;
  txHash?: string;
  explorerUrl?: string;
}

export function ActionToast({
  notice,
  onDismiss,
}: {
  notice: ActionNotice | null;
  onDismiss: () => void;
}) {
  if (!notice) return null;
  return (
    <Toast
      tone={notice.tone}
      title={notice.title}
      onDismiss={onDismiss}
      action={
        notice.txHash ? (
          <TxHashLink hash={notice.txHash} explorerUrl={notice.explorerUrl} label="Transaction" />
        ) : undefined
      }
    >
      {notice.message}
    </Toast>
  );
}
