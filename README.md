# FORESIGHT — MVP scaffold

Demand forecasting & inventory optimisation for seasonal durable goods distributors.
This is the MVP cut (see `docs/mvp-scope.md`), not the full v1.0 spec.

## Structure

```
backend/        TypeScript on Bun — native Bun.serve router (no framework), Prisma ORM
  prisma/
    schema.prisma         Data model (tenant, user, product, supplier, location, sales, stock, forecasts)
    migrations/           SQL migrations; RLS policies + app role are hand-written SQL in 0_init
  src/
    server.ts             Bun.serve route table
    routes/               One module per resource (auth, products, locations, imports, health)
    auth.ts               JWT (jose) + password hashing (Bun.password) + request guards
    db.ts                 Prisma client + withTenant() RLS transaction helper
    http.ts               JSON/validation/CORS/error plumbing
    services/             Import validation, CSV/XLSX parsing, baseline forecasting
    services/replenishment.ts   Safety stock / order-up-to / stockout maths (pure, unit-tested)
    worker/               node-cron: nightly forecast queueing + forecast -> recommendations
  tests/                  bun test
ml/             Python forecasting service (LightGBM quantile models) — see docs/forecasting.md
  foresight_ml/
    pipeline.py           Backtest -> calibration -> per-series champion -> final forecast
    features.py           Leak-free direct multi-horizon features
    worker.py             Claims queued runs from Postgres, writes forecasts back
    evaluate.py           Offline accuracy report on a folder of CSVs (no DB needed)
  tests/                  pytest (incl. the leakage test)
frontend/       React + TypeScript + Vite + Tailwind (skeleton)
data/synthetic/ Synthetic sales history generator + generated CSVs
docker-compose.yml   Postgres, backend, worker, ml, frontend for local dev
```

## Why RLS from day one

Tenant isolation (FR‑006) is a release-blocking gate in your own FR/NFR doc, and
retrofitting row-level security after data model decisions are baked in is far more
expensive than building on it from the first migration. Every table with tenant data
carries a `tenant_id`, RLS is enabled per table, and every request's queries run
inside `withTenant()`, which sets `app.current_tenant` and drops to the
unprivileged `foresight_app` role for that transaction — see `backend/src/db.ts`.
The role switch matters: Postgres superusers (like the docker-compose user)
bypass RLS entirely, `FORCE` or not.

## Getting started

Everything starts and bootstraps itself with Docker — no local Bun/Node
install, no manual `bun install` or `prisma migrate` step. Migrations run
automatically on `backend`'s startup via `backend/entrypoint.sh`, which every
service built from the backend image (`backend` and `worker`) shares; it
waits for Postgres to accept connections, generates the Prisma client and
applies migrations (only on the `backend` service, controlled by
`RUN_MIGRATIONS`, so `backend` and `worker` don't race each other), then execs
the service's actual command.

```bash
cp .env.example .env
docker compose up --build
```

That's the whole startup sequence: Postgres comes up first (with a
healthcheck gating everything else), `backend` waits for it, migrates, then
serves the API on `:8000`; `worker` and `ml` wait for `backend` to be healthy
(migrations applied) before starting; `frontend` serves on `:5173`.

### Running the backend outside Docker

```bash
cd backend
bun install
bunx prisma generate
bun run db:migrate      # prisma migrate deploy
bun run dev             # API with --watch
bun run worker:dev      # cron worker with --watch
bun test                # unit tests
bun run typecheck
```

Schema changes: edit `prisma/schema.prisma`, then `bunx prisma migrate dev --name <change>`.
Anything Prisma can't express (RLS policies, functions, grants) goes as raw SQL
in the generated migration file before applying it.

Rebuild after changing either `package.json`:

```bash
docker compose up --build
```

Tear down (add `-v` to also drop the Postgres volume and start clean):

```bash
docker compose down
```

### Running a script one-off (e.g. the synthetic data generator)

The generator doesn't need the running stack — it just writes CSVs:

```bash
python3 data/synthetic/generate_synthetic_data.py
```

Everything else that touches the database or queue should go through the
containers, e.g. to open a shell in the backend container:

```bash
docker compose exec backend bash
```

## Build order (matches docs/mvp-scope.md sequencing)

1. ✅ Tenant + auth + RLS + product/supplier/location/sales/stock tables
2. ✅ Import → validate → commit pipeline (sales history, master data, stock snapshots)
3. ✅ Baseline forecast (seasonal-naive + moving average)
4. ✅ LightGBM quantile model + weather (climatological normals) + Fourier seasonality, with per-series fallback to baseline
5. ✅ Safety stock → order-up-to → recommendation calculation + explanation object
6. ⬜ Recommendation list UI (approve/edit/dismiss) + portfolio dashboard + SKU detail view — API done, UI not built
7. ✅ Export (CSV) + one alert type (projected stockout) — API only
8. ⬜ Run the full loop against a real design-partner dataset (done on synthetic data; see docs/forecasting.md)

## Synthetic data

`data/synthetic/generate_synthetic_data.py` produces a sales history CSV plus master
data (products, suppliers, locations, stock snapshot) modelled on the PRD's target
categories (HVAC/heaters, garden/outdoor, hardware, sporting goods), with genuine
weather-driven seasonality, a couple of intermittent-demand SKUs, and one deliberate
stockout period — so the forecasting work (step 3–4 above) has something non-trivial
to chew on immediately instead of waiting for a design partner's real export.
# Forecaster
