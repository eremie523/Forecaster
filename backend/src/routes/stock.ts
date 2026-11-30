/**
 * FR-030/031: stock on hand. Import a snapshot file (sku, location_code,
 * on_hand, on_order, snapshot_date), read the latest position per series.
 *
 * Importing stock refreshes the reorder list immediately from the latest
 * forecast -- stock changes daily while forecasts change nightly, so there's
 * no reason to wait for the next run.
 */

import { z } from "zod";

import { requireUser } from "../auth";
import { withTenant } from "../db";
import { handle, json } from "../http";
import { parseIsoDate, todayIso } from "../lib/dates";
import { num, pick, readUploadedTable, rejectRows, type RowError, validateRows } from "../lib/upload";
import { generateRecommendations, latestUsableRun } from "../services/recommendations";

const StockRow = z.object({
  sku: z.string().min(1),
  location_code: z.string().min(1),
  on_hand: num.pipe(z.number().int().min(0)),
  on_order: num.pipe(z.number().int().min(0)).default(0),
  snapshot_date: z.string().refine((s) => parseIsoDate(s) !== null, "must be YYYY-MM-DD"),
});

/** POST /imports/stock-snapshots */
export const importStockSnapshots = handle(async (req) => {
  const user = await requireUser(req);
  const { rows } = await readUploadedTable(req);
  const today = todayIso();
  const parsed = validateRows(
    rows,
    (r) => {
      const d = pick(r, "snapshot_date", "date", "as_of");
      return {
        sku: pick(r, "sku", "product_sku", "item_code")?.toString(),
        location_code: pick(r, "location_code", "location", "store", "branch")?.toString(),
        on_hand: pick(r, "on_hand", "stock", "qty_on_hand"),
        on_order: pick(r, "on_order", "qty_on_order") ?? 0,
        snapshot_date: d === undefined ? today : String(d),
      };
    },
    StockRow.refine((r) => parseIsoDate(r.snapshot_date)! <= today, { message: "snapshot_date is in the future", path: ["snapshot_date"] }),
  );

  const result = await withTenant(
    user.tenantId,
    async (tx) => {
      const products = new Map((await tx.product.findMany({ select: { id: true, sku: true } })).map((p) => [p.sku, p.id]));
      const locations = new Map((await tx.location.findMany({ select: { id: true, code: true } })).map((l) => [l.code, l.id]));
      const errors: RowError[] = [];
      parsed.forEach((r, i) => {
        const e = [];
        if (!products.has(r.sku)) e.push(`unknown sku '${r.sku}'`);
        if (!locations.has(r.location_code)) e.push(`unknown location_code '${r.location_code}'`);
        if (e.length) errors.push({ row: i + 1, errors: e });
      });
      if (errors.length) rejectRows(errors, parsed.length);

      await tx.stockSnapshot.createMany({
        data: parsed.map((r) => ({
          tenant_id: user.tenantId,
          product_id: products.get(r.sku)!,
          location_id: locations.get(r.location_code)!,
          on_hand: r.on_hand,
          on_order: r.on_order,
          snapshot_date: new Date(`${parseIsoDate(r.snapshot_date)}T00:00:00Z`),
          source: "upload",
        })),
      });

      const run = await latestUsableRun(tx);
      const refreshed = run ? await generateRecommendations(tx, run.id, user.tenantId, today) : null;
      return { rows: parsed.length, recommendations_refreshed: refreshed };
    },
    { timeout: 120_000 },
  );
  return json({ entity: "stock_snapshots", ...result }, 201);
});

/** GET /stock -- latest snapshot per product-location. */
export const currentStock = handle(async (req) => {
  const user = await requireUser(req);
  const rows = await withTenant(user.tenantId, (tx) => tx.$queryRaw<unknown[]>`
    SELECT DISTINCT ON (s.product_id, s.location_id)
           s.product_id::text, p.sku, s.location_id::text, l.code AS location_code,
           s.on_hand, s.on_order, to_char(s.snapshot_date, 'YYYY-MM-DD') AS snapshot_date,
           (current_date - s.snapshot_date) > 7 AS stale
    FROM stock_snapshots s
    JOIN products p ON p.id = s.product_id
    JOIN locations l ON l.id = s.location_id
    ORDER BY s.product_id, s.location_id, s.snapshot_date DESC, s.created_at DESC
  `);
  return json(rows);
});
