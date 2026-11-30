/**
 * Builds the reorder list (FR-080-089) for one forecast run: for every
 * product-location with a forecast and a stock snapshot, run the
 * replenishment maths and store a recommendation with its FR-075 explanation.
 *
 * Re-running replaces the tenant's undecided ('pending') recommendations --
 * they're marked 'superseded', never deleted, so the history of what was
 * suggested stays auditable. Approved / edited / dismissed lines are untouched.
 */

import { type TenantTx } from "../db";
import { daysBetween } from "../lib/dates";
import { computeReplenishment, type ReplenishmentResult } from "./replenishment";

const METHOD_LABELS: Record<string, string> = {
  lightgbm_quantile: "machine-learning model",
  baseline_seasonal_naive: "same period last year",
  baseline_moving_average: "recent 4-week average",
};

/** Snapshots older than this (vs. the forecast start) are flagged stale (FR-031). */
const STALE_STOCK_DAYS = 7;

interface SeriesForecastRow {
  product_id: string;
  location_id: string;
  method: string;
  first_date: Date;
  mean: number[];
  q10: number[];
  q90: number[];
}

interface StockRow {
  product_id: string;
  location_id: string;
  on_hand: number;
  on_order: number;
  snapshot_date: Date;
  recorded_at: Date;
}

export interface GenerateSummary {
  run_id: string;
  series_forecast: number;
  recommendations: number;
  no_order_needed: number;
  missing_stock: number;
  /** Skipped: someone approved/edited/dismissed this series since its stock was last updated. */
  already_decided: number;
  superseded: number;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function fmtDate(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

const fmt = (x: number) => (Math.abs(x) >= 10 ? Math.round(x).toString() : (Math.round(x * 10) / 10).toString());

export function explain(r: ReplenishmentResult, ctx: {
  leadTimeDays: number;
  reviewDays: number;
  serviceLevel: number;
  onHand: number;
  onOrder: number;
  casePack: number;
  today: string;
}): string {
  const parts = [
    `Expected to sell ${fmt(r.lead_time_demand)} (range ${fmt(r.lead_time_demand_range[0])}-${fmt(r.lead_time_demand_range[1])}) over the ${ctx.leadTimeDays}-day lead time.`,
    `You have ${ctx.onHand} on hand${ctx.onOrder ? ` + ${ctx.onOrder} on order` : ""}.`,
  ];
  if (r.recommended_quantity > 0) {
    const cases = ctx.casePack > 1 ? ` (${r.recommended_quantity / ctx.casePack} cases of ${ctx.casePack})` : "";
    parts.push(
      `To cover the lead time plus the ${ctx.reviewDays}-day review period at a ${Math.round(ctx.serviceLevel * 100)}% service level, ` +
        `stock should reach ${fmt(r.order_up_to)} (including ${fmt(r.safety_stock)} safety stock): ` +
        `order ${r.recommended_quantity}${cases}` +
        (r.order_by_date ? ` by ${fmtDate(r.order_by_date)}` : "") +
        (r.projected_stockout_date ? `, or you run out around ${fmtDate(r.projected_stockout_date)}.` : "."),
    );
    if (r.order_by_date && r.order_by_date < ctx.today) parts.push("This order is overdue.");
  } else if (r.projected_stockout_date) {
    parts.push(`No order needed yet; order by ${fmtDate(r.order_by_date!)} to avoid running out around ${fmtDate(r.projected_stockout_date)}.`);
  } else {
    parts.push("No order needed: current stock covers the forecast horizon.");
  }
  return parts.join(" ");
}

export async function generateRecommendations(tx: TenantTx, runId: string, tenantId: string, today: string): Promise<GenerateSummary> {
  const run = await tx.forecastRun.findUnique({ where: { id: runId }, select: { history_end_date: true, status: true } });
  if (!run?.history_end_date) throw new Error(`Run ${runId} has no forecasts yet (status ${run?.status ?? "missing"})`);
  const historyEnd = iso(run.history_end_date);

  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { default_lead_time_days: true, review_period_days: true, service_level: true, lead_time_cv: true },
  });

