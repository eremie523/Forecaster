/**
 * Background worker process: scheduled jobs via node-cron. Runs as its own
 * container (same image as the API, different command) so long jobs never
 * compete with request handling. Model training is NOT here -- that's the
 * Python ML worker (ml/); this process queues its runs and consumes its output.
 */

import { settings } from "../config";
import { prisma } from "../db";
import { enqueueNightlyForecasts, processForecastedRuns } from "./jobs/forecast";
import { scheduleJob } from "./scheduler";

const tasks = [
  scheduleJob({
    name: "forecast.enqueue_nightly",
    schedule: settings.forecastCron,
    run: enqueueNightlyForecasts,
  }),
  scheduleJob({
    // Cheap when idle (one SQL call), and the claim function makes it safe to
    // run on several replicas at once.
    name: "recommendations.process_forecasted_runs",
    schedule: "*/15 * * * * *",
    run: processForecastedRuns,
    maxAttempts: 1, // the job tracks per-run attempts itself
    quiet: true,
  }),
];

console.log(`[worker] started with ${tasks.length} job(s)`);

async function shutdown(signal: string) {
  console.log(`[worker] ${signal} received, shutting down`);
  for (const t of tasks) await t.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
