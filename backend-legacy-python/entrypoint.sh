#!/usr/bin/env bash
# Shared entrypoint for both the `backend` (API) and `worker` (Celery) services --
# same image, different CMD. Bootstrapping lives here so neither service, nor
# whoever runs this, has to remember a manual "pip install / alembic upgrade /
# uvicorn" sequence: `docker compose up` is the whole story.
set -euo pipefail

echo "[entrypoint] waiting for postgres..."
python - <<'PYEOF'
import sys
import time

import psycopg

from app.config import settings

dsn = settings.database_url.replace("postgresql+psycopg://", "postgresql://")

for attempt in range(30):
    try:
        psycopg.connect(dsn, connect_timeout=2).close()
        break
    except Exception as exc:  # noqa: BLE001 -- deliberately broad, this is a retry loop
        print(f"[entrypoint]   not ready yet ({exc}); retrying...")
        time.sleep(1)
else:
    print("[entrypoint] postgres did not become ready in time", file=sys.stderr)
    sys.exit(1)
PYEOF
echo "[entrypoint] postgres is up."

# Only one service should race to apply migrations. RUN_MIGRATIONS=true is
# set on the `backend` service in docker-compose.yml; `worker` just waits.
if [ "${RUN_MIGRATIONS:-false}" = "true" ]; then
  echo "[entrypoint] running database migrations..."
  alembic upgrade head
fi

echo "[entrypoint] starting: $*"
exec "$@"
