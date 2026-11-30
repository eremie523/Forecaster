import { AlertOctagon, ArrowRight, Database, PackageCheck, Target, TrendingDown, Wallet } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { AccuracyBars } from "../components/AccuracyBars";
import { RecommendationDrawer } from "../components/RecommendationDrawer";
import { Card, EmptyState, ErrorBanner, LoadingBlock, Notice, PageHeader, StatTile, UrgencyBadge } from "../components/ui";
import { fetchAlerts, fetchDashboard, fetchRecommendations, type Recommendation } from "../lib/api";
import { fmtDate, fmtInt, fmtMoney, fmtPct } from "../lib/format";
import { useRuns } from "../lib/runContext";
import { useAsync } from "../lib/useAsync";

export default function OverviewPage() {
  const { completedTick, inProgress, latest } = useRuns();
  const dash = useAsync(fetchDashboard, [completedTick]);
  const recs = useAsync(() => fetchRecommendations(["pending"]), [completedTick]);
  const alerts = useAsync(fetchAlerts, [completedTick]);
  const [open, setOpen] = useState<Recommendation | null>(null);

  if (dash.loading) return <LoadingBlock />;
  if (dash.error || !dash.data) return <ErrorBanner message={dash.error ?? "Could not load"} onRetry={dash.reload} />;

  const d = dash.data;
  const acc = d.forecast?.accuracy;
  const headline = acc?.wape_holdout ?? acc?.wape_in_sample ?? null;

  if (d.catalog.series === 0) {
    return (
      <>
        <PageHeader title="Overview" />
        <Card>
          <EmptyState
            icon={Database}
            title="Let's get your data in"
            action={<Link to="/data" className="btn-primary">Go to Data & imports <ArrowRight className="h-4 w-4" /></Link>}
          >
            Upload your suppliers, locations, products, sales history and current stock. Then run your first forecast.
          </EmptyState>
        </Card>
      </>
    );
  }

  const reload = () => {
    void dash.reload();
    void recs.reload();
    void alerts.reload();
  };

  return (
    <>
      <PageHeader
        title="Overview"
        description={d.forecast
          ? <>Forecast built on sales up to <strong className="font-medium text-slate-700">{fmtDate(d.forecast.history_end_date)}</strong> across {d.catalog.products} products and {d.catalog.locations} locations.</>
          : "No forecast yet. Run one to get your reorder list."}
      />

      {inProgress && (
        <div className="mb-6">
          <Notice>
            A forecast is running ({latest?.status === "running" ? "training and backtesting the model" : latest?.status === "pending" ? "queued" : "building the reorder list"}). This page refreshes automatically when it finishes.
          </Notice>
        </div>
      )}
      {latest?.status === "failed" && latest.error && (
        <div className="mb-6"><ErrorBanner message={`Last forecast failed: ${latest.error}`} /></div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Forecast error"
          icon={Target}
          tone="brand"
          value={fmtPct(headline)}
          hint={acc?.improvement_vs_seasonal_naive_pct != null
            ? <span><strong className="font-semibold text-emerald-700">{acc.improvement_vs_seasonal_naive_pct}% lower</strong> than "same as last year"</span>
            : "Run a forecast to measure"}
        />
        <StatTile label="Orders to place" icon={Wallet} value={fmtMoney(d.reorder.order_value)} hint={`${fmtInt(d.reorder.open_lines)} lines · ${fmtInt(d.reorder.units)} units at cost`} />
        <StatTile label="Revenue at risk" icon={TrendingDown} tone={d.reorder.revenue_at_risk > 0 ? "warning" : "good"} value={fmtMoney(d.reorder.revenue_at_risk)} hint="Expected lost sales if nothing is ordered" />
        <StatTile
          label="Stockout alerts"
          icon={AlertOctagon}
          tone={d.reorder.stockout_alerts > 0 ? "critical" : "good"}
          value={fmtInt(d.reorder.stockout_alerts)}
          hint={`${fmtInt(d.reorder.overdue)} orders past their order-by date`}
        />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-5">
        <Card
          className="xl:col-span-3"
          title="Needs attention"
          subtitle="Will run out before an order placed today could arrive"
          actions={<Link to="/reorder" className="btn-ghost text-xs">Reorder list <ArrowRight className="h-3.5 w-3.5" /></Link>}
          bodyClassName=""
        >
          {alerts.data && alerts.data.length === 0 ? (
            <EmptyState icon={PackageCheck} title="Nothing urgent">No product is projected to run out before it can be restocked.</EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {(alerts.data ?? []).slice(0, 6).map((a) => {
                const r = a.recommendation;
                return (
                  <li key={r.id}>
                    <button onClick={() => setOpen(r)} className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition-colors hover:bg-slate-50 sm:px-6">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-slate-900">{r.product.name}</span>
                          <UrgencyBadge overdue={r.explanation.overdue} stockoutBeforeResupply={r.explanation.stockout_before_resupply} />
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {r.location.name} · runs out ~{fmtDate(r.projected_stockout_date, { year: false })}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="num text-sm font-semibold text-slate-900">{fmtInt(r.recommended_quantity)}</div>
                        <div className="text-xs text-slate-500">to order</div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card
          className="xl:col-span-2"
          title="Forecast accuracy"
          subtitle="Our model vs. the simple methods it has to beat"
          actions={<Link to="/forecasts" className="btn-ghost text-xs">Details <ArrowRight className="h-3.5 w-3.5" /></Link>}
        >
          {acc?.wape_by_method ? (
            <AccuracyBars wape={acc.wape_by_method} chosen={acc.chosen_counts} />
          ) : (
            <p className="text-sm text-slate-500">Accuracy appears after the first forecast run.</p>
          )}
        </Card>
      </div>

      <Card
        className="mt-6"
        title="Top orders by urgency"
        actions={<Link to="/reorder" className="btn-ghost text-xs">View all {recs.data ? `(${recs.data.length})` : ""} <ArrowRight className="h-3.5 w-3.5" /></Link>}
        bodyClassName="overflow-x-auto"
      >
        {recs.data && recs.data.length === 0 ? (
          <EmptyState icon={PackageCheck} title="No orders to review">Everything is either covered by current stock or already decided.</EmptyState>
        ) : (
          <table className="table-base">
            <thead>
              <tr>
                <th>Product</th>
                <th className="hidden md:table-cell">Location</th>
                <th className="text-right">Order</th>
                <th>Order by</th>
                <th className="hidden text-right sm:table-cell">At risk</th>
              </tr>
            </thead>
            <tbody>
              {(recs.data ?? []).slice(0, 6).map((r) => (
                <tr key={r.id} onClick={() => setOpen(r)} className="cursor-pointer hover:bg-slate-50">
                  <td>
                    <div className="font-medium text-slate-900">{r.product.name}</div>
                    <div className="font-mono text-xs text-slate-500">{r.product.sku}</div>
                  </td>
                  <td className="hidden text-slate-600 md:table-cell">{r.location.name}</td>
                  <td className="num text-right font-semibold">{fmtInt(r.recommended_quantity)}</td>
                  <td>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="num whitespace-nowrap">{fmtDate(r.order_by_date, { year: false })}</span>
                      <UrgencyBadge overdue={r.explanation.overdue} stockoutBeforeResupply={false} />
                    </div>
                  </td>
                  <td className="num hidden text-right text-slate-600 sm:table-cell">{fmtMoney(r.revenue_at_risk)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <RecommendationDrawer rec={open} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); reload(); }} />
    </>
  );
}
