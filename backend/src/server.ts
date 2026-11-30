/**
 * FORESIGHT API -- Bun's native HTTP server and router, no framework.
 */

import { settings } from "./config";
import { prisma } from "./db";
import { handle, HttpError, preflight } from "./http";
import { login, signup } from "./routes/auth";
import { health } from "./routes/health";
import { createForecastRun, getForecastRun, getSeriesForecast, listForecastRuns } from "./routes/forecasts";
import { commitImport, listImports, MAX_UPLOAD_BYTES, uploadSalesHistory } from "./routes/imports";
import { createLocation, listLocations } from "./routes/locations";
import { importLocations, importProducts, importSuppliers } from "./routes/masterData";
import { createProduct, listProducts } from "./routes/products";
import {
  approveRecommendation,
  dashboard,
  dismissRecommendation,
  editRecommendation,
  exportRecommendations,
  listAlerts,
  listRecommendations,
  refreshRecommendations,
} from "./routes/recommendations";
import { getSettings, updateSettings } from "./routes/settings";
import { currentStock, importStockSnapshots } from "./routes/stock";
import { createSupplier, listSuppliers } from "./routes/suppliers";

const notFound = handle(() => {
  throw new HttpError(404, "Not Found");
});

export const server = Bun.serve({
  port: settings.port,
  hostname: "0.0.0.0",
  // Leave headroom over the 200MB file cap for multipart framing, so oversized
  // files get the route's explicit 413 rather than a dropped connection.
  maxRequestBodySize: MAX_UPLOAD_BYTES + 5 * 1024 * 1024,

  routes: {
    "/health": { GET: health },

    "/auth/signup": { POST: signup, OPTIONS: preflight },
    "/auth/login": { POST: login, OPTIONS: preflight },

    "/settings": { GET: getSettings, PATCH: updateSettings, OPTIONS: preflight },

    // Master data
    "/suppliers": { GET: listSuppliers, POST: createSupplier, OPTIONS: preflight },
    "/products": { GET: listProducts, POST: createProduct, OPTIONS: preflight },
    "/locations": { GET: listLocations, POST: createLocation, OPTIONS: preflight },
    "/stock": { GET: currentStock, OPTIONS: preflight },

    // Imports
    "/imports": { GET: listImports, OPTIONS: preflight },
    "/imports/sales-history": { POST: uploadSalesHistory, OPTIONS: preflight },
    "/imports/:import_id/commit": { POST: commitImport, OPTIONS: preflight },
    "/imports/master-data/suppliers": { POST: importSuppliers, OPTIONS: preflight },
    "/imports/master-data/products": { POST: importProducts, OPTIONS: preflight },
    "/imports/master-data/locations": { POST: importLocations, OPTIONS: preflight },
    "/imports/stock-snapshots": { POST: importStockSnapshots, OPTIONS: preflight },

    // Forecasting
    "/forecast-runs": { GET: listForecastRuns, POST: createForecastRun, OPTIONS: preflight },
    "/forecast-runs/:run_id": { GET: getForecastRun, OPTIONS: preflight },
    "/forecasts": { GET: getSeriesForecast, OPTIONS: preflight },

    // Replenishment
    "/recommendations": { GET: listRecommendations, OPTIONS: preflight },
    "/recommendations/refresh": { POST: refreshRecommendations, OPTIONS: preflight },
    "/recommendations/export.csv": { GET: exportRecommendations, OPTIONS: preflight },
    "/recommendations/:rec_id/approve": { POST: approveRecommendation, OPTIONS: preflight },
    "/recommendations/:rec_id/dismiss": { POST: dismissRecommendation, OPTIONS: preflight },
    "/recommendations/:rec_id/quantity": { PATCH: editRecommendation, OPTIONS: preflight },
    "/alerts": { GET: listAlerts, OPTIONS: preflight },
    "/dashboard": { GET: dashboard, OPTIONS: preflight },
  },

  // Anything the route table didn't match (unknown path, or wrong method on a known one).
  fetch: notFound,

  error(err) {
    console.error("[http] unhandled error:", err);
    return Response.json({ detail: "Internal Server Error" }, { status: 500 });
  },
});

console.log(`[api] FORESIGHT API listening on http://${server.hostname}:${server.port} (${settings.env})`);

async function shutdown(signal: string) {
  console.log(`[api] ${signal} received, shutting down`);
  await server.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