  // Raw SQL: one row per series with its forecast as arrays, instead of
  // shipping (and re-grouping) one ORM object per series-day.
  const forecasts = await tx.$queryRaw<SeriesForecastRow[]>`
    SELECT product_id::text, location_id::text, min(method) AS method, min(forecast_date) AS first_date,
           array_agg(mean::float8 ORDER BY forecast_date) AS mean,
           array_agg(q10::float8  ORDER BY forecast_date) AS q10,
           array_agg(q90::float8  ORDER BY forecast_date) AS q90
    FROM forecasts WHERE run_id = ${runId}::uuid
    GROUP BY product_id, location_id
  `;
  // Latest stock snapshot per series (DISTINCT ON has no ORM equivalent).
  const stock = await tx.$queryRaw<StockRow[]>`
    SELECT DISTINCT ON (product_id, location_id)
           product_id::text, location_id::text, on_hand, on_order, snapshot_date, created_at AS recorded_at
    FROM stock_snapshots
    ORDER BY product_id, location_id, snapshot_date DESC, created_at DESC
  `;
  const stockBy = new Map(stock.map((s) => [`${s.product_id}|${s.location_id}`, s]));

  // A decision (approve / edit / dismiss) holds until new stock data arrives:
  // re-suggesting an order the user just approved -- before the stock file
  // shows it as on order -- would double-order.
  const decided = await tx.$queryRaw<{ product_id: string; location_id: string; last: Date }[]>`
    SELECT product_id::text, location_id::text, max(decided_at) AS last
    FROM recommendations
    WHERE status IN ('approved', 'edited', 'dismissed') AND decided_at IS NOT NULL
    GROUP BY product_id, location_id
  `;
  const decidedBy = new Map(decided.map((d) => [`${d.product_id}|${d.location_id}`, d.last]));

  const products = new Map(
    (
      await tx.product.findMany({
        select: { id: true, case_pack_size: true, unit_price: true, unit_cost: true, supplier: { select: { name: true, lead_time_days: true } } },
      })
    ).map((p) => [p.id, p]),
  );
  const evaluations = new Map(
    (await tx.seriesEvaluation.findMany({ where: { run_id: runId } })).map((e) => [`${e.product_id}|${e.location_id}`, e]),
  );

  const serviceLevel = tenant.service_level.toNumber();
  const leadTimeCv = tenant.lead_time_cv.toNumber();
  const reviewDays = tenant.review_period_days;

  const rows = [];
  let noOrder = 0;
  let missingStock = 0;
  let alreadyDecided = 0;

