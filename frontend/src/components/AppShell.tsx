import {
  Boxes,
  ChevronRight,
  Database,
  LayoutDashboard,
  LineChart,
  LogOut,
  Menu,
  Play,
  Settings,
  ShoppingCart,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";

import { clearToken, fetchSettings, tokenClaims } from "../lib/api";
import { fmtRelative } from "../lib/format";
import { RunProvider, useRuns } from "../lib/runContext";
import { useAsync } from "../lib/useAsync";
import { Logo } from "./Logo";
import { cx, RunStatusBadge, useToast } from "./ui";

const NAV = [
  { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/reorder", label: "Reorder list", icon: ShoppingCart },
  { to: "/products", label: "Products", icon: Boxes },
  { to: "/forecasts", label: "Forecast accuracy", icon: LineChart },
  { to: "/data", label: "Data & imports", icon: Database },
  { to: "/settings", label: "Settings", icon: Settings },
];

export default function AppShell() {
  return (
    <RunProvider>
      <Shell />
    </RunProvider>
  );
}

function Shell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setMobileOpen(false), [location.pathname]);

  return (
    <div className="min-h-screen">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">
        <Sidebar />
      </aside>

      {/* Mobile sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50 animate-fade-in" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85%] animate-fade-in">
            <Sidebar onClose={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="lg:pl-64">
        <TopBar onMenu={() => setMobileOpen(true)} />
        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function Sidebar({ onClose }: { onClose?: () => void }) {
  const navigate = useNavigate();
  const settings = useAsync(fetchSettings, []);
  const role = tokenClaims()?.role;

  return (
    <div className="flex h-full flex-col bg-brand-950 text-slate-300">
      <div className="flex h-16 items-center justify-between px-5">
        <Link to="/" className="flex items-center gap-2.5 text-white">
          <Logo className="h-8 w-8" />
          <span className="text-[15px] font-semibold tracking-wide">FORESIGHT</span>
        </Link>
        {onClose && (
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white" aria-label="Close menu">
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <nav className="flex-1 space-y-1 px-3 py-4">
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cx(
                "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                isActive ? "bg-white/10 text-white" : "text-slate-400 hover:bg-white/5 hover:text-white",
              )
            }
          >
            {({ isActive }) => (
              <>
                <Icon className={cx("h-[18px] w-[18px]", isActive ? "text-brand-300" : "text-slate-500 group-hover:text-slate-300")} aria-hidden />
                {label}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="border-t border-white/10 p-3">
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-700 text-sm font-semibold text-white">
            {(settings.data?.name ?? "?").slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-white">{settings.data?.name ?? "…"}</div>
            <div className="truncate text-xs capitalize text-slate-400">{role?.replace("_", " ") ?? ""}</div>
          </div>
          <button
            onClick={() => {
              clearToken();
              navigate("/login");
            }}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            title="Log out"
            aria-label="Log out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

const TITLES: Record<string, string> = {
  "/": "Overview",
  "/reorder": "Reorder list",
  "/products": "Products",
  "/forecasts": "Forecast accuracy",
  "/data": "Data & imports",
  "/settings": "Settings",
};

function TopBar({ onMenu }: { onMenu: () => void }) {
  const { pathname } = useLocation();
  const section = TITLES[`/${pathname.split("/")[1]}`] ?? "";
  const sub = pathname.split("/")[2];

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200 bg-white/85 px-4 backdrop-blur sm:px-6 lg:px-8" style={{ top: "env(safe-area-inset-top, 0px)" }}>
      <button className="btn-icon lg:hidden" onClick={onMenu} aria-label="Open menu">
        <Menu className="h-5 w-5" />
      </button>
      <nav className="flex min-w-0 items-center gap-1.5 text-sm" aria-label="Breadcrumb">
        <span className="truncate font-medium text-slate-900">{section}</span>
        {sub && (
          <>
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
            <span className="truncate text-slate-500">Detail</span>
          </>
        )}
      </nav>
      <div className="ml-auto">
        <RunControl />
      </div>
    </header>
  );
}

function RunControl() {
  const { latest, inProgress, start } = useRuns();
  const toast = useToast();
  const [starting, setStarting] = useState(false);

  return (
    <div className="flex items-center gap-3">
      {latest && (
        <div className="hidden items-center gap-2 text-xs text-slate-500 md:flex">
          <RunStatusBadge status={latest.status} />
          {!inProgress && <span>{fmtRelative(latest.completed_at ?? latest.created_at)}</span>}
        </div>
      )}
      <button
        className="btn-primary"
        disabled={inProgress || starting}
        onClick={async () => {
          setStarting(true);
          const err = await start();
          setStarting(false);
          if (err) toast(err, "critical");
          else toast("Forecast started. The model takes a few minutes; this page updates when it's done.", "neutral");
        }}
      >
        <Play className="h-4 w-4" aria-hidden />
        <span className="hidden sm:inline">{inProgress ? "Forecasting…" : "Run forecast"}</span>
        <span className="sm:hidden">{inProgress ? "Running" : "Run"}</span>
      </button>
    </div>
  );
}
