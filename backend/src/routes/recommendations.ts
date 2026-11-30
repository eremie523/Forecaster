/**
 * The reorder list (FR-080-089), decisions on it (approve / edit / dismiss),
 * CSV export (FR-094), the projected-stockout alert (MVP's one alert type),
 * and the portfolio dashboard (FR-110).
 */

import { z } from "zod";

import { requireUser } from "../auth";
import { withTenant } from "../db";
import { handle, HttpError, json, parseJson, uuidParam, validate } from "../http";
import { todayIso } from "../lib/dates";
import { generateRecommendations, latestUsableRun } from "../services/recommendations";

/** Request with the :rec_id path param (shared by the approve/dismiss/quantity routes). */
type RecRequest = Request & { params: { rec_id: string } };

const STATUSES = ["pending", "approved", "edited", "dismissed", "superseded"] as const;
const DECIDABLE = ["pending", "approved", "edited", "dismissed"];

const recOut = {
  id: true,
  run_id: true,
  status: true,
  recommended_quantity: true,
  approved_quantity: true,
  safety_stock: true,
  reorder_point: true,
  projected_stockout_date: true,
  order_by_date: true,
  revenue_at_risk: true,
  explanation: true,
  decided_at: true,
  created_at: true,
  product: { select: { id: true, sku: true, name: true, category: true, case_pack_size: true, unit_cost: true, supplier: { select: { code: true, name: true } } } },
  location: { select: { id: true, code: true, name: true } },
} as const;

const ListQuery = z.object({
  status: z
    .string()
    .default("pending,approved,edited")
    .transform((s) => s.split(",").map((x) => x.trim()))
    .pipe(z.array(z.enum(STATUSES))),
});

/**
 * GET /recommendations?status=pending,approved,edited
 * Ranked: soonest order-by date first (overdue at the top), then revenue at risk.
 */
export const listRecommendations = handle(async (req) => {
  const user = await requireUser(req);
  const q = validate(Object.fromEntries(new URL(req.url).searchParams), ListQuery, "query");
  const recs = await withTenant(user.tenantId, (tx) =>
    tx.recommendation.findMany({
      where: { status: { in: q.status } },
      select: recOut,
      orderBy: [{ order_by_date: { sort: "asc", nulls: "last" } }, { revenue_at_risk: "desc" }],
    }),
  );
  return json(recs.map((r, i) => ({ rank: i + 1, ...r })));
});

async function decide(req: RecRequest, action: "approve" | "dismiss" | "edit", quantity?: number) {
  const user = await requireUser(req);
  const id = validate(req.params.rec_id, uuidParam, "path");
  return withTenant(user.tenantId, async (tx) => {
    const rec = await tx.recommendation.findUnique({ where: { id }, select: { status: true, recommended_quantity: true } });
    if (!rec) throw new HttpError(404, "Recommendation not found");
    if (!DECIDABLE.includes(rec.status)) {
      throw new HttpError(409, `Recommendation is '${rec.status}' -- a newer run replaced it; decide on the current list instead`);
    }
    const data =
      action === "approve"
        ? { status: "approved", approved_quantity: rec.recommended_quantity }
        : action === "dismiss"
          ? { status: "dismissed", approved_quantity: null }
          : { status: quantity === rec.recommended_quantity ? "approved" : "edited", approved_quantity: quantity! };
    return tx.recommendation.update({ where: { id }, data: { ...data, decided_at: new Date(), decided_by: user.userId }, select: recOut });
  });
}

const EditBody = z.object({ approved_quantity: z.number().int().min(0).max(10_000_000) });

/** POST /recommendations/:rec_id/approve | /dismiss, PATCH /recommendations/:rec_id/quantity */
export const approveRecommendation = handle(async (req: RecRequest) =>
  json(await decide(req, "approve")),
);
export const dismissRecommendation = handle(async (req: RecRequest) =>
  json(await decide(req, "dismiss")),
);
export const editRecommendation = handle(async (req: RecRequest) => {
  const body = await parseJson(req, EditBody);
  return json(await decide(req, "edit", body.approved_quantity));
});

