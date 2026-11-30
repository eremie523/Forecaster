import { z } from "zod";

// Bun auto-loads .env; docker-compose injects the same vars via env_file.
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(1),
  JWT_ALGORITHM: z.enum(["HS256", "HS384", "HS512"]).default("HS256"),
  JWT_EXPIRE_MINUTES: z.coerce.number().int().positive().default(60),
  UPLOAD_DIR: z.string().default("/tmp/foresight-uploads"),
  ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(8000),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  // node-cron expression for the nightly forecast run (UTC).
  FORECAST_CRON: z.string().default("0 2 * * *"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:\n" + z.prettifyError(parsed.error));
  process.exit(1);
}

const env = parsed.data;

const corsOrigins = env.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean);

export const settings = {
  databaseUrl: env.DATABASE_URL,
  jwtSecret: env.JWT_SECRET,
  jwtAlgorithm: env.JWT_ALGORITHM,
  jwtExpireMinutes: env.JWT_EXPIRE_MINUTES,
  uploadDir: env.UPLOAD_DIR,
  env: env.ENV,
  port: env.PORT,
  corsOrigins,
  forecastCron: env.FORECAST_CRON,
} as const;
