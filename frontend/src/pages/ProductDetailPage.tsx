import { ArrowLeft, Info, LineChart, ShoppingCart } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { ForecastChart } from "../components/ForecastChart";
import { RecommendationDrawer } from "../components/RecommendationDrawer";
import { Badge, Card, EmptyState, ErrorBanner, LoadingBlock, PageHeader, StatTile, Tabs, UrgencyBadge } from "../components/ui";
import { fetchLocations, fetchProducts, fetchRecommendations, fetchSeriesForecast, fetchStock, type Recommendation } from "../lib/api";
import { fmtDate, fmtInt, fmtMoney, fmtNum, fmtPct, METHOD_LABEL } from "../lib/format";
import { useRuns } from "../lib/runContext";
import { useAsync } from "../lib/useAsync";

export default function ProductDetailPage() {
  const { productId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const { completedTick } = useRuns();
  const products = useAsync(fetchProducts, []);
  const locations = useAsync(fetchLocations, []);
  const stock = useAsync(fetchStock, [completedTick]);
  const recs = useAsync(() => fetchRecommendations(["pending", "approved", "edited"]), [completedTick]);
  const [open, setOpen] = useState<Recommendation | null>(null);

  const product = products.data?.find((p) => p.id === productId);
  const locs = locations.data ?? [];
  const locationId = params.get("location") ?? locs[0]?.id ?? "";

  const chart = useAsync(
    () => (productId && locationId ? fetchSeriesForecast(productId, locationId, 365) : Promise.resolve(undefined)),
    [productId, locationId, completedTick],
  );

  const s = stock.data?.find((x) => x.product_id === productId && x.location_id === locationId);
  const rec = recs.data?.find((r) => r.product.id === productId && r.location.id === locationId);
  const next30 = useMemo(() => chart.data?.forecast.slice(0, 30).reduce((a, f) => a + f.mean, 0), [chart.data]);
  const ev = chart.data?.evaluation;
  const wape = (mae: number | null | undefined) => (mae != null && ev?.actual_total ? (mae * ev.eval_points) / ev.actual_total : null);

  if (products.loading || locations.loading) return <LoadingBlock />;
  if (products.error) return <ErrorBanner message={products.error} />;
  if (!product) return <EmptyState icon={LineChart} title="Product not found" action={<Link to="/products" className="btn-secondary">Back to products</Link>} />;

  return (
    <>
      <Link to="/products" className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900">
        <ArrowLeft className="h-4 w-4" /> Products
      </Link>
      <PageHeader
        title={product.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono">{product.sku}</span>
            {product.category && <span>{product.category}</span>}
            <span>{product.supplier ? `${product.supplier.name} · ${product.supplier.lead_time_days ?? "default"} day lead time` : "No supplier (default lead time)"}</span>
            <span>Case of {product.case_pack_size}</span>
          </span>
        }
      />

      {locs.length > 1 && (
        <div className="mb-6">
          <Tabs value={locationId} onChange={(v) => setParams({ location: v }, { replace: true })} items={locs.map((l) => ({ value: l.id, label: l.name }))} />
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="On hand" value={s ? fmtInt(s.on_hand) : "—"} hint={s ? `as of ${fmtDate(s.snapshot_date, { year: false })}${s.stale ? " (stale)" : ""}` : "No stock snapshot"} />
        <StatTile label="On order" value={s ? fmtInt(s.on_order) : "—"} />
        <StatTile label="Expected sales, next 30 days" value={next30 != null ? fmtNum(next30) : "—"} hint={chart.data && `from ${fmtDate(chart.data.forecast[0]?.date, { year: false })}`} />
        <StatTile label="Forecast error" value={fmtPct(wape(ev?.chosen_method === "lightgbm_quantile" ? ev?.mae_model : ev?.chosen_method === "baseline_seasonal_naive" ? ev?.mae_seasonal : ev?.mae_moving_avg))} hint={ev ? METHOD_LABEL[ev.chosen_method] : undefined} />
      </div>

      {rec && (
        <button onClick={() => setOpen(rec)} className="card mt-6 flex w-full flex-col gap-3 p-5 text-left transition-shadow hover:shadow-lift sm:flex-row sm:items-center">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600"><ShoppingCart className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
              {rec.status === "pending" ? `Order ${fmtInt(rec.recommended_quantity)} by ${fmtDate(rec.order_by_date, { year: false })}` : `Approved: ${fmtInt(rec.approved_quantity ?? rec.recommended_quantity)} units`}
              {rec.status === "pending" && <UrgencyBadge overdue={rec.explanation.overdue} stockoutBeforeResupply={rec.explanation.stockout_before_resupply} />}
            </div>
            <p className="mt-0.5 line-clamp-2 text-sm text-slate-500">{rec.explanation.summary}</p>
          </div>
          <span className="text-sm font-medium text-brand-600">Details →</span>
        </button>
      )}

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Sales & forecast" subtitle="Last 12 months of sales and the next 6 months forecast">
          {chart.loading ? (
            <LoadingBlock />
          ) : chart.error ? (
            <EmptyState icon={LineChart} title="No forecast yet">{chart.error}</EmptyState>
          ) : (
            chart.data && <ForecastChart data={chart.data} />
          )}
        </Card>

        <Card title="Backtest for this location" subtitle="Error on the last 3 × 8 weeks, held out from training">
          {ev ? (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <Badge tone="brand">Using: {METHOD_LABEL[ev.chosen_method]}</Badge>
                {ev.intermittent && <Badge tone="warning" icon={Info}>Intermittent demand</Badge>}
                {ev.low_confidence && <Badge tone="warning" icon={Info}>Low confidence</Badge>}
              </div>
              <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
                {([
                  ["lightgbm_quantile", ev.mae_model],
                  ["baseline_seasonal_naive", ev.mae_seasonal],
                  ["baseline_moving_average", ev.mae_moving_avg],
                ] as const).map(([m, mae]) => (
                  <div key={m} className="flex items-center justify-between px-3 py-2">
                    <dt className={m === ev.chosen_method ? "font-medium text-slate-900" : "text-slate-600"}>{METHOD_LABEL[m]}</dt>
                    <dd className="num font-medium">{fmtPct(wape(mae))}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-slate-500">
                {fmtPct(ev.coverage_80, 0)} of actual days fell inside the forecast's 80% range (target 80%).
                The model is only used where it beats both simple methods.
              </p>
              {rec && <p className="text-xs text-slate-500">Revenue at risk if not ordered: <span className="num font-medium text-slate-700">{fmtMoney(rec.revenue_at_risk)}</span></p>}
            </div>
          ) : (
            <p className="text-sm text-slate-500">No backtest for this series yet.</p>
          )}
        </Card>
      </div>

      <RecommendationDrawer
        rec={open}
        onClose={() => setOpen(null)}
        onChanged={() => {
          setOpen(null);
          void recs.reload();
        }}
      />
    </>
  );
}
