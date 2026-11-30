import type { Method } from "../lib/api";
import { fmtPct, METHOD_LABEL } from "../lib/format";

const ORDER: Method[] = ["lightgbm_quantile", "baseline_seasonal_naive", "baseline_moving_average"];

/**
 * Forecast error (WAPE) per method as horizontal bars, lower is better. One
 * measure, so one hue: the model in the brand accent, baselines recessive.
 * Every value is labelled at the bar tip, so nothing depends on hover.
 */
export function AccuracyBars({ wape, chosen }: { wape: Partial<Record<Method, number | null>>; chosen?: Partial<Record<Method, number>> | null }) {
  const max = Math.max(...ORDER.map((m) => wape[m] ?? 0), 0.01);
  return (
    <div className="space-y-4">
      {ORDER.map((m) => {
        const v = wape[m];
        const isModel = m === "lightgbm_quantile";
        return (
          <div key={m} className="grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-3 sm:grid-cols-[11rem_1fr]">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-slate-800">{METHOD_LABEL[m]}</div>
              {chosen?.[m] != null && <div className="text-xs text-slate-500">used for {chosen[m]} series</div>}
            </div>
            <div className="flex items-center gap-2" title={`${METHOD_LABEL[m]}: ${fmtPct(v)} error`}>
              <div className="h-5 flex-1 overflow-hidden rounded-r-[4px] bg-slate-50">
                <div
                  className="h-full rounded-r-[4px] transition-[width] duration-500"
                  style={{ width: `${((v ?? 0) / max) * 100}%`, background: isModel ? "#2a78d6" : "#cbd5e1" }}
                />
              </div>
              <span className="num w-14 shrink-0 text-right text-sm font-semibold text-slate-900">{fmtPct(v)}</span>
            </div>
          </div>
        );
      })}
      <p className="text-xs text-slate-500">Forecast error (WAPE) over the last 3 × 8 weeks of history, held out from training. Lower is better.</p>
    </div>
  );
}
