import { defineConfig, env } from "prisma/config";

// Bun loads .env automatically, and docker-compose injects env vars directly,
// so there's no dotenv import here.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
