/**
 * Meridian Phase 4 — Editorial Fintech UI Primitives
 *
 * Clean, calm, institutional-grade components designed for responsive layouts across
 * Mobile (390px), Tablet (768px), and Desktop (1440px) with zero text overlap or overflow.
 */

import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Info,
  Loader2,
  ShieldCheck,
  Sparkles,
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

// ============================================================================
// 1. PageHeader
// ============================================================================

export interface PageHeaderProps {
  title: string;
  subtitle: string;
  eyebrow?: string;
  badge?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({
  title,
  subtitle,
  eyebrow,
  badge,
  actions,
}: PageHeaderProps) {
  return (
    <header className="mb-6 flex flex-col gap-4 rounded-2xl border border-slate-200/90 bg-white px-5 py-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:flex-row sm:items-end sm:justify-between sm:px-6">
      <div className="min-w-0 flex-1 space-y-2">
        {eyebrow ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/80 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#1E3A8A]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#1E3A8A]" />
              {eyebrow}
            </span>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] sm:leading-tight">
            {title}
          </h1>
          {badge}
        </div>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600">
          {subtitle}
        </p>
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0">
          {actions}
        </div>
      ) : null}
    </header>
  );
}

// ============================================================================
// 2. Card
// ============================================================================

export interface CardProps {
  children: ReactNode;
  title?: string;
  subtitle?: string;
  headerAction?: ReactNode;
  padding?: "none" | "sm" | "md" | "lg";
  className?: string;
}

const CARD_PADDING = {
  none: "",
  sm: "p-4",
  md: "p-5",
  lg: "p-6",
} as const;

