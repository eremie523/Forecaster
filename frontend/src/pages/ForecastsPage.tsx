import { Activity, Gauge, Info, Layers, LineChart, Sparkles, Target } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { AccuracyBars } from "../components/AccuracyBars";
import { Badge, Card, cx, EmptyState, ErrorBanner, LoadingBlock, PageHeader, RunStatusBadge, StatTile } from "../components/ui";
import { fetchRun, fetchRuns, type Method, type SeriesEvaluation } from "../lib/api";
import { fmtDate, fmtDateTime, fmtPct, METHOD_LABEL } from "../lib/format";
import { useRuns } from "../lib/runContext";
import { useAsync } from "../lib/useAsync";

const FEATURE_LABEL: Record<string, string> = {
  product_code: "Which product it is",
  location_code: "Which location",
  category_code: "Product category",
  nonzero_91: "How often it sells (last 13 weeks)",
  lvl_7: "Sales last 7 days",
  lvl_28: "Sales last 4 weeks",
  lvl_91: "Sales last 13 weeks",
  sd_28: "Recent volatility",
  trend_28_91: "Recent trend",
  dow_ratio: "Day-of-week pattern",
  ly_target: "Same week last year",
  ly_target_adj: "Same week last year, growth-adjusted",
  yoy: "Year-over-year growth",
  dow: "Day of week",
  month: "Month",
  is_holiday: "Public holiday",
  near_holiday: "Days around a holiday",
  temp_normal: "Typical temperature",
  temp_dev: "Warmer/cooler than usual season",
  precip_normal: "Typical rainfall",
  age_days: "How long the product has sold",
  horizon: "How far ahead",
};
const featureLabel = (f: string) => FEATURE_LABEL[f] ?? (f.startsWith("fourier") ? "Seasonal cycle" : f);

function wapeOf(ev: SeriesEvaluation, m: Method): number | null {
  const mae = m === "lightgbm_quantile" ? ev.mae_model : m === "baseline_seasonal_naive" ? ev.mae_seasonal : ev.mae_moving_avg;
  return mae != null && ev.actual_total ? (mae * ev.eval_points) / ev.actual_total : null;
}