/** POST /recommendations/refresh -- recompute from the latest forecast and current stock. */
export const refreshRecommendations = handle(async (req) => {
  const user = await requireUser(req);
  const summary = await withTenant(
    user.tenantId,
    async (tx) => {
      const run = await latestUsableRun(tx);
      if (!run) throw new HttpError(409, "No forecast yet -- run a forecast first");
      return generateRecommendations(tx, run.id, user.tenantId, todayIso());
    },
    { timeout: 120_000 },
  );
  return json(summary);
});

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  // Quote, and neutralize spreadsheet formula injection (=, +, -, @ at the start).
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** GET /recommendations/export.csv -- FR-094: the approved order list. */
export const exportRecommendations = handle(async (req) => {
  const user = await requireUser(req);
  const recs = await withTenant(user.tenantId, (tx) =>
    tx.recommendation.findMany({
      where: { status: { in: ["approved", "edited"] } },
      select: recOut,
      orderBy: [{ product: { supplier: { code: "asc" } } }, { order_by_date: "asc" }],
    }),
  );
  const header = ["supplier_code", "supplier_name", "sku", "product_name", "location_code", "location_name", "order_quantity", "recommended_quantity", "case_pack", "unit_cost", "line_cost", "order_by_date", "projected_stockout_date", "status"];
  const lines = recs.map((r) => {
    const qty = r.approved_quantity ?? r.recommended_quantity;
    const cost = r.product.unit_cost?.toNumber() ?? null;
    return [
      r.product.supplier?.code, r.product.supplier?.name, r.product.sku, r.product.name, r.location.code, r.location.name,
      qty, r.recommended_quantity, r.product.case_pack_size, cost, cost === null ? null : Math.round(cost * qty * 100) / 100,
      r.order_by_date?.toISOString().slice(0, 10), r.projected_stockout_date?.toISOString().slice(0, 10), r.status,
    ].map(csvCell).join(",");
  });
  return new Response([header.join(","), ...lines].join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="purchase-orders-${todayIso()}.csv"`,
    },
  });
});

/**
 * GET /alerts -- the MVP's single alert type: projected stockout before an
 * order placed today could arrive (in-app only, no digests or snoozing).
 */
export const listAlerts = handle(async (req) => {
  const user = await requireUser(req);
  const recs = await withTenant(user.tenantId, (tx) =>
    tx.recommendation.findMany({
      where: { status: "pending", explanation: { path: ["stockout_before_resupply"], equals: true } },
      select: recOut,
      orderBy: [{ projected_stockout_date: "asc" }],
    }),
  );
  return json(
    recs.map((r) => ({
      type: "projected_stockout",
      severity: (r.explanation as { overdue?: boolean }).overdue ? "critical" : "warning",
      message: `${r.product.name} (${r.product.sku}) at ${r.location.name} is projected to run out around ` +
        `${r.projected_stockout_date?.toISOString().slice(0, 10)}, before a new order could arrive.`,
      recommendation: r,
    })),
  );
});

/** GET /dashboard -- FR-110 portfolio summary. */
export const dashboard = handle(async (req) => {
  const user = await requireUser(req);
  const result = await withTenant(user.tenantId, async (tx) => {
    const [latestRun, lastCompleted, counts, openRecs] = await Promise.all([
      tx.forecastRun.findFirst({ orderBy: { created_at: "desc" }, select: { id: true, status: true, created_at: true, error: true } }),
      tx.forecastRun.findFirst({
        where: { status: { in: ["forecasted", "recommending", "completed"] } },
        orderBy: { created_at: "desc" },
        select: { id: true, history_end_date: true, completed_at: true, model_version: true, metrics: true },
      }),
      tx.$queryRaw<{ products: number; locations: number; series: number }[]>`
        SELECT (SELECT count(*) FROM products)::int AS products,
               (SELECT count(*) FROM locations)::int AS locations,
               (SELECT count(DISTINCT (product_id, location_id)) FROM sales_transactions)::int AS series
      `,
      tx.recommendation.findMany({
        where: { status: "pending" },
        select: { recommended_quantity: true, revenue_at_risk: true, explanation: true, product: { select: { unit_cost: true } } },
      }),
    ]);
    const m = (lastCompleted?.metrics ?? {}) as Record<string, unknown>;
    const exp = (r: (typeof openRecs)[number]) => r.explanation as { stockout_before_resupply?: boolean; overdue?: boolean; low_confidence?: boolean };
    return {
      catalog: counts[0],
      latest_run: latestRun,
      forecast: lastCompleted && {
        run_id: lastCompleted.id,
        history_end_date: lastCompleted.history_end_date?.toISOString().slice(0, 10),
        model_version: lastCompleted.model_version,
        // FR-073/074: the accuracy numbers, honest (holdout) one first.
        accuracy: {
          wape_holdout: m.wape_selected_holdout ?? null,
          wape_in_sample: m.wape_selected_in_sample ?? null,
          wape_by_method: m.wape ?? null,
          improvement_vs_seasonal_naive_pct: m.improvement_vs_seasonal_naive_pct ?? null,
          band_coverage: m.coverage_80 ?? null,
          chosen_counts: m.chosen_counts ?? null,
          low_confidence_series: m.low_confidence_series ?? null,
        },
      },
      reorder: {
        open_lines: openRecs.length,
        units: openRecs.reduce((a, r) => a + r.recommended_quantity, 0),
        order_value: Math.round(openRecs.reduce((a, r) => a + r.recommended_quantity * (r.product.unit_cost?.toNumber() ?? 0), 0) * 100) / 100,
        revenue_at_risk: Math.round(openRecs.reduce((a, r) => a + r.revenue_at_risk.toNumber(), 0) * 100) / 100,
        stockout_alerts: openRecs.filter((r) => exp(r).stockout_before_resupply).length,
        overdue: openRecs.filter((r) => exp(r).overdue).length,
        low_confidence: openRecs.filter((r) => exp(r).low_confidence).length,
      },
    };
  });
  return json(result);
});
