/**
 * Blocks until Postgres accepts connections (used by entrypoint.sh).
 * Uses Bun's built-in SQL client so it works before the Prisma client exists.
 */

import { SQL } from "bun";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("[wait-for-db] DATABASE_URL is not set");
  process.exit(1);
}

for (let attempt = 1; attempt <= 30; attempt++) {
  const sql = new SQL({ url, connectionTimeout: 2, max: 1 });
  try {
    await sql`SELECT 1`;
    await sql.close();
    process.exit(0);
  } catch (err) {
    console.log(`[wait-for-db]   not ready yet (${err instanceof Error ? err.message : err}); retrying...`);
    await sql.close().catch(() => {});
    await Bun.sleep(1000);
  }
}

console.error("[wait-for-db] postgres did not become ready in time");
process.exit(1);