export default function ForecastsPage() {
  const navigate = useNavigate();
  const { completedTick } = useRuns();
  const runs = useAsync(fetchRuns, [completedTick], { pollMs: 10_000 });
  const usable = (runs.data ?? []).filter((r) => r.history_end_date);
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    if (!selected && usable[0]) setSelected(usable[0].id);
  }, [usable, selected]);
  const run = useAsync(() => (selected ? fetchRun(selected) : Promise.resolve(undefined)), [selected]);

  if (runs.loading) return <LoadingBlock />;
  if (runs.error) return <ErrorBanner message={runs.error} onRetry={runs.reload} />;
  if (!runs.data?.length) {
    return (
      <>
        <PageHeader title="Forecast accuracy" />
        <Card><EmptyState icon={LineChart} title="No forecasts yet">Use “Run forecast” at the top right once your sales history is imported.</EmptyState></Card>
      </>
    );
  }

  const m = run.data?.metrics;
  const headline = m?.wape_selected_holdout ?? m?.wape_selected_in_sample ?? null;
  // Combine the three sine/cosine terms into one "seasonal cycle" entry.
  const features = (() => {
    const agg = new Map<string, number>();
    for (const [f, v] of m?.top_features ?? []) agg.set(featureLabel(f), (agg.get(featureLabel(f)) ?? 0) + v);
    return [...agg].sort((a, b) => b[1] - a[1]).slice(0, 8);
  })();
  const maxFeature = features[0]?.[1] ?? 1;

  return (
    <>
      <PageHeader
        title="Forecast accuracy"
        description="Every run backtests the model against two simple methods on recent history it wasn't trained on. Each product-location uses whichever did best."
        actions={
          usable.length > 1 && (
            <select className="input w-auto" value={selected ?? ""} onChange={(e) => setSelected(e.target.value)} aria-label="Forecast run">
              {usable.map((r) => <option key={r.id} value={r.id}>{fmtDateTime(r.created_at)} · {r.triggered_by}</option>)}
            </select>
          )
        }
      />

      {run.loading && !run.data ? (
        <LoadingBlock />
      ) : run.data && m ? (
        <div className={cx("space-y-6 transition-opacity", run.refreshing && "opacity-60")}>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTile label="Forecast error" icon={Target} tone="brand" value={fmtPct(headline)} hint="Held-out data (WAPE)" />
            <StatTile label="vs. same as last year" icon={Sparkles} tone="good" value={m.improvement_vs_seasonal_naive_pct != null ? `${m.improvement_vs_seasonal_naive_pct}%` : "—"} hint="Lower error than the seasonal-naive method" />
            <StatTile label="Range reliability" icon={Gauge} value={fmtPct(m.coverage_80?.lightgbm_quantile ?? null, 0)} hint="Actuals inside the 80% range (target 80%)" />
            <StatTile label="Series forecast" icon={Layers} value={m.series ?? "—"} hint={`${m.low_confidence_series ?? 0} low confidence · ${m.weather_series ?? 0} with weather`} />
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Card title="Error by method" subtitle={`Run of ${fmtDate(run.data.created_at)} · sales up to ${fmtDate(run.data.history_end_date)}`}>
              {m.wape ? <AccuracyBars wape={m.wape} chosen={m.chosen_counts} /> : <p className="text-sm text-slate-500">No metrics.</p>}
            </Card>
            <Card title="What the model relies on" subtitle="Share of the model's decisions, by input">
              {features.length ? (
                <ul className="space-y-3">
                  {features.map(([label, v]) => (
                    <li key={label} className="grid grid-cols-[minmax(0,1fr)_7rem_3rem] items-center gap-3 text-sm">
                      <span className="truncate text-slate-700">{label}</span>
                      <span className="h-2 overflow-hidden rounded-r-[4px] bg-slate-50">
                        <span className="block h-full rounded-r-[4px] bg-brand-500" style={{ width: `${(v / maxFeature) * 100}%` }} />
                      </span>
                      <span className="num text-right text-xs text-slate-500">{fmtPct(v, 0)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-500">The model wasn't trained in this run (too little history), so baselines were used.</p>
              )}
            </Card>
          </div>

          <Card title="By product and location" subtitle="Lowest error in bold. Click a row for the chart." bodyClassName="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="hidden sm:table-cell">Location</th>
                  <th>Using</th>
                  <th className="text-right">ML model</th>
                  <th className="hidden text-right md:table-cell">Last year</th>
                  <th className="hidden text-right md:table-cell">4-wk avg</th>
                  <th className="hidden text-right lg:table-cell">In range</th>
                  <th className="hidden lg:table-cell"><span className="sr-only">Flags</span></th>
                </tr>
              </thead>
              <tbody>
                {run.data.evaluations.map((ev) => {
                  const vals = (["lightgbm_quantile", "baseline_seasonal_naive", "baseline_moving_average"] as Method[]).map((mm) => wapeOf(ev, mm));
                  const best = Math.min(...vals.map((v) => v ?? Infinity));
                  const cell = (v: number | null) => <span className={cx("num", v != null && v === best && "font-semibold text-slate-900")}>{fmtPct(v)}</span>;
                  return (
                    <tr key={`${ev.product.id}-${ev.location.id}`} className="cursor-pointer hover:bg-slate-50" onClick={() => navigate(`/products/${ev.product.id}?location=${ev.location.id}`)}>
                      <td>
                        <div className="font-medium text-slate-900">{ev.product.name}</div>
                        <div className="font-mono text-xs text-slate-500">{ev.product.sku}<span className="sm:hidden"> · {ev.location.code}</span></div>
                      </td>
                      <td className="hidden text-slate-600 sm:table-cell">{ev.location.name}</td>
                      <td><Badge tone={ev.chosen_method === "lightgbm_quantile" ? "brand" : "neutral"}>{METHOD_LABEL[ev.chosen_method]}</Badge></td>
                      <td className="text-right">{cell(vals[0]!)}</td>
                      <td className="hidden text-right md:table-cell">{cell(vals[1]!)}</td>
                      <td className="hidden text-right md:table-cell">{cell(vals[2]!)}</td>
                      <td className="num hidden text-right text-slate-600 lg:table-cell">{fmtPct(ev.coverage_80, 0)}</td>
                      <td className="hidden lg:table-cell">
                        <div className="flex gap-1">
                          {ev.intermittent && <Badge tone="warning" icon={Info} title="Sells on fewer than 20% of days; daily error is naturally high">Intermittent</Badge>}
                          {!ev.intermittent && ev.low_confidence && <Badge tone="warning" icon={Info}>Low confidence</Badge>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        </div>
      ) : (
        run.error && <ErrorBanner message={run.error} />
      )}

      <Card className="mt-6" title="Run history" bodyClassName="overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr>
              <th>Started</th>
              <th>Status</th>
              <th className="hidden sm:table-cell">Trigger</th>
              <th className="hidden md:table-cell">Sales up to</th>
              <th className="hidden text-right md:table-cell">Error</th>
              <th className="hidden lg:table-cell">Model</th>
            </tr>
          </thead>
          <tbody>
            {runs.data.map((r) => (
              <tr key={r.id} className={cx(r.history_end_date && "cursor-pointer hover:bg-slate-50", r.id === selected && "bg-brand-50/50")} onClick={() => r.history_end_date && setSelected(r.id)}>
                <td className="whitespace-nowrap">{fmtDateTime(r.created_at)}</td>
                <td>
                  <div className="flex flex-col items-start gap-1">
                    <RunStatusBadge status={r.status} />
                    {r.status === "failed" && r.error && <span className="max-w-xs truncate text-xs text-red-700" title={r.error}>{r.error}</span>}
                  </div>
                </td>
                <td className="hidden capitalize text-slate-600 sm:table-cell">{r.triggered_by}</td>
                <td className="hidden text-slate-600 md:table-cell">{fmtDate(r.history_end_date)}</td>
                <td className="num hidden text-right md:table-cell">{fmtPct(r.metrics.wape_selected_holdout ?? r.metrics.wape_selected_in_sample ?? null)}</td>
                <td className="hidden font-mono text-xs text-slate-500 lg:table-cell">{r.model_version === "pending" ? "—" : r.model_version}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {runs.data.some((r) => r.status === "running") && (
        <p className="mt-3 flex items-center gap-2 text-xs text-slate-500"><Activity className="h-3.5 w-3.5" /> Training takes a few minutes; this page updates on its own.</p>
      )}
    </>
  );
}
