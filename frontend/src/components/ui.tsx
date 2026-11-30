import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Clock,
  Info,
  Loader2,
  type LucideIcon,
  X,
  XCircle,
} from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";

import type { RecStatus, RunStatus } from "../lib/api";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

// --- Layout ------------------------------------------------------------------

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-slate-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, subtitle, actions, children, className, bodyClassName }: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cx("card", className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-slate-900">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cx(bodyClassName ?? "card-pad")}>{children}</div>
    </section>
  );
}

// --- Figures -----------------------------------------------------------------

export function StatTile({ label, value, hint, icon: Icon, tone = "neutral" }: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: "neutral" | "brand" | "good" | "warning" | "critical";
}) {
  const toneRing = {
    neutral: "bg-slate-100 text-slate-600",
    brand: "bg-brand-50 text-brand-600",
    good: "bg-emerald-50 text-emerald-700",
    warning: "bg-amber-50 text-amber-700",
    critical: "bg-red-50 text-red-700",
  }[tone];
  return (
    <div className="card card-pad flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-slate-500">{label}</span>
        {Icon && (
          <span className={cx("flex h-8 w-8 items-center justify-center rounded-lg", toneRing)}>
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        )}
      </div>
      <div className="num text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{value}</div>
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

// --- Badges (status colors always paired with an icon + label) -----------------

type Tone = "neutral" | "brand" | "good" | "warning" | "critical" | "violet";
const BADGE_TONES: Record<Tone, string> = {
  neutral: "bg-slate-100 text-slate-700 ring-slate-200",
  brand: "bg-brand-50 text-brand-700 ring-brand-100",
  good: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  warning: "bg-amber-50 text-amber-800 ring-amber-200",
  critical: "bg-red-50 text-red-700 ring-red-200",
  violet: "bg-violet-50 text-violet-700 ring-violet-200",
};

export function Badge({ tone = "neutral", icon: Icon, children, title }: { tone?: Tone; icon?: LucideIcon; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", BADGE_TONES[tone])}>
      {Icon && <Icon className="h-3 w-3" aria-hidden />}
      {children}
    </span>
  );
}

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const map: Record<RunStatus, [Tone, LucideIcon, string]> = {
    pending: ["neutral", Clock, "Queued"],
    running: ["brand", Loader2, "Training model"],
    forecasted: ["brand", Loader2, "Building orders"],
    recommending: ["brand", Loader2, "Building orders"],
    completed: ["good", CheckCircle2, "Completed"],
    failed: ["critical", XCircle, "Failed"],
  };
  const [tone, Icon, label] = map[status];
  const spinning = status === "running" || status === "forecasted" || status === "recommending";
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", BADGE_TONES[tone])}>
      <Icon className={cx("h-3 w-3", spinning && "animate-spin")} aria-hidden />
      {label}
    </span>
  );
}

export function RecStatusBadge({ status }: { status: RecStatus }) {
  const map: Record<RecStatus, [Tone, LucideIcon, string]> = {
    pending: ["neutral", CircleDashed, "To review"],
    approved: ["good", CheckCircle2, "Approved"],
    edited: ["violet", CheckCircle2, "Approved (edited)"],
    dismissed: ["neutral", XCircle, "Dismissed"],
    superseded: ["neutral", Clock, "Superseded"],
  };
  const [tone, Icon, label] = map[status];
  return <Badge tone={tone} icon={Icon}>{label}</Badge>;
}

export function UrgencyBadge({ overdue, stockoutBeforeResupply }: { overdue: boolean; stockoutBeforeResupply: boolean }) {
  if (stockoutBeforeResupply) return <Badge tone="critical" icon={AlertOctagon} title="Runs out before an order placed today could arrive">Stockout risk</Badge>;
  if (overdue) return <Badge tone="warning" icon={AlertTriangle} title="The order-by date has passed">Overdue</Badge>;
  return null;
}

// --- Feedback ------------------------------------------------------------------

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("h-4 w-4 animate-spin text-slate-400", className)} aria-label="Loading" />;
}

export function LoadingBlock({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
      <Spinner /> {label}
    </div>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
      <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="flex-1">{message}</div>
      {onRetry && <button className="font-medium underline underline-offset-2" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function Notice({ tone = "brand", icon: Icon = Info, children }: { tone?: "brand" | "warning"; icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className={cx(
      "flex items-start gap-3 rounded-lg border px-4 py-3 text-sm",
      tone === "brand" ? "border-brand-100 bg-brand-50 text-brand-900" : "border-amber-200 bg-amber-50 text-amber-900",
    )}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="flex-1">{children}</div>
    </div>
  );
}

export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
        <Icon className="h-6 w-6" aria-hidden />
      </span>
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      {children && <p className="mt-1 max-w-sm text-sm text-slate-500">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

// --- Tabs ------------------------------------------------------------------------

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: string; count?: number }[] }) {
  return (
    <div role="tablist" className="inline-flex max-w-full gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
      {items.map((it) => (
        <button
          key={it.value}
          role="tab"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={cx(
            "inline-flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
            value === it.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900",
          )}
        >
          {it.label}
          {it.count != null && (
            <span className={cx("num rounded-full px-1.5 text-xs", value === it.value ? "bg-brand-50 text-brand-700" : "bg-slate-200 text-slate-600")}>{it.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}

// --- Drawer ------------------------------------------------------------------------

export function Drawer({ open, onClose, title, subtitle, children, footer }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <aside role="dialog" aria-modal="true" className="absolute inset-y-0 right-0 flex w-full max-w-xl flex-col bg-white shadow-lift animate-slide-in">
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-slate-900">{title}</h2>
            {subtitle && <div className="mt-0.5 text-sm text-slate-500">{subtitle}</div>}
          </div>
          <button className="btn-icon" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
        {footer && <footer className="border-t border-slate-200 bg-slate-50 px-5 py-3 sm:px-6">{footer}</footer>}
      </aside>
    </div>
  );
}

// --- Toasts --------------------------------------------------------------------------

interface Toast { id: number; tone: "good" | "critical" | "neutral"; message: string }
const ToastCtx = createContext<(message: string, tone?: Toast["tone"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((message: string, tone: Toast["tone"] = "good") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, tone, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2">
        {toasts.map((t) => {
          const Icon = t.tone === "good" ? CheckCircle2 : t.tone === "critical" ? XCircle : Info;
          return (
            <div key={t.id} className="pointer-events-auto flex items-start gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 shadow-lift animate-fade-in">
              <Icon className={cx("mt-0.5 h-4 w-4 shrink-0", t.tone === "good" ? "text-emerald-600" : t.tone === "critical" ? "text-red-600" : "text-brand-600")} aria-hidden />
              <span className="flex-1">{t.message}</span>
            </div>
          );
        })}
      </div>
    </ToastCtx.Provider>
  );
}
