/**
 * Shared upload handling for the master-data / stock imports: read the
 * multipart "file" field, parse CSV/XLSX, normalize headers, and validate
 * every row with a zod schema. Whole-file semantics (FR-024): if any row is
 * invalid, nothing is written and the response lists the problems.
 */

import { z } from "zod";

import { HttpError } from "../http";
import { MAX_UPLOAD_BYTES } from "../routes/imports";
import { parseTabularFile } from "../services/tabularFile";

const MAX_REPORTED_ERRORS = 50;

export interface RowError {
  row: number; // 1-based data row (header excluded), as a spreadsheet user would count
  errors: string[];
}

export async function readUploadedTable(req: Request): Promise<{ filename: string; rows: Record<string, unknown>[] }> {
  const form = await req.formData().catch(() => {
    throw new HttpError(422, [{ loc: ["body", "file"], msg: "Expected multipart/form-data", type: "missing" }]);
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(422, [{ loc: ["body", "file"], msg: "Field required", type: "missing" }]);
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, "File exceeds 200MB limit");

  const filename = file.name || "upload.csv";
  let table;
  try {
    table = parseTabularFile(filename, new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    throw new HttpError(422, `Could not parse file: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Normalize headers: " Supplier Code " -> "supplier_code".
  const rows = table.rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      out[k.trim().toLowerCase().replace(/\s+/g, "_")] = typeof v === "string" ? v.trim() : v;
    }
    return out;
  });
  return { filename, rows };
}

/** First header in `aliases` present in the row, so "code" and "supplier_code" both work. */
export function pick(row: Record<string, unknown>, ...aliases: string[]): unknown {
  for (const a of aliases) if (a in row && row[a] !== "" && row[a] !== null) return row[a];
  return undefined;
}

/** Validate every row; throw one 422 with all row errors, or return the parsed rows. */
export function validateRows<S extends z.ZodType>(
  rows: Record<string, unknown>[],
  toCandidate: (row: Record<string, unknown>) => unknown,
  schema: S,
): z.infer<S>[] {
  if (rows.length === 0) throw new HttpError(422, "File has no data rows");
  const ok: z.infer<S>[] = [];
  const errors: RowError[] = [];
  rows.forEach((row, i) => {
    const result = schema.safeParse(toCandidate(row));
    if (result.success) ok.push(result.data);
    else errors.push({ row: i + 1, errors: result.error.issues.map((iss) => `${iss.path.join(".") || "row"}: ${iss.message}`) });
  });
  if (errors.length > 0) rejectRows(errors, rows.length);
  return ok;
}

export function rejectRows(errors: RowError[], total: number): never {
  throw new HttpError(422, {
    reason: "invalid_rows",
    detail: `${errors.length} of ${total} rows are invalid; nothing was imported.`,
    rows: errors.slice(0, MAX_REPORTED_ERRORS),
  });
}

/** Numbers from CSV cells: "1,234.5" -> 1234.5, "" -> undefined. */
export const num = z.preprocess((v) => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string") return Number(v.replace(/,/g, ""));
  return v;
}, z.number().finite());
