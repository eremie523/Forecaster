/**
 * Forecast runs (FR-050-053, FR-064, FR-070-074) and the per-SKU forecast
 * chart data (FR-111).
 *
 * POST /forecast-runs only queues a run: the Python ML worker (ml/) claims it,
 * trains, backtests and writes forecasts; the Bun worker then turns them into
 * recommendations. Clients poll GET /forecast-runs/:id for status.
 */

import { z } from "zod";

import { requireUser } from "../auth";
import { withTenant } from "../db";
import { handle, HttpError, json, parseOptionalJson, uuidParam, validate } from "../http";
import { latestUsableRun } from "../services/recommendations";

const IN_PROGRESS = ["pending", "running", "forecasted", "recommending"];

const runOut = {
  id: true,
  status: true,
  triggered_by: true,
  horizon_days: true,
  history_end_date: true,
  model_version: true,
  feature_set_version: true,
  attempts: true,
  error: true,
  metrics: true,
  created_at: true,
  started_at: true,
  completed_at: true,
} as const;

const RunCreate = z.object({ horizon_days: z.number().int().min(28).max(365).default(180) });

/** POST /forecast-runs -- queue a run (body optional). 409 if one is already in progress. */
export const createForecastRun = handle(async (req) => {
  const user = await requireUser(req);
  const body = await parseOptionalJson(req, RunCreate);
  const run = await withTenant(user.tenantId, async (tx) => {
    const active = await tx.forecastRun.findFirst({ where: { status: { in: IN_PROGRESS } }, select: { id: true, status: true } });
    if (active) throw new HttpError(409, `A forecast run is already in progress (id=${active.id}, status=${active.status})`);
    const sales = await tx.salesTransaction.count({ take: 1 });
    if (sales === 0) throw new HttpError(422, "No sales history yet -- import sales before running a forecast");
    return tx.forecastRun.create({
      data: { tenant_id: user.tenantId, triggered_by: "manual", horizon_days: body.horizon_days },
      select: runOut,
    });
  });
  return json(run, 202);
});

/** GET /forecast-runs -- most recent first. */
export const listForecastRuns = handle(async (req) => {
  const user = await requireUser(req);
  const runs = await withTenant(user.tenantId, (tx) =>
    tx.forecastRun.findMany({ select: runOut, orderBy: { created_at: "desc" }, take: 50 }),
  );
  return json(runs);
});

/** GET /forecast-runs/:run_id -- run status + metrics + per-series backtest results. */
export const getForecastRun = handle(async (req: Bun.BunRequest<"/forecast-runs/:run_id">) => {
  const user = await requireUser(req);
  const runId = validate(req.params.run_id, uuidParam, "path");
  const result = await withTenant(user.tenantId, async (tx) => {
    const run = await tx.forecastRun.findUnique({ where: { id: runId }, select: runOut });
    if (!run) throw new HttpError(404, "Forecast run not found");
    const evaluations = await tx.seriesEvaluation.findMany({
      where: { run_id: runId },
      select: {
        chosen_method: true, mae_model: true, mae_seasonal: true, mae_moving_avg: true, actual_total: true,
        eval_points: true, coverage_80: true, history_days: true, nonzero_share: true, intermittent: true,
        low_confidence: true,
        product: { select: { id: true, sku: true, name: true } },
        location: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ product: { sku: "asc" } }, { location: { code: "asc" } }],
    });
    return { ...run, evaluations };
  });
  return json(result);
});

const ChartQuery = z.object({
  product_id: z.uuid(),
  location_id: z.uuid(),
  run_id: z.uuid().optional(),
  history_days: z.coerce.number().int().min(7).max(1095).default(365),
});

/**
 * GET /forecasts?product_id=&location_id=[&run_id=][&history_days=365]
 * FR-111: one series' recent actuals (zero-filled daily) + forecast band.
 */
export const getSeriesForecast = handle(async (req) => {
  const user = await requireUser(req);
  const q = validate(Object.fromEntries(new URL(req.url).searchParams), ChartQuery, "query");
  const result = await withTenant(user.tenantId, async (tx) => {
    const run = q.run_id ? { id: q.run_id } : await latestUsableRun(tx);
    if (!run) throw new HttpError(404, "No forecast has been produced yet");
    const runRow = await tx.forecastRun.findUnique({ where: { id: run.id }, select: { id: true, history_end_date: true, created_at: true } });
    if (!runRow?.history_end_date) throw new HttpError(404, "That run has no forecasts");

    const forecast = await tx.forecast.findMany({
      where: { run_id: run.id, product_id: q.product_id, location_id: q.location_id },
      select: { forecast_date: true, method: true, q10: true, q50: true, q90: true, mean: true },
      orderBy: { forecast_date: "asc" },
    });
    if (forecast.length === 0) throw new HttpError(404, "No forecast for this product/location in that run");

    // Zero-filled daily actuals: generate_series + left join (no ORM equivalent).
    const history = await tx.$queryRaw<{ date: string; qty: number }[]>`
      SELECT to_char(d, 'YYYY-MM-DD') AS date, COALESCE(SUM(s.quantity), 0)::int AS qty
      FROM generate_series(${runRow.history_end_date}::date - ${q.history_days - 1}::int, ${runRow.history_end_date}::date, '1 day') AS d
      LEFT JOIN sales_transactions s
        ON s.transaction_date = d AND s.product_id = ${q.product_id}::uuid AND s.location_id = ${q.location_id}::uuid
      GROUP BY d ORDER BY d
    `;
    const evaluation = await tx.seriesEvaluation.findFirst({
      where: { run_id: run.id, product_id: q.product_id, location_id: q.location_id },
      select: { chosen_method: true, coverage_80: true, low_confidence: true, intermittent: true, mae_model: true, mae_seasonal: true, mae_moving_avg: true, actual_total: true, eval_points: true },
    });

    return {
      run_id: run.id,
      history_end_date: runRow.history_end_date.toISOString().slice(0, 10),
      method: forecast[0]!.method,
      evaluation,
      history,
      forecast: forecast.map((f) => ({ date: f.forecast_date.toISOString().slice(0, 10), q10: f.q10, q50: f.q50, q90: f.q90, mean: f.mean })),
    };
  });
  return json(result);
});
