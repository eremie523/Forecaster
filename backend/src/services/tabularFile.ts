/**
 * CSV / XLSX -> header list + row objects. Replaces pandas.read_csv /
 * read_excel for the import pipeline.
 *
 * Cell values come back as strings (CSV) or as strings/numbers (XLSX); typing
 * and coercion is import validation's job, not the parser's. XLSX date cells
 * are converted to ISO YYYY-MM-DD from the cell's serial value -- an actual
 * Excel date is unambiguous no matter how the sheet *displays* it, so it
 * shouldn't trip the FR-024 ambiguous-date rejection.
 */

import { parse as parseCsv } from "csv-parse/sync";
import * as XLSX from "xlsx";

import type { RawRow } from "./importValidation";

export interface Tabular {
  headers: string[];
  rows: RawRow[];
}

export function parseTabularFile(filename: string, bytes: Uint8Array): Tabular {
  return filename.toLowerCase().endsWith(".xlsx") ? parseXlsx(bytes) : parseCsvBytes(bytes);
}

function parseCsvBytes(bytes: Uint8Array): Tabular {
  let headers: string[] = [];
  const rows = parseCsv(Buffer.from(bytes), {
    bom: true,
    skip_empty_lines: true,
    columns: (header: string[]) => {
      headers = header;
      return header;
    },
  }) as RawRow[];
  if (headers.length === 0) throw new Error("File has no header row");
  return { headers, rows };
}

function parseXlsx(bytes: Uint8Array): Tabular {
  // cellNF keeps each cell's number format, which is how a date cell is told
  // apart from a plain number (both are stored as serials).
  const wb = XLSX.read(bytes, { type: "array", cellDates: false, cellNF: true });
  const sheetName = wb.SheetNames[0];
  const sheet = sheetName ? wb.Sheets[sheetName] : undefined;
  if (!sheet?.["!ref"]) throw new Error("Workbook has no data in its first sheet");

  const range = XLSX.utils.decode_range(sheet["!ref"]);
  const cellValue = (r: number, c: number): unknown => {
    const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
    if (!cell || cell.v === undefined || cell.v === null) return null;
    if (cell.t === "n" && cell.z && XLSX.SSF.is_date(cell.z)) {
      const p = XLSX.SSF.parse_date_code(cell.v as number);
      return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
    }
    return cell.v;
  };

  const headers: string[] = [];
  const cols: number[] = [];
  for (let c = range.s.c; c <= range.e.c; c++) {
    const h = cellValue(range.s.r, c);
    if (h === null || String(h).trim() === "") continue;
    headers.push(String(h));
    cols.push(c);
  }
  if (headers.length === 0) throw new Error("File has no header row");

  const rows: RawRow[] = [];
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const row: RawRow = {};
    let empty = true;
    cols.forEach((c, i) => {
      const v = cellValue(r, c);
      if (v !== null) empty = false;
      row[headers[i]!] = v;
    });
    if (!empty) rows.push(row);
  }
  return { headers, rows };
}
