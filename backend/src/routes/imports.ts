/**
 * FR-020/022/024/025/026/029 (MVP subset). Two-step flow:
 *
 *   1. POST /imports/sales-history  -- upload, validate, return the FR-026
 *      data-quality report. Nothing is written to sales_transactions yet.
 *   2. POST /imports/:id/commit     -- explicit confirmation; writes exactly
 *      the rows the report said would be accepted, nothing more.
 *
 * MVP simplification: validation runs synchronously in the request. That's
 * fine for demo-sized files (thousands of rows); NFR-005's 1,000,000-row /
 * 5-minute target at production scale will want this moved onto a job queue
 * once real customer file sizes make that necessary.
 */

import { mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";

import { requireUser } from "../auth";
import { settings } from "../config";
import { withTenant } from "../db";
import { handle, HttpError, json, uuidParam, validate } from "../http";
import {
  type AcceptedRow,
  checkDateFormatUnambiguous,
  type CompleteMapping,
  detectColumnMapping,
  FileLevelRejection,
  missingRequiredFields,
  validateAndClassify,
} from "../services/importValidation";
import { parseTabularFile } from "../services/tabularFile";

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024; // FR-020: 200MB cap

// A 1M-row commit needs far longer than an API transaction's default budget.
const COMMIT_TIMEOUT_MS = 5 * 60_000;

/** POST /imports/sales-history (multipart, field "file") */
export const uploadSalesHistory = handle(async (req) => {
  const user = await requireUser(req);

  const form = await req.formData().catch(() => {
    throw new HttpError(422, [{ loc: ["body", "file"], msg: "Expected multipart/form-data", type: "missing" }]);
  });
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new HttpError(422, [{ loc: ["body", "file"], msg: "Field required", type: "missing" }]);
  }
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, "File exceeds 200MB limit");

  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentHash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const filename = file.name || "upload.csv";

  return withTenant(user.tenantId, async (tx) => {
    // FR-029: duplicate-file detection by content hash, scoped to this tenant via RLS.
    const existing = await tx.import.findFirst({
      where: { content_hash: contentHash },
      select: { id: true, status: true },
    });
    if (existing) {
      throw new HttpError(
        409,
        `Identical file already imported (import_id=${existing.id}, status=${existing.status})`,
      );
    }

    let table;
    try {
      table = parseTabularFile(filename, bytes);
    } catch (e) {
      throw new HttpError(422, `Could not parse file: ${e instanceof Error ? e.message : String(e)}`);
    }

    const mapping = detectColumnMapping(table.headers);
    const missing = missingRequiredFields(mapping);
    if (missing.length > 0) {
      // FR-024: reject the whole file, no partial commit, on unmapped required fields.
      throw new HttpError(422, {
        reason: "unmapped_required_fields",
        missing_fields: missing,
        detected_mapping: mapping,
      });
    }
    const complete = mapping as CompleteMapping;

    try {
      checkDateFormatUnambiguous(table.rows.map((r) => r[complete.transaction_date]));
    } catch (e) {
      if (e instanceof FileLevelRejection) throw new HttpError(422, { reason: e.reason, detail: e.detail });
      throw e;
    }

    const [products, locations] = await Promise.all([
      tx.product.findMany({ select: { sku: true } }),
      tx.location.findMany({ select: { code: true } }),
    ]);
    const { accepted, report } = validateAndClassify(
      table.rows,
      complete,
      new Set(products.map((p) => p.sku)),
      new Set(locations.map((l) => l.code)),
    );

    const importId = crypto.randomUUID();
    await mkdir(settings.uploadDir, { recursive: true });
    const stagingPath = join(settings.uploadDir, `${importId}.json`);
    await Bun.write(stagingPath, JSON.stringify(accepted));

    await tx.import.create({
      data: {
        id: importId,
        tenant_id: user.tenantId,
        filename: filename.slice(0, 255),
        content_hash: contentHash,
        status: "validated",
        column_mapping: complete,
        quality_report: report as object,
        staging_path: stagingPath,
        rows_accepted: report.rows_accepted,
        rows_rejected: report.rows_rejected,
      },
    });

    return json({ import_id: importId, status: "validated", quality_report: report });
  });
});

/** GET /imports -- recent sales-history uploads, newest first. */
export const listImports = handle(async (req) => {
  const user = await requireUser(req);
  const imports = await withTenant(user.tenantId, (tx) =>
    tx.import.findMany({
      select: { id: true, filename: true, status: true, rows_accepted: true, rows_rejected: true, quality_report: true, created_at: true },
      orderBy: { created_at: "desc" },
      take: 20,
    }),
  );
  return json(imports);
});

/** POST /imports/:import_id/commit -- FR-026: explicit confirmation required before any data is committed. */
export const commitImport = handle(async (req: Bun.BunRequest<"/imports/:import_id/commit">) => {
  const user = await requireUser(req);
  const importId = validate(req.params.import_id, uuidParam, "path");

  const { rowsCommitted, stagingPath } = await withTenant(
    user.tenantId,
    async (tx) => {
      const record = await tx.import.findUnique({ where: { id: importId } });
      if (!record) throw new HttpError(404, "Import not found");
      if (record.status !== "validated" || !record.staging_path) {
        throw new HttpError(409, `Import is in status '${record.status}', not committable`);
      }

      // Claim the import atomically: the row lock this takes means a second,
      // concurrent commit of the same import blocks here and then matches
      // nothing, instead of inserting every row twice.
      const claimed = await tx.import.updateMany({
        where: { id: importId, status: "validated" },
        data: { status: "committed" },
      });
      if (claimed.count === 0) throw new HttpError(409, "Import is already being committed");

      const rows = (await Bun.file(record.staging_path).json()) as AcceptedRow[];

      // FR-024/NFR-023: atomic -- one statement inside this transaction; any
      // failure rolls back the whole thing, status change included.
      //
      // Raw SQL rather than createMany: unnest() ships the whole file as four
      // array parameters (no 32k bind-parameter ceiling, no chunking) and
      // resolves sku/location_code -> ids with a join. RLS applies to that
      // join too, so it can only ever see this tenant's products/locations.
      const inserted = await tx.$executeRaw`
        INSERT INTO sales_transactions
          (tenant_id, product_id, location_id, transaction_date, quantity, source_import_id)
        SELECT ${record.tenant_id}::uuid, p.id, l.id, t.transaction_date, t.quantity, ${record.id}::uuid
        FROM unnest(
          ${rows.map((r) => r.sku)}::text[],
          ${rows.map((r) => r.location_code)}::text[],
          ${rows.map((r) => r.transaction_date)}::date[],
          ${rows.map((r) => r.quantity)}::int[]
        ) AS t(sku, location_code, transaction_date, quantity)
        JOIN products p ON p.sku = t.sku
        JOIN locations l ON l.code = t.location_code
      `;

      if (inserted !== rows.length) {
        // A product or location was removed/renamed between validate and commit.
        throw new HttpError(
          409,
          `Master data changed since this file was validated (${rows.length - inserted} rows no longer ` +
            "match a known SKU/location). Nothing was committed; re-upload the file to re-validate.",
        );
      }
      return { rowsCommitted: inserted, stagingPath: record.staging_path };
    },
    { timeout: COMMIT_TIMEOUT_MS },
  );

  await unlink(stagingPath).catch(() => {});
  return json({ import_id: importId, status: "committed", rows_committed: rowsCommitted });
});
