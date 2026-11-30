#!/usr/bin/env sh
# Shared entrypoint for both the `backend` (API) and `worker` (cron) services --
# same image, different CMD. Bootstrapping lives here so `docker compose up` is
# the whole story: no manual "install / migrate / start" sequence.
set -eu

echo "[entrypoint] waiting for postgres..."
bun scripts/wait-for-db.ts
echo "[entrypoint] postgres is up."

# Only one service should race to generate the client and apply migrations.
# RUN_MIGRATIONS=true is set on the `backend` service in docker-compose.yml;
# `worker` waits for `backend` to be healthy before it starts.
if [ "${RUN_MIGRATIONS:-false}" = "true" ]; then
  # Regenerated at boot as well as at image build: in dev, ./backend is
  # bind-mounted over /app, so the build-time client may be shadowed.
  echo "[entrypoint] generating prisma client..."
  bunx prisma generate
  echo "[entrypoint] running database migrations..."
  bunx prisma migrate deploy
fi

echo "[entrypoint] starting: $*"
exec "$@"
