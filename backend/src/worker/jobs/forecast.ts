/**
 * Producer + consumer jobs around the forecast pipeline:
 *
 *   enqueueNightlyForecasts  (cron, nightly)   one pending run per tenant with
 *                                              sales history, unless one is
 *                                              already in progress
 *   processForecastedRuns    (cron, every 15s) claim runs the Python ML worker
 *                                              finished ('forecasted') and turn
 *                                              them into recommendations
 *
 * The training itself happens in the Python service (ml/); Postgres is the
 * only link between the two -- see the ForecastRun model.
 */

import { prisma, withTenant } from "../../db";
import { todayIso } from "../../lib/dates";
import { generateRecommendations } from "../../services/recommendations";

const IN_PROGRESS = ["pending", "running", "forecasted", "recommending"];
const RECOMMEND_LEASE = "10 minutes";
const MAX_ATTEMPTS = 3;

export async function enqueueNightlyForecasts(): Promise<void> {
  // `tenants` has no RLS (it's the boundary), so the unscoped client is correct here.
  const tenants = await prisma.tenant.findMany({ select: { id: true } });
  let queued = 0;
  for (const { id } of tenants) {
    const created = await withTenant(id, async (tx) => {
      if (await tx.forecastRun.findFirst({ where: { status: { in: IN_PROGRESS } }, select: { id: true } })) return false;
      if ((await tx.salesTransaction.count({ take: 1 })) === 0) return false;
      await tx.forecastRun.create({ data: { tenant_id: id, triggered_by: "schedule" } });
      return true;
    });
    if (created) queued++;
  }
  console.log(`[worker] forecast.enqueue: queued ${queued} run(s) across ${tenants.length} tenant(s)`);
}

interface Claimed {
  id: string;
  tenant_id: string;
  attempts: number;
}

/** Drains every 'forecasted' run currently claimable. */
export async function processForecastedRuns(): Promise<void> {
  for (;;) {
    // Claiming crosses tenants, so it goes through the SECURITY DEFINER function.
    const [run] = await prisma.$queryRaw<Claimed[]>`
      SELECT id::text, tenant_id::text, attempts
      FROM claim_forecast_run('forecasted', 'recommending', ${RECOMMEND_LEASE}::interval)
    `;
    if (!run) return;

    try {
      const summary = await withTenant(
        run.tenant_id,
        async (tx) => {
          const s = await generateRecommendations(tx, run.id, run.tenant_id, todayIso());
          await tx.forecastRun.update({
            where: { id: run.id },
            data: { status: "completed", completed_at: new Date(), error: null },
          });
          return s;
        },
        { timeout: 5 * 60_000 },
      );
      console.log(`[worker] recommendations: run ${run.id} ->`, summary);
    } catch (err) {
      const giveUp = run.attempts >= MAX_ATTEMPTS;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[worker] recommendations: run ${run.id} failed (attempt ${run.attempts}):`, err);
      // Back to 'forecasted' with backoff (the forecasts are still good), or give up.
      await withTenant(run.tenant_id, (tx) =>
        tx.forecastRun.update({
          where: { id: run.id },
          data: giveUp
            ? { status: "failed", error: `recommendations: ${message}`.slice(0, 4000), completed_at: new Date() }
            : { status: "forecasted", error: `recommendations: ${message}`.slice(0, 4000), available_at: new Date(Date.now() + 2 ** run.attempts * 60_000) },
        }),
      );
    }
  }
}
