/**
 * Prisma client and the row-level-security tenant context.
 *
 * Tenant isolation (FR-006, NFR-040/041/042) is enforced at the Postgres layer,
 * not by remembering a `where: { tenant_id }` on every query. Every
 * tenant-scoped table has RLS forced with a policy like:
 *
 *     USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
 *
 * `withTenant` opens a transaction, sets that variable for the transaction
 * only, and drops to the unprivileged `foresight_app` role so the policies bind
 * even when the connection user is a superuser. A query that runs without it
 * either sees nothing (non-superuser) or isn't tenant data at all -- route
 * handlers only ever receive the scoped `tx`, so there's no code path where a
 * handler can pick the wrong tenant.
 */

import { PrismaPg } from "@prisma/adapter-pg";

import { settings } from "./config";
import { Prisma, PrismaClient } from "./generated/prisma/client";

export { Prisma };

const adapter = new PrismaPg({ connectionString: settings.databaseUrl });

/**
 * Unscoped client. Only for things that are legitimately not tenant data:
 * the `tenants` table itself, the pre-auth user lookup, health checks, and the
 * worker's tenant enumeration. Everything else goes through `withTenant`.
 */
export const prisma = new PrismaClient({ adapter });

export type TenantTx = Prisma.TransactionClient;

export interface TenantTxOptions {
  /** Interactive-transaction timeout in ms. Prisma's default (5s) is too short for bulk imports. */
  timeout?: number;
}

/** Sets the RLS tenant context and role on an already-open transaction. */
export async function applyTenantContext(tx: TenantTx, tenantId: string): Promise<void> {
  // set_config(..., true) == SET LOCAL, but parameterizable.
  await tx.$executeRaw`SELECT set_config('app.current_tenant', ${tenantId}, true)`;
  await tx.$executeRaw`SET LOCAL ROLE foresight_app`;
}

/**
 * Runs `fn` inside one transaction scoped to `tenantId`. Commits if `fn`
 * resolves, rolls back if it throws -- so a handler's writes are atomic by
 * default (FR-024 / NFR-023 for imports).
 */
export function withTenant<T>(
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
  opts: TenantTxOptions = {},
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await applyTenantContext(tx, tenantId);
      return fn(tx);
    },
    { timeout: opts.timeout ?? 15_000, maxWait: 5_000 },
  );
}

/** The tenant id the current transaction is scoped to, read back from Postgres. */
export async function currentTenantId(tx: TenantTx): Promise<string> {
  const rows = await tx.$queryRaw<{ tid: string }[]>`
    SELECT current_setting('app.current_tenant')::uuid::text AS tid
  `;
  return rows[0]!.tid;
}
