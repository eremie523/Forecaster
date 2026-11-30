import { CalendarClock, LineChart, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";

import { Logo } from "../components/Logo";

const POINTS = [
  { icon: LineChart, title: "Forecasts that beat last year's numbers", text: "A machine-learning model per business, tested against simple baselines on your own history." },
  { icon: CalendarClock, title: "Order this much, by this date", text: "A ranked reorder list with a plain-English reason for every line." },
  { icon: ShieldCheck, title: "Your data stays yours", text: "Every business's data is isolated at the database level." },
];

export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-brand-950 px-12 py-12 text-white lg:flex lg:flex-col">
        <div className="pointer-events-none absolute inset-0 opacity-40" aria-hidden>
          <svg className="absolute bottom-0 left-0 w-full" viewBox="0 0 600 260" preserveAspectRatio="none">
            <path d="M0 230 C80 210 120 150 190 160 S310 210 370 130 S500 60 600 40 L600 260 L0 260 Z" fill="#1c5cab" opacity="0.35" />
            <path d="M0 230 C80 210 120 150 190 160 S310 210 370 130 S500 60 600 40" fill="none" stroke="#6da7ec" strokeWidth="2" />
          </svg>
        </div>
        <div className="relative flex items-center gap-3">
          <Logo className="h-9 w-9" />
          <span className="text-lg font-semibold tracking-wide">FORESIGHT</span>
        </div>
        <div className="relative mt-auto mb-auto max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight">Stock the right amount, before the season turns.</h2>
          <p className="mt-3 text-brand-200">Demand forecasting and replenishment for seasonal durable goods distributors.</p>
          <ul className="mt-10 space-y-6">
            {POINTS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10">
                  <Icon className="h-5 w-5 text-brand-300" aria-hidden />
                </span>
                <div>
                  <div className="font-medium">{title}</div>
                  <div className="mt-0.5 text-sm text-brand-200">{text}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <main className="flex items-center justify-center bg-white px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <Logo className="h-8 w-8" />
            <span className="font-semibold tracking-wide">FORESIGHT</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-sm text-slate-500">{subtitle}</p>
          <div className="mt-8">{children}</div>
          <div className="mt-6 text-sm text-slate-500">{footer}</div>
        </div>
      </main>
    </div>
  );
}
