/**
 * Meridian — Professional Animated 3-Way Theme Switcher (Light / Dark / System)
 *
 * Follows Modern Web Guidance (`dark-mode` + `dark-mode-toggle`):
 * - Persists `"light"` or `"dark"` in `localStorage["color-scheme"]`, and REMOVES the key
 *   when returning to `"system"` (`<meta name="color-scheme" content="light dark">`).
 * - Listens to `matchMedia("(prefers-color-scheme: dark)")` `change` events AND cross-tab
 *   `window` `storage` events without ever retroactively stripping a pinned override.
 * - Renders a sleek, spring-eased sliding active indicator pill with individually animated
 *   Sun, Moon, and System Monitor icons (plus live OS mode indicator for System).
 */

import { useCallback, useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "color-scheme";
const THEME_SYNC_EVENT = "meridian:theme-change";

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function readStoredThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    if (val === "light" || val === "dark") return val;
  } catch {
    // Ignore restricted storage errors
  }
  return "system";
}

function applyThemeToDocument(mode: ThemeMode, systemTheme: ResolvedTheme): ResolvedTheme {
  const resolved: ResolvedTheme = mode === "system" ? systemTheme : mode;
  if (typeof document !== "undefined") {
    const metaContent = mode === "system" ? "light dark" : mode;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "color-scheme";
      document.head.appendChild(meta);
    }
    meta.content = metaContent;
    document.documentElement.dataset.themeMode = mode;
    document.documentElement.dataset.resolvedTheme = resolved;
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }
  return resolved;
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => readStoredThemeMode());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());

  const resolvedTheme: ResolvedTheme = mode === "system" ? systemTheme : mode;

  useEffect(() => {
    applyThemeToDocument(mode, systemTheme);
  }, [mode, systemTheme]);

  // React to OS theme changes live (never strips a pinned light/dark override)
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? "dark" : "light");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Sync theme across tabs via storage event AND across sibling ThemeSwitchers in the same tab
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setModeState(
          e.newValue === "light" || e.newValue === "dark" ? e.newValue : "system"
        );
      }
    };
    const onSameTabSync = (e: Event) => {
      const nextMode = (e as CustomEvent<ThemeMode>).detail;
      if (nextMode === "light" || nextMode === "dark" || nextMode === "system") {
        setModeState(nextMode);
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(THEME_SYNC_EVENT, onSameTabSync);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(THEME_SYNC_EVENT, onSameTabSync);
    };
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    setModeState(next);
    if (typeof window !== "undefined") {
      try {
        if (next === "system") {
          window.localStorage.removeItem(STORAGE_KEY);
        } else {
          window.localStorage.setItem(STORAGE_KEY, next);
        }
      } catch {
        // Still apply visually even if storage is blocked
      }
      window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_SYNC_EVENT, { detail: next }));
    }
  }, []);

  return { mode, resolvedTheme, systemTheme, setTheme };
}

const OPTIONS: Array<{
  value: ThemeMode;
  label: string;
}> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

export interface ThemeSwitcherProps {
  compact?: boolean;
  className?: string;
}

export function ThemeSwitcher({
  compact = false,
  className = "",
}: ThemeSwitcherProps) {
  const { mode, systemTheme, setTheme } = useTheme();
  const activeIndex = OPTIONS.findIndex((o) => o.value === mode);

  return (
    <div
      role="radiogroup"
      aria-label="Color theme"
      className={`relative inline-grid grid-cols-3 items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 ${
        compact ? "h-8 w-[76px] sm:w-[88px]" : "h-8.5 w-full"
      } ${className}`}
    >
      {/* Spring-eased sliding active indicator pill */}
      <span
        aria-hidden="true"
        className="theme-pill-slider pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 rounded-md border border-slate-200/80 bg-white shadow-xs transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] dark:border-slate-700 dark:bg-slate-800"
        style={{
          width: "calc((100% - 4px) / 3)",
          transform: `translateX(${Math.max(0, activeIndex) * 100}%)`,
        }}
      />

      {OPTIONS.map((opt) => {
        const active = mode === opt.value;
        const tooltip =
          opt.value === "system"
            ? `System (Currently ${systemTheme})`
            : `${opt.label} mode`;

        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={tooltip}
            title={tooltip}
            onClick={() => setTheme(opt.value)}
            className={`relative z-10 inline-flex h-full items-center justify-center gap-1 rounded-md px-1 text-[11px] font-medium transition-colors duration-200 focus-visible:z-20 ${
              active
                ? "text-[#1E3A8A] dark:text-blue-300"
                : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            {opt.value === "light" ? (
              <Sun
                key={`sun-${active ? "on" : "off"}`}
                className={`${compact ? "h-3.5 w-3.5" : "h-3 w-3"} shrink-0 transition-transform duration-300 ${
                  active
                    ? "theme-icon-sun-active text-amber-500 dark:text-amber-400"
                    : "hover:rotate-12"
                }`}
              />
            ) : opt.value === "dark" ? (
              <Moon
                key={`moon-${active ? "on" : "off"}`}
                className={`${compact ? "h-3.5 w-3.5" : "h-3 w-3"} shrink-0 transition-transform duration-300 ${
                  active
                    ? "theme-icon-moon-active text-[#1E3A8A] dark:text-blue-300"
                    : "hover:-rotate-12"
                }`}
              />
            ) : (
              <span className="relative inline-flex shrink-0 items-center justify-center">
                <Monitor
                  key={`sys-${active ? "on" : "off"}`}
                  className={`${compact ? "h-3.5 w-3.5" : "h-3 w-3"} shrink-0 transition-transform duration-300 ${
                    active ? "theme-icon-system-active" : ""
                  }`}
                />
                <span
                  aria-hidden="true"
                  className={`absolute -right-0.5 -bottom-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-white dark:ring-slate-900 ${
                    systemTheme === "dark" ? "bg-indigo-400" : "bg-amber-400"
                  }`}
                />
              </span>
            )}
            {!compact ? <span className="whitespace-nowrap">{opt.label}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
