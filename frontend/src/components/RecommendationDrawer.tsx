import { Check, Info, Pencil, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { approveRec, dismissRec, editRecQuantity, errorMessage, fetchSeriesForecast, type Recommendation } from "../lib/api";
import { fmtDate, fmtNum, fmtPct, fmtMoney } from "../lib/format";
import { useAsync } from "../lib/useAsync";
import { ForecastChart } from "./ForecastChart";
import { Badge, Drawer, ErrorBanner, LoadingBlock, Notice, RecStatusBadge, UrgencyBadge, useToast } from "./ui";

export function RecommendationDrawer({ rec, onClose, onChanged }: {
  rec: Recommendation | null;
  onClose: () => void;
  onChanged: (updated: Recommendation) => void;
}) {
  const toast = useToast();
  const [qty, setQty] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEditing(false);
    setError(null);
    setQty(String(rec?.approved_quantity ?? rec?.recommended_quantity ?? ""));
  }, [rec?.id, rec?.approved_quantity, rec?.recommended_quantity]);

  const chart = useAsync(
    () => (rec ? fetchSeriesForecast(rec.product.id, rec.location.id, 365) : Promise.resolve(undefined)),
    [rec?.product.id, rec?.location.id],
  );

  if (!rec) return null;
  const e = rec.explanation;
  const decidable = rec.status !== "superseded";

  async function act(fn: () => Promise<Recommendation>, message: string) {
    setBusy(true);
    setError(null);
    try {
      const updated = await fn();
      onChanged(updated);
      toast(message);
      setEditing(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const pack = Math.max(1, rec.product.case_pack_size);
  const qtyNum = Number(qty);
  const qtyValid = Number.isInteger(qtyNum) && qtyNum >= 0;

  return (
    <Drawer
      open={!!rec}
      onClose={onClose}
      title={rec.product.name}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-xs">{rec.product.sku}</span>
          <span aria-hidden>·</span>
          <span>{rec.location.name}</span>
        </span>
      }
      footer={
        decidable && (
          <div className="flex flex-col gap-3">
            {editing ? (
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1">
                  <label className="label" htmlFor="qty">Order quantity</label>
                  <input id="qty" type="number" min={0} step={pack} value={qty} onChange={(ev) => setQty(ev.target.value)} className="input num" autoFocus />
                  {qtyValid && pack > 1 && qtyNum % pack !== 0 && (
                    <p className="mt-1 text-xs text-amber-700">Not a whole number of cases ({pack} per case).</p>
                  )}
                </div>
                <button className="btn-secondary" onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
                <button className="btn-primary" disabled={busy || !qtyValid} onClick={() => act(() => editRecQuantity(rec.id, qtyNum), `Saved ${qtyNum} units for ${rec.product.sku}`)}>
                  Save
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button className="btn-primary" disabled={busy} onClick={() => act(() => approveRec(rec.id), `Approved ${rec.recommended_quantity} × ${rec.product.sku}`)}>
                  <Check className="h-4 w-4" /> Approve {fmtNum(rec.recommended_quantity)}
                </button>
                <button className="btn-secondary" disabled={busy} onClick={() => setEditing(true)}>
                  <Pencil className="h-4 w-4" /> Change quantity
                </button>
                <button className="btn-ghost sm:ml-auto" disabled={busy} onClick={() => act(() => dismissRec(rec.id), `Dismissed ${rec.product.sku}`)}>
                  <X className="h-4 w-4" /> Dismiss
                </button>
              </div>
            )}
          </div>
        )
      }
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <RecStatusBadge status={rec.status} />
          <UrgencyBadge overdue={e.overdue} stockoutBeforeResupply={e.stockout_before_resupply} />
          {e.low_confidence && <Badge tone="warning" icon={Info} title="Intermittent demand, short history or a weak backtest">Low confidence</Badge>}
          <Badge tone="brand">{e.method_label}</Badge>
        </div>

        {error && <ErrorBanner message={error} />}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Figure label="Order" value={fmtNum(rec.approved_quantity ?? rec.recommended_quantity)} sub={pack > 1 ? `${fmtNum((rec.approved_quantity ?? rec.recommended_quantity) / pack)} cases of ${pack}` : "units"} />
          <Figure label="Order by" value={fmtDate(rec.order_by_date, { year: false })} sub={e.overdue ? "overdue" : `${e.lead_time.days}-day lead time`} />
          <Figure label="Runs out" value={fmtDate(rec.projected_stockout_date, { year: false })} sub="if nothing is ordered" />
        </div>

        <p className="rounded-lg bg-slate-50 p-4 text-sm leading-relaxed text-slate-700">{e.summary}</p>

        <section>
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Demand forecast</h3>
          {chart.loading ? <LoadingBlock /> : chart.error ? <ErrorBanner message={chart.error} /> : chart.data && <ForecastChart data={chart.data} height={240} />}
          <Link to={`/products/${rec.product.id}?location=${rec.location.id}`} className="mt-2 inline-block text-xs font-medium text-brand-600 hover:text-brand-700">
            Open product detail →
          </Link>
        </section>

        <section>
          <h3 className="mb-3 text-sm font-semibold text-slate-900">How this was calculated</h3>
          <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
            <Line k={`Expected demand over ${e.lead_time.days}-day lead time`} v={`${fmtNum(e.forecast.lead_time_demand)}  (${fmtNum(e.forecast.lead_time_demand_range[0])}–${fmtNum(e.forecast.lead_time_demand_range[1])})`} />
            <Line k={`Expected demand until the next order lands (${e.forecast.protection_days} days)`} v={fmtNum(e.forecast.protection_demand)} />
            <Line k={`Safety stock (${fmtPct(e.service_level, 0)} service level)`} v={`+ ${fmtNum(e.safety_stock)}`} />
            <Line k="Target stock level" v={fmtNum(e.order_up_to)} strong />
            <Line k={`On hand${e.stock.on_order ? " + on order" : ""} (as of ${fmtDate(e.stock.snapshot_date, { year: false })})`} v={`− ${fmtNum(e.stock.position)}`} />
            <Line k={pack > 1 ? `Shortfall, rounded up to cases of ${pack}` : "Shortfall"} v={fmtNum(rec.recommended_quantity)} strong />
          </dl>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs text-slate-500">
            <dt>Lead time source</dt>
            <dd className="text-right text-slate-700">{e.lead_time.source === "supplier" ? e.lead_time.supplier ?? "Supplier" : "Workspace default"}</dd>
            <dt>Backtest error (this series)</dt>
            <dd className="num text-right text-slate-700">{fmtPct(e.backtest_wape)}</dd>
            <dt>Revenue at risk if not ordered</dt>
            <dd className="num text-right text-slate-700">{fmtMoney(rec.revenue_at_risk)}</dd>
          </dl>
        </section>

        {e.stock.stale && (
          <Notice tone="warning">Stock figures are {e.stock.stale_days} days old. Upload a fresh stock snapshot for accurate orders.</Notice>
        )}
      </div>
    </Drawer>
  );
}

function Figure({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="num mt-1 text-xl font-semibold text-slate-900">{value}</div>
      <div className="mt-0.5 truncate text-xs text-slate-500">{sub}</div>
    </div>
  );
}

function Line({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-3 py-2">
      <dt className="text-slate-600">{k}</dt>
      <dd className={strong ? "num whitespace-nowrap font-semibold text-slate-900" : "num whitespace-nowrap text-slate-700"}>{v}</dd>
    </div>
  );
}