export function Card({
  children,
  title,
  subtitle,
  headerAction,
  padding = "md",
  className = "",
}: CardProps) {
  return (
    <section
      className={`min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${className}`}
    >
      {title || headerAction ? (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2.5 border-b border-slate-200/80 bg-slate-50/60 px-5 py-3.5">
          <div className="min-w-[200px] flex-1 border-l-2 border-[#1E3A8A] pl-3">
            {title ? (
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
                {title}
              </h2>
            ) : null}
            {subtitle ? (
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                {subtitle}
              </p>
            ) : null}
          </div>
          {headerAction ? (
            <div className="flex max-w-full flex-wrap items-center gap-2 self-center">
              {headerAction}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className={`min-w-0 ${CARD_PADDING[padding]}`}>{children}</div>
    </section>
  );
}

// ============================================================================
// 3. StatCard
// ============================================================================

export interface StatCardProps {
  label: string;
  value: ReactNode;
  subvalue?: ReactNode;
  icon?: ReactNode;
  tone?: "default" | "indigo" | "emerald" | "amber" | "rose";
  loading?: boolean;
  className?: string;
}

const STAT_ICON_TONES = {
  default: "bg-slate-100 text-slate-600",
  indigo: "bg-indigo-50 text-[#1E3A8A]",
  emerald: "bg-emerald-50 text-emerald-700",
  amber: "bg-amber-50 text-amber-700",
  rose: "bg-rose-50 text-rose-700",
} as const;

export function StatCard({
  label,
  value,
  subvalue,
  icon,
  tone = "default",
  loading = false,
  className = "",
}: StatCardProps) {
  return (
    <div
      className={`min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        {icon ? (
          <span
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${STAT_ICON_TONES[tone]}`}
          >
            {icon}
          </span>
        ) : null}
      </div>
      <div className="mt-2.5 min-w-0">
        {loading ? (
          <div className="h-7 w-28 animate-pulse rounded bg-slate-100" />
        ) : (
          <div className="mono-num truncate text-2xl font-semibold tracking-tight text-slate-900">
            {value}
          </div>
        )}
        {subvalue ? (
          <div className="mt-1.5 text-xs text-slate-500">{subvalue}</div>
        ) : null}
      </div>
    </div>
  );
}

// ============================================================================
// 4. StatusBadge
// ============================================================================

export type StatusBadgeVariant =
  | "neutral"
  | "indigo"
  | "emerald"
  | "amber"
  | "rose";

export interface StatusBadgeProps {
  variant?: StatusBadgeVariant;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

const BADGE_STYLES: Record<StatusBadgeVariant, string> = {
  neutral: "bg-slate-100 text-slate-700 border-slate-200",
  indigo: "bg-indigo-50 text-[#1E3A8A] border-indigo-200/80",
  emerald: "bg-emerald-50 text-emerald-800 border-emerald-200/80",
  amber: "bg-amber-50 text-amber-800 border-amber-200/80",
  rose: "bg-rose-50 text-rose-800 border-rose-200/80",
};

const BADGE_DOT_STYLES: Record<StatusBadgeVariant, string> = {
  neutral: "bg-slate-500",
  indigo: "bg-[#1E3A8A]",
  emerald: "bg-emerald-600",
  amber: "bg-amber-600",
  rose: "bg-rose-600",
};

export function StatusBadge({
  variant = "neutral",
  dot = false,
  children,
  className = "",
}: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${BADGE_STYLES[variant]} ${className}`}
    >
      {dot ? (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${BADGE_DOT_STYLES[variant]}`}
        />
      ) : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

// ============================================================================
// 5. AddressPill (Copyable, Safely Truncated, Never Overflows)
// ============================================================================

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
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Fallback ignored in restricted clipboard contexts
    }
  };

  return (
    <span
      className={`inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 ${className}`}
      title={address}
    >
      {label ? (
        <span className="shrink-0 font-sans font-medium text-slate-500">
          {label}
        </span>
      ) : null}
      <span className="mono-num shrink-0 whitespace-nowrap font-medium text-slate-900">
        {truncateMiddle(address, prefixChars, suffixChars)}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900"
        aria-label={`Copy ${label || "address"}`}
        title="Copy full address"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-emerald-600" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
      </button>
      {explorerUrl ? (
        <a
          href={explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-[#1E3A8A]"
          aria-label={`Inspect ${label || "address"} on Stellar Expert`}
          title="View on Stellar Expert (Testnet)"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      ) : null}
    </span>
  );
}

// ============================================================================
// 6. TxHashLink (Opens Stellar Expert Testnet + Copy)
// ============================================================================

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
  const [copied, setCopied] = useState(false);
  const href = explorerUrl || txExplorerUrl(hash);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <span
      className={`inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-indigo-200/80 bg-indigo-50/60 px-2.5 py-1 text-xs text-[#1E3A8A] ${className}`}
      title={hash}
    >
      {label ? (
        <span className="shrink-0 font-sans font-medium text-slate-600">
          {label}:
        </span>
      ) : null}
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="mono-num inline-flex min-w-0 items-center gap-1 truncate font-medium text-[#1E3A8A] hover:underline"
      >
        <span className="truncate">
          {truncateMiddle(hash, compact ? 6 : 8, compact ? 4 : 6)}
        </span>
        <ExternalLink className="h-3 w-3 shrink-0" />
      </a>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-indigo-700/70 transition-colors hover:bg-indigo-100 hover:text-[#1E3A8A]"
        aria-label="Copy transaction hash"
        title="Copy transaction hash"
      >
        {copied ? (
          <Check className="h-3 w-3 text-emerald-600" />
        ) : (
          <Copy className="h-3 w-3" />
        )}
      </button>
    </span>
  );
}

// ============================================================================
// 7. Spinner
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
      className={`animate-spin ${SPINNER_SIZES[size]} ${className}`}
      aria-hidden="true"
    />
  );
}

// ============================================================================
// 8. Button
// ============================================================================

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger"
  | "emerald";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: ReactNode;
  fullWidth?: boolean;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-[#1E3A8A] text-white border border-transparent hover:bg-[#1E40AF] shadow-xs disabled:hover:bg-[#1E3A8A]",
  secondary:
    "bg-slate-900 text-white border border-transparent hover:bg-slate-800 shadow-xs disabled:hover:bg-slate-900",
  outline:
    "bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 hover:text-slate-900 disabled:hover:bg-white",
  ghost:
    "bg-transparent text-slate-600 border border-transparent hover:bg-slate-100 hover:text-slate-900 disabled:hover:bg-transparent",
  danger:
    "bg-[#DC2626] text-white border border-transparent hover:bg-red-700 shadow-xs disabled:hover:bg-[#DC2626]",
  emerald:
    "bg-[#059669] text-white border border-transparent hover:bg-emerald-700 shadow-xs disabled:hover:bg-[#059669]",
};