  for (const f of forecasts) {
    const key = `${f.product_id}|${f.location_id}`;
    const s = stockBy.get(key);
    const product = products.get(f.product_id);
    if (!s || !product) {
      missingStock++;
      continue;
    }
    const lastDecision = decidedBy.get(key);
    if (lastDecision && lastDecision > s.recorded_at) {
      alreadyDecided++;
      continue;
    }

    // Stock is known as of its snapshot date; the forecast starts the day after
    // history ends. Project from whichever is later.
    const snapshot = iso(s.snapshot_date);
    const start = snapshot > historyEnd ? snapshot : historyEnd;
    const offset = daysBetween(historyEnd, start);
    const slice = (a: number[]) => a.slice(offset);

    const supplierLead = product.supplier?.lead_time_days;
    const leadTimeDays = supplierLead ?? tenant.default_lead_time_days;
    const unitPrice = product.unit_price?.toNumber() ?? product.unit_cost?.toNumber() ?? null;

    const r = computeReplenishment({
      forecast: { mean: slice(f.mean), q10: slice(f.q10), q90: slice(f.q90) },
      startDate: start,
      onHand: s.on_hand,
      onOrder: s.on_order,
      leadTimeDays,
      reviewDays,
      serviceLevel,
      leadTimeCv,
      casePack: product.case_pack_size,
      unitPrice,
    });

    if (r.recommended_quantity <= 0) {
      noOrder++;
      continue;
    }

    const ev = evaluations.get(key);
    // Backtest WAPE of the method actually used: MAE * points / total actual demand.
    const maeByMethod: Record<string, number | null> = ev
      ? { lightgbm_quantile: ev.mae_model, baseline_seasonal_naive: ev.mae_seasonal, baseline_moving_average: ev.mae_moving_avg }
      : {};
    const mae = maeByMethod[f.method] ?? null;
    const backtestWape = mae !== null && ev?.actual_total ? (mae * ev.eval_points) / ev.actual_total : null;
    const staleDays = daysBetween(snapshot, today);

    rows.push({
      tenant_id: tenantId,
      run_id: runId,
      product_id: f.product_id,
      location_id: f.location_id,
      safety_stock: r.safety_stock,
      reorder_point: r.order_up_to,
      recommended_quantity: r.recommended_quantity,
      projected_stockout_date: r.projected_stockout_date ? new Date(`${r.projected_stockout_date}T00:00:00Z`) : null,
      order_by_date: r.order_by_date ? new Date(`${r.order_by_date}T00:00:00Z`) : null,
      revenue_at_risk: r.revenue_at_risk,
      explanation: {
        summary: explain(r, { leadTimeDays, reviewDays, serviceLevel, onHand: s.on_hand, onOrder: s.on_order, casePack: product.case_pack_size, today }),
        method: f.method,
        method_label: METHOD_LABELS[f.method] ?? f.method,
        low_confidence: ev?.low_confidence ?? true,
        intermittent: ev?.intermittent ?? false,
        backtest_wape: backtestWape,
        band_coverage: ev?.coverage_80 ?? null,
        forecast: {
          start_date: start,
          lead_time_demand: r.lead_time_demand,
          lead_time_demand_range: r.lead_time_demand_range,
          protection_days: r.protection_days,
          protection_demand: r.protection_demand,
          truncated: r.truncated,
        },
        stock: {
          on_hand: s.on_hand,
          on_order: s.on_order,
          position: r.stock_position,
          snapshot_date: snapshot,
          stale: staleDays > STALE_STOCK_DAYS,
          stale_days: staleDays,
        },
        lead_time: {
          days: leadTimeDays,
          source: supplierLead != null ? "supplier" : "tenant_default",
          supplier: product.supplier?.name ?? null,
          cv: leadTimeCv,
        },
        review_period_days: reviewDays,
        service_level: serviceLevel,
        z: r.z,
        sigma: r.sigma,
        safety_stock: r.safety_stock,
        order_up_to: r.order_up_to,
        raw_need: r.raw_need,
        case_pack: product.case_pack_size,
        stockout_before_resupply: r.stockout_before_resupply,
        overdue: r.order_by_date !== null && r.order_by_date < today,
      },
    });
  }

  const superseded = await tx.recommendation.updateMany({ where: { status: "pending" }, data: { status: "superseded" } });
  if (rows.length) await tx.recommendation.createMany({ data: rows });

  return {
    run_id: runId,
    series_forecast: forecasts.length,
    recommendations: rows.length,
    no_order_needed: noOrder,
    missing_stock: missingStock,
    already_decided: alreadyDecided,
    superseded: superseded.count,
  };
}

/** The newest run whose forecasts can be used for recommendations. */
export async function latestUsableRun(tx: TenantTx): Promise<{ id: string } | null> {
  return tx.forecastRun.findFirst({
    where: { status: { in: ["forecasted", "recommending", "completed"] }, history_end_date: { not: null } },
    orderBy: { created_at: "desc" },
    select: { id: true },
  });
}
