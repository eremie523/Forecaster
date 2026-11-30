/**
 * Bulk master-data import: suppliers, products, locations from CSV/XLSX.
 * Upserts by natural key (supplier code / SKU / location code), so the same
 * file can be re-uploaded after edits. Whole-file semantics: any invalid row
 * -> nothing written, every problem reported.
 *
 * Expected columns (header case/spacing doesn't matter):
 *   suppliers:  supplier_code (or code), name, lead_time_days
 *   products:   sku, name, category, supplier_code, unit_cost, unit_price, case_pack_size
 *   locations:  location_code (or code), name, latitude, longitude
 *
 * Load order matters for products -> suppliers: import suppliers first.
 */

import { z } from "zod";

import { requireUser } from "../auth";
import { withTenant } from "../db";
import { handle, json } from "../http";
import { num, pick, readUploadedTable, rejectRows, type RowError, validateRows } from "../lib/upload";

const IMPORT_TIMEOUT_MS = 120_000;

const SupplierRow = z.object({
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(255),
  lead_time_days: num.pipe(z.number().int().min(0).max(365)).optional(),
});

const ProductRow = z.object({
  sku: z.string().min(1).max(64),
  name: z.string().min(1).max(255),
  category: z.string().max(120).optional(),
  supplier_code: z.string().max(32).optional(),
  unit_cost: num.pipe(z.number().nonnegative()).optional(),
  unit_price: num.pipe(z.number().nonnegative()).optional(),
  case_pack_size: num.pipe(z.number().int().positive()).optional(),
});

const LocationRow = z.object({
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(255),
  latitude: num.pipe(z.number().min(-90).max(90)).optional(),
  longitude: num.pipe(z.number().min(-180).max(180)).optional(),
});

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));

/** Same key twice in one file is almost always a mistake -- reject rather than last-one-wins. */
function checkDuplicates(keys: string[], label: string): void {
  const seen = new Map<string, number>();
  const errors: RowError[] = [];
  keys.forEach((k, i) => {
    if (seen.has(k)) errors.push({ row: i + 1, errors: [`duplicate ${label} '${k}' (first seen on row ${seen.get(k)})`] });
    else seen.set(k, i + 1);
  });
  if (errors.length) rejectRows(errors, keys.length);
}

/** POST /imports/master-data/suppliers */
export const importSuppliers = handle(async (req) => {
  const user = await requireUser(req);
  const { rows } = await readUploadedTable(req);
  const parsed = validateRows(
    rows,
    (r) => ({ code: str(pick(r, "supplier_code", "code")), name: str(pick(r, "name", "supplier_name")), lead_time_days: pick(r, "lead_time_days", "lead_time") }),
    SupplierRow,
  );
  checkDuplicates(parsed.map((p) => p.code), "supplier_code");

  const result = await withTenant(
    user.tenantId,
    async (tx) => {
      let created = 0;
      for (const s of parsed) {
        const existing = await tx.supplier.findFirst({ where: { code: s.code }, select: { id: true } });
        const data = { name: s.name, lead_time_days: s.lead_time_days ?? null };
        if (existing) await tx.supplier.update({ where: { id: existing.id }, data });
        else {
          await tx.supplier.create({ data: { tenant_id: user.tenantId, code: s.code, ...data } });
          created++;
        }
      }
      return { created, updated: parsed.length - created };
    },
    { timeout: IMPORT_TIMEOUT_MS },
  );
  return json({ entity: "suppliers", rows: parsed.length, ...result });
});

/** POST /imports/master-data/products */
export const importProducts = handle(async (req) => {
  const user = await requireUser(req);
  const { rows } = await readUploadedTable(req);
  const parsed = validateRows(
    rows,
    (r) => ({
      sku: str(pick(r, "sku", "product_sku", "item_code")),
      name: str(pick(r, "name", "product_name")),
      category: str(pick(r, "category")),
      supplier_code: str(pick(r, "supplier_code", "supplier")),
      unit_cost: pick(r, "unit_cost", "cost"),
      unit_price: pick(r, "unit_price", "price"),
      case_pack_size: pick(r, "case_pack_size", "case_pack", "pack_size"),
    }),
    ProductRow,
  );
  checkDuplicates(parsed.map((p) => p.sku), "sku");

  const result = await withTenant(
    user.tenantId,
    async (tx) => {
      const suppliers = new Map((await tx.supplier.findMany({ select: { id: true, code: true } })).map((s) => [s.code, s.id]));
      const unknown: RowError[] = [];
      parsed.forEach((p, i) => {
        if (p.supplier_code && !suppliers.has(p.supplier_code)) {
          unknown.push({ row: i + 1, errors: [`unknown supplier_code '${p.supplier_code}' -- import suppliers first`] });
        }
      });
      if (unknown.length) rejectRows(unknown, parsed.length);

      let created = 0;
      for (const p of parsed) {
        const data = {
          name: p.name,
          category: p.category ?? null,
          supplier_id: p.supplier_code ? suppliers.get(p.supplier_code)! : null,
          unit_cost: p.unit_cost ?? null,
          unit_price: p.unit_price ?? null,
          case_pack_size: p.case_pack_size ?? 1,
        };
        const existing = await tx.product.findFirst({ where: { sku: p.sku }, select: { id: true } });
        if (existing) await tx.product.update({ where: { id: existing.id }, data });
        else {
          await tx.product.create({ data: { tenant_id: user.tenantId, sku: p.sku, ...data } });
          created++;
        }
      }
      return { created, updated: parsed.length - created };
    },
    { timeout: IMPORT_TIMEOUT_MS },
  );
  return json({ entity: "products", rows: parsed.length, ...result });
});

/** POST /imports/master-data/locations */
export const importLocations = handle(async (req) => {
  const user = await requireUser(req);
  const { rows } = await readUploadedTable(req);
  const parsed = validateRows(
    rows,
    (r) => ({
      code: str(pick(r, "location_code", "code", "store", "branch")),
      name: str(pick(r, "name", "location_name")),
      latitude: pick(r, "latitude", "lat"),
      longitude: pick(r, "longitude", "lon", "lng"),
    }),
    LocationRow,
  );
  checkDuplicates(parsed.map((p) => p.code), "location_code");

  const result = await withTenant(
    user.tenantId,
    async (tx) => {
      let created = 0;
      for (const l of parsed) {
        const data = { name: l.name, latitude: l.latitude ?? null, longitude: l.longitude ?? null };
        const existing = await tx.location.findFirst({ where: { code: l.code }, select: { id: true } });
        if (existing) await tx.location.update({ where: { id: existing.id }, data });
        else {
          await tx.location.create({ data: { tenant_id: user.tenantId, code: l.code, ...data } });
          created++;
        }
      }
      return { created, updated: parsed.length - created };
    },
    { timeout: IMPORT_TIMEOUT_MS },
  );
  return json({
    entity: "locations",
    rows: parsed.length,
    ...result,
    // FR-044: no coordinates -> no weather features for that location.
    missing_coordinates: parsed.filter((l) => l.latitude === undefined || l.longitude === undefined).map((l) => l.code),
  });
});
