/**
 * Thin layer over node-cron that gives every scheduled job the guarantees
 * Celery used to: no overlapping runs, single execution across replicas, and
 * NFR-022's retry-with-backoff (max 3 attempts) before a permanent failure.
 */

import cron, { type ScheduledTask } from "node-cron";

import { prisma } from "../db";

export interface JobDefinition {
  /** Unique, stable name -- also the advisory-lock key. */
  name: string;
  /** node-cron expression, evaluated in UTC. */
  schedule: string;
  run: () => Promise<void>;
  /** Total attempts including the first (NFR-022: 3). */
  maxAttempts?: number;
  /** Don't log successful ticks (for frequent pollers; failures are always logged). */
  quiet?: boolean;
}

const BASE_BACKOFF_MS = 5_000;

/** Run `fn`, retrying with exponential backoff (5s, 10s, ...) on failure. */
export async function withRetry<T>(label: string, fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxAttempts) throw err;
      const delay = BASE_BACKOFF_MS * 2 ** (attempt - 1);
      console.warn(`[worker] ${label} failed (attempt ${attempt}/${maxAttempts}), retrying in ${delay}ms:`, err);
      await Bun.sleep(delay);
    }
  }
}

/**
 * Cluster-wide mutex via a Postgres advisory lock (raw SQL -- no ORM
 * equivalent). If two worker replicas fire the same cron tick, only one runs
 * the job; the other skips. The lock lives in a transaction held open for the
 * job's duration, on its own pooled connection.
 */
async function withAdvisoryLock(name: string, fn: () => Promise<void>): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      // Transaction-scoped lock: released automatically on commit/rollback, so a
      // crashed job can never leave it held.
      const [row] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${`foresight.job.${name}`})) AS locked
      `;
      if (!row?.locked) return false;
      await fn();
      return true;
    },
    // The lock-holding transaction must outlive the job itself.
    { timeout: 6 * 60 * 60_000, maxWait: 10_000 },
  );
}

export function scheduleJob(job: JobDefinition): ScheduledTask {
  let running = false; // in-process overlap guard

  const tick = async () => {
    if (running) {
      console.warn(`[worker] ${job.name}: previous run still in progress, skipping this tick`);
      return;
    }
    running = true;
    const started = performance.now();
    try {
      const ran = await withAdvisoryLock(job.name, () => withRetry(job.name, job.run, job.maxAttempts ?? 3));
      if (job.quiet) return;
      if (ran) console.log(`[worker] ${job.name}: done in ${Math.round(performance.now() - started)}ms`);
      else console.log(`[worker] ${job.name}: another worker holds the lock, skipped`);
    } catch (err) {
      console.error(`[worker] ${job.name}: permanently failed:`, err);
    } finally {
      running = false;
    }
  };

  const task = cron.schedule(job.schedule, tick, { name: job.name, timezone: "UTC" });
  console.log(`[worker] scheduled ${job.name} (${job.schedule} UTC)`);
  return task;
}