const BUTTON_SIZES = {
  sm: "h-8 px-3 text-xs gap-1.5 rounded-lg",
  md: "h-9.5 px-4 text-sm gap-2 rounded-lg",
  lg: "h-11 px-5 text-sm gap-2 rounded-xl",
} as const;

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
      className={`inline-flex shrink-0 items-center justify-center font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 disabled:saturate-50 disabled:shadow-none ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${fullWidth ? "w-full" : ""} ${className}`}
      {...rest}
    >
      {loading ? <Spinner size="xs" /> : icon ? <span className="shrink-0">{icon}</span> : null}
      <span className="truncate">{children}</span>
    </button>
  );
}

// ============================================================================
// 9. AlertBanner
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
  info: "border-indigo-200 bg-indigo-50/70 text-slate-800",
  success: "border-emerald-200 bg-emerald-50/80 text-emerald-950",
  warning: "border-amber-200 bg-amber-50/80 text-amber-950",
  error: "border-rose-200 bg-rose-50/80 text-rose-950",
};

const ALERT_ICON_COLOR: Record<AlertTone, string> = {
  info: "text-[#1E3A8A]",
  success: "text-emerald-600",
  warning: "text-amber-600",
  error: "text-rose-600",
};

export function AlertBanner({
  tone = "info",
  title,
  children,
  action,
  onDismiss,
  className = "",
}: AlertBannerProps) {
  const Icon =
    tone === "success"
      ? CheckCircle2
      : tone === "warning"
        ? AlertTriangle
        : tone === "error"
          ? AlertCircle
          : Info;

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`min-w-0 rounded-xl border p-4 text-sm ${ALERT_STYLES[tone]} ${className}`}
    >
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${ALERT_ICON_COLOR[tone]}`} />
        <div className="min-w-0 flex-1 space-y-1 break-words">
          {title ? <p className="font-semibold leading-snug">{title}</p> : null}
          <div className="text-xs leading-relaxed opacity-90 sm:text-sm">
            {children}
          </div>
          {action ? <div className="pt-2">{action}</div> : null}
        </div>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="shrink-0 rounded-md p-1 opacity-60 transition-opacity hover:opacity-100"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

// ============================================================================
// 10. EmptyState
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
      className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center ${className}`}
    >
      {icon ? (
        <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
          {icon}
        </div>
      ) : null}
      <h3 className="text-base font-semibold text-slate-900">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-slate-600">
        {description}
      </p>
      {action || secondaryAction ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// 11. SectionDivider
// ============================================================================

export interface SectionDividerProps {
  label?: string;
  className?: string;
}

export function SectionDivider({ label, className = "" }: SectionDividerProps) {
  if (!label) {
    return <hr className={`my-6 border-slate-200 ${className}`} />;
  }
  return (
    <div className={`my-7 flex items-center gap-3 ${className}`}>
      <span className="h-px flex-1 bg-slate-200" />
      <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/80 bg-indigo-50/70 px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#1E3A8A]">
        {label}
      </span>
      <span className="h-px flex-1 bg-slate-200" />
    </div>
  );
}

// ============================================================================
// 12. Shared Account Onboarding Prompt (For Flow Pages When No Account Is Active)
// ============================================================================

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
    <Card className="border-indigo-200 bg-indigo-50/40">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#1E3A8A]">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>
              {readOnlyMode
                ? "Read-Only Inspection Mode"
                : "Gasless Testnet Smart Account Required"}
            </span>
          </div>
          <p className="text-sm font-medium text-slate-900">
            {readOnlyMode
              ? `Create your own fresh 0-XLM Smart Account to sign live ${featureName} transactions on Stellar Testnet.`
              : `Deploy a real OpenZeppelin v0.8.0 Smart Account gaslessly (0 XLM) and fund it with real Circle Testnet USDC to use ${featureName}.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            icon={<Sparkles className="h-3.5 w-3.5" />}
            onClick={onCreateAndFund}
          >
            Create & Fund 15 USDC
          </Button>
          <Link
            to="/tour"
            className="inline-flex h-8 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            5-Min Live Tour
          </Link>
        </div>
      </div>
    </Card>
  );
}
