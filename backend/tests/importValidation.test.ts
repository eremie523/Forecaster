import { describe, expect, test } from "bun:test";

import {
  checkDateFormatUnambiguous,
  type CompleteMapping,
  detectColumnMapping,
  FileLevelRejection,
  missingRequiredFields,
  validateAndClassify,
} from "../src/services/importValidation";
import { parseTabularFile } from "../src/services/tabularFile";

const mapping: CompleteMapping = {
  transaction_date: "date",
  sku: "SKU",
  location_code: "store",
  qty_sold: "qty",
};

describe("detectColumnMapping", () => {
  test("matches candidate names case/whitespace-insensitively, keeping the original header", () => {
    expect(detectColumnMapping([" Date ", "SKU", "Store", "Units_Sold", "extra"])).toEqual({
      transaction_date: " Date ",
      sku: "SKU",
      location_code: "Store",
      qty_sold: "Units_Sold",
    });
  });

  test("reports unmapped required fields", () => {
    const m = detectColumnMapping(["date", "sku"]);
    expect(missingRequiredFields(m)).toEqual(["location_code", "qty_sold"]);
  });
});

describe("checkDateFormatUnambiguous", () => {
  test("accepts ISO dates", () => {
    expect(() => checkDateFormatUnambiguous(["2024-01-05", "2024-1-5"])).not.toThrow();
  });

  test("rejects slash formats as a file-level rejection", () => {
    expect(() => checkDateFormatUnambiguous(["2024-01-05", "05/01/2024"])).toThrow(FileLevelRejection);
  });

  test("only samples the first 50 values", () => {
    const values = [...Array(50).fill("2024-01-01"), "garbage"];
    expect(() => checkDateFormatUnambiguous(values)).not.toThrow();
  });
});

describe("validateAndClassify", () => {
  const skus = new Set(["A1", "B2"]);
  const locs = new Set(["LAG", "ABJ"]);
  const row = (date: unknown, sku: unknown, store: unknown, qty: unknown) => ({ date, SKU: sku, store, qty });

  test("classifies each rejection reason with first-applicable precedence", () => {
    const rows = [
      row("2024-01-01", "A1", "LAG", "5"), // ok
      row("2024-02-30", "A1", "LAG", "5"), // invalid calendar date
      row("2099-01-01", "A1", "LAG", "5"), // future
      row("2024-01-02", "A1", "LAG", "lots"), // non-numeric
      row("2024-01-03", "ZZ", "LAG", "1"), // unknown sku
      row("2024-01-04", "B2", "KAN", "1"), // unknown location
      row("2024-01-01", "A1", "LAG", "5"), // duplicate of first
      row("2026-01-01", " B2 ", "ABJ", "7.9"), // ok: trimmed, truncated
    ];
    const { accepted, report } = validateAndClassify(rows, mapping, skus, locs, "2026-06-01");

    expect(report.rows_total).toBe(8);
    expect(report.rows_accepted).toBe(2);
    expect(report.rows_rejected).toBe(6);
    expect(report.rejected_by_reason).toEqual({
      unparseable_date: 1,
      future_date: 1,
      non_numeric_quantity: 1,
      unknown_sku: 1,
      unknown_location: 1,
      duplicate_row: 1,
    });
    expect(report.unknown_skus).toEqual(["ZZ"]);
    expect(report.unknown_locations).toEqual(["KAN"]);
    expect(report.examples_by_reason.unknown_sku).toEqual([
      { transaction_date: "2024-01-03", sku: "ZZ", location_code: "LAG", qty_sold: "1" },
    ]);

    // Accepted rows are normalized: stripped sku (the Python version kept the
    // raw value and then KeyError'd at commit), integer quantity.
    expect(accepted).toEqual([
      { transaction_date: "2024-01-01", sku: "A1", location_code: "LAG", quantity: 5 },
      { transaction_date: "2026-01-01", sku: "B2", location_code: "ABJ", quantity: 7 },
    ]);
    expect(report.detected_date_range).toEqual(["2024-01-01", "2026-01-01"]);
    expect(report.history_depth_days).toBe(731);
    expect(report.seasonal_forecasting_enabled).toBe(true);
  });

  test("seasonal forecasting stays off under two years of history", () => {
    const rows = [row("2025-01-01", "A1", "LAG", "1"), row("2025-12-31", "A1", "LAG", "1")];
    const { report } = validateAndClassify(rows, mapping, skus, locs, "2026-06-01");
    expect(report.history_depth_days).toBe(364);
    expect(report.seasonal_forecasting_enabled).toBe(false);
  });

  test("caps examples at 5 per reason", () => {
    const rows = Array.from({ length: 9 }, (_, i) => row(`2024-01-0${i + 1}`, "nope", "LAG", "1"));
    const { report } = validateAndClassify(rows, mapping, skus, locs, "2026-06-01");
    expect(report.rejected_by_reason.unknown_sku).toBe(9);
    expect(report.examples_by_reason.unknown_sku).toHaveLength(5);
  });
});

describe("parseTabularFile", () => {
  test("parses CSV with a BOM, keeping header names and string values", () => {
    const csv = "﻿date,SKU,store,qty\n2024-01-01,A1,LAG,5\n\n2024-01-02,B2,ABJ,3\n";
    const t = parseTabularFile("sales.csv", new TextEncoder().encode(csv));
    expect(t.headers).toEqual(["date", "SKU", "store", "qty"]);
    expect(t.rows).toEqual([
      { date: "2024-01-01", SKU: "A1", store: "LAG", qty: "5" },
      { date: "2024-01-02", SKU: "B2", store: "ABJ", qty: "3" },
    ]);
  });

  test("converts XLSX date cells to ISO regardless of display format", async () => {
    const XLSX = await import("xlsx");
    const ws = XLSX.utils.aoa_to_sheet([
      ["date", "SKU", "store", "qty"],
      [new Date(Date.UTC(2024, 0, 5)), "A1", "LAG", 5],
    ], { cellDates: false, dateNF: "dd/mm/yyyy", UTC: true });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
    const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const t = parseTabularFile("sales.xlsx", new Uint8Array(bytes));
    expect(t.headers).toEqual(["date", "SKU", "store", "qty"]);
    expect(t.rows).toEqual([{ date: "2024-01-05", SKU: "A1", store: "LAG", qty: 5 }]);
    expect(() => checkDateFormatUnambiguous(t.rows.map((r) => r.date))).not.toThrow();
  });
});
