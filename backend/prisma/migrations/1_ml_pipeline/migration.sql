-- DropForeignKey
ALTER TABLE "forecasts" DROP CONSTRAINT "forecasts_run_id_fkey";

-- AlterTable
ALTER TABLE "forecast_runs" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "completed_at" TIMESTAMPTZ(6),
ADD COLUMN     "error" TEXT,
ADD COLUMN     "history_end_date" DATE,
ADD COLUMN     "horizon_days" INTEGER NOT NULL DEFAULT 180,
ADD COLUMN     "metrics" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "started_at" TIMESTAMPTZ(6),
ADD COLUMN     "triggered_by" VARCHAR(32) NOT NULL DEFAULT 'manual',
ALTER COLUMN "model_version" SET DEFAULT 'pending',
ALTER COLUMN "feature_set_version" SET DEFAULT 'pending';

-- AlterTable
ALTER TABLE "forecasts" ADD COLUMN     "mean" DECIMAL(12,3) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "recommendations" ADD COLUMN     "decided_at" TIMESTAMPTZ(6),
ADD COLUMN     "decided_by" UUID,
ADD COLUMN     "revenue_at_risk" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable (hand-edited: backfill before NOT NULL so existing suppliers survive)
ALTER TABLE "suppliers" ADD COLUMN     "code" VARCHAR(32);
UPDATE "suppliers" SET "code" = 'SUP-' || left("id"::text, 8) WHERE "code" IS NULL;
ALTER TABLE "suppliers" ALTER COLUMN "code" SET NOT NULL;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "default_lead_time_days" INTEGER NOT NULL DEFAULT 14,
ADD COLUMN     "lead_time_cv" DECIMAL(4,3) NOT NULL DEFAULT 0.25,
ADD COLUMN     "review_period_days" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "service_level" DECIMAL(4,3) NOT NULL DEFAULT 0.95;

-- CreateTable
CREATE TABLE "weather_normals" (
    "lat_key" DECIMAL(6,2) NOT NULL,
    "lon_key" DECIMAL(6,2) NOT NULL,
    "day_of_year" SMALLINT NOT NULL,
    "temp_mean_c" REAL NOT NULL,
    "temp_max_c" REAL NOT NULL,
    "temp_min_c" REAL NOT NULL,
    "precip_mm" REAL NOT NULL,
    "fetched_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "weather_normals_pkey" PRIMARY KEY ("lat_key","lon_key","day_of_year")
);

-- CreateTable
CREATE TABLE "series_evaluations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "chosen_method" VARCHAR(32) NOT NULL,
    "mae_model" DOUBLE PRECISION,
    "mae_seasonal" DOUBLE PRECISION,
    "mae_moving_avg" DOUBLE PRECISION,
    "actual_total" DOUBLE PRECISION,
    "eval_points" INTEGER NOT NULL DEFAULT 0,
    "coverage_80" DOUBLE PRECISION,
    "history_days" INTEGER NOT NULL,
    "nonzero_share" DOUBLE PRECISION NOT NULL,
    "intermittent" BOOLEAN NOT NULL DEFAULT false,
    "low_confidence" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "series_evaluations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_series_eval_run_series" ON "series_evaluations"("run_id", "product_id", "location_id");

-- CreateIndex
CREATE INDEX "ix_forecast_runs_status_available" ON "forecast_runs"("status", "available_at");

-- CreateIndex
CREATE INDEX "ix_forecasts_run_series_date" ON "forecasts"("run_id", "product_id", "location_id", "forecast_date");

-- CreateIndex
CREATE INDEX "ix_recommendations_tenant_status_due" ON "recommendations"("tenant_id", "status", "order_by_date");

-- CreateIndex
CREATE UNIQUE INDEX "uq_supplier_tenant_code" ON "suppliers"("tenant_id", "code");

-- AddForeignKey
ALTER TABLE "series_evaluations" ADD CONSTRAINT "series_evaluations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "series_evaluations" ADD CONSTRAINT "series_evaluations_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "forecast_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "series_evaluations" ADD CONSTRAINT "series_evaluations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "series_evaluations" ADD CONSTRAINT "series_evaluations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "forecast_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- =============================================================================
-- Hand-written below this line: things Prisma's schema language can't express.
-- =============================================================================

-- --- RLS for the new tenant-scoped table --------------------------------------
-- Same policy as every table in 0_init. (weather_normals is deliberately left
-- without RLS: it's a public-weather cache, not tenant data.)
ALTER TABLE series_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE series_evaluations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON series_evaluations
    USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

-- --- Job claiming --------------------------------------------------------------
-- forecast_runs doubles as the job queue between the Bun API/cron (producers),
-- the Python ML worker and the Bun recommendation worker (consumers). A worker
-- doesn't know which tenant's run is next, and RLS correctly hides every
-- tenant's runs from a connection with no tenant set -- so, exactly like
-- auth_find_user_by_email, claiming goes through one narrow SECURITY DEFINER
-- function. It returns the claimed run's id and tenant; the worker then does
-- all real work inside a normal tenant-scoped transaction.
--
-- Semantics:
--   * Only two transitions are claimable: pending -> running (ML worker) and
--     forecasted -> recommending (Bun worker).
--   * FOR UPDATE SKIP LOCKED: concurrent workers never get the same run.
--   * Lease: a claim pushes available_at forward by p_lease. A run left in the
--     in-progress state past its lease (worker crashed/killed) is claimable
--     again, so nothing gets stuck in "running" forever.
--   * attempts counts claims; the worker gives up and marks the run failed
--     once it exceeds the max (NFR-022).
CREATE FUNCTION claim_forecast_run(p_from_status text, p_to_status text, p_lease interval)
RETURNS TABLE (id uuid, tenant_id uuid, horizon_days int, attempts int)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    UPDATE forecast_runs r
    SET status       = p_to_status,
        attempts     = r.attempts + 1,
        available_at = now() + p_lease,
        started_at   = COALESCE(r.started_at, now())
    FROM (
        SELECT fr.id
        FROM forecast_runs fr
        WHERE (p_from_status, p_to_status) IN (('pending', 'running'), ('forecasted', 'recommending'))
          AND fr.status IN (p_from_status, p_to_status)   -- to_status = an expired lease
          AND fr.available_at <= now()
        ORDER BY fr.available_at, fr.created_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED
    ) claimed
    WHERE r.id = claimed.id
    RETURNING r.id, r.tenant_id, r.horizon_days, r.attempts
$$;

REVOKE ALL ON FUNCTION claim_forecast_run(text, text, interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_forecast_run(text, text, interval) TO CURRENT_USER;
