/**
 * Sales history import validation. Covers, in MVP form:
 *
 *   FR-020  CSV/XLSX upload (200MB cap enforced at the route, not here)
 *   FR-022  column-mapping suggestions based on column-name matching
 *   FR-024  reject the whole file, no partial commit, on unmapped required
 *           fields or an ambiguous date format
 *   FR-025  validate every row before commit, classify failures by reason
 *   FR-026  data-quality report for explicit confirmation before commit
 *   FR-027  history-depth detection (< 12mo = no seasonal forecasting)
 *   FR-029  duplicate-file detection (file content hash, done at the route)
 *
 * Deferred past MVP (see docs/mvp-scope.md): FR-021's encoding auto-detect
 * (UTF-8 only for now), FR-023 saved mapping templates, FR-028 returns-netting.
 */

import { daysBetween, parseIsoDate, todayIso } from "../lib/dates";

export const REQUIRED_FIELDS = ["transaction_date", "sku", "location_code", "qty_sold"] as const;
export type CanonicalField = (typeof REQUIRED_FIELDS)[number];

// FR-022: suggest a mapping by column-name matching. First match wins.
const COLUMN_NAME_CANDIDATES: Record<CanonicalField, string[]> = {
  transaction_date: ["transaction_date", "date", "sale_date", "order_date", "txn_date"],
  sku: ["sku", "product_sku", "item_code", "product_code", "item_sku"],
  location_code: ["location_code", "location", "store", "branch", "warehouse", "site"],
  qty_sold: ["qty_sold", "quantity", "qty", "units_sold", "sales_qty", "sold_qty"],
};

const MAX_EXAMPLE_ROWS_PER_REASON = 5;
const MAX_LISTED_UNKNOWNS = 50;

export type RawRow = Record<string, unknown>;
export type ColumnMapping = Record<CanonicalField, string | null>;
export type CompleteMapping = Record<CanonicalField, string>;

export type RejectionReason =
  | "unparseable_date"
  | "future_date"
  | "non_numeric_quantity"
  | "unknown_sku"
  | "unknown_location"
  | "duplicate_row";

/** One validated row, normalized and ready to commit. */
export interface AcceptedRow {
  transaction_date: string; // YYYY-MM-DD
  sku: string;
  location_code: string;
  quantity: number;
}

export interface QualityReport {
  rows_total: number;
  rows_accepted: number;
  rows_rejected: number;
  rejected_by_reason: Partial<Record<RejectionReason, number>>;
  examples_by_reason: Partial<Record<RejectionReason, Record<CanonicalField, unknown>[]>>;
  detected_date_range: [string, string] | null;
  history_depth_days: number | null;
  seasonal_forecasting_enabled: boolean;
  unknown_skus: string[];
  unknown_locations: string[];
}

/** FR-024: the whole file is rejected before any row is touched. */
export class FileLevelRejection extends Error {
  constructor(
    public readonly reason: string,
    public readonly detail: string,
  ) {
    super(`${reason}: ${detail}`);
  }
}

/** Returns {canonical_field: actual_header_or_null}. FR-022. */
export function detectColumnMapping(headers: string[]): ColumnMapping {
  const normalized = new Map<string, string>();
  for (const h of headers) normalized.set(h.trim().toLowerCase(), h);

  const mapping = {} as ColumnMapping;
  for (const field of REQUIRED_FIELDS) {
    const hit = COLUMN_NAME_CANDIDATES[field].find((c) => normalized.has(c));
    mapping[field] = hit ? normalized.get(hit)! : null;
  }
  return mapping;
}

export function missingRequiredFields(mapping: ColumnMapping): CanonicalField[] {
  return REQUIRED_FIELDS.filter((f) => mapping[f] === null);
}

/**
 * FR-024. MVP accepts ISO (YYYY-MM-DD) only -- unambiguous by construction.
 * Anything else (e.g. DD/MM vs MM/DD slash formats) is rejected outright rather
 * than offering a format picker, which is deferred past MVP.
 */
export function checkDateFormatUnambiguous(sampleValues: unknown[]): void {
  for (const raw of sampleValues.slice(0, 50)) {
    const v = cellToString(raw).trim();
    if (parseIsoDate(v) === null) {
      throw new FileLevelRejection(
        "ambiguous_or_unsupported_date_format",
        `Value '${v}' is not in YYYY-MM-DD format. MVP supports ISO dates only; ` +
          "a format picker for DD/MM vs MM/DD files is deferred past MVP.",
      );
    }
  }
}

/** Mirrors pandas.to_numeric(errors="coerce"): finite number or null. */
function toNumeric(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function cellToString(raw: unknown): string {
  return raw === null || raw === undefined ? "" : String(raw);
}

/**
 * FR-025/026/027. Returns the accepted rows plus the quality report. Never
 * partially commits -- the caller only writes `accepted`, and only after the
 * user explicitly confirms the report (FR-026).
 */
export function validateAndClassify(
  rows: RawRow[],
  mapping: CompleteMapping,
  knownSkus: Set<string>,
  knownLocations: Set<string>,
  today: string = todayIso(),
): { accepted: AcceptedRow[]; report: QualityReport } {
  const report: QualityReport = {
    rows_total: rows.length,
    rows_accepted: 0,
    rows_rejected: 0,
    rejected_by_reason: {},
    examples_by_reason: {},
    detected_date_range: null,
    history_depth_days: null,
    seasonal_forecasting_enabled: false,
    unknown_skus: [],
    unknown_locations: [],
  };

  const unknownSkus = new Set<string>();
  const unknownLocations = new Set<string>();
  const seen = new Set<string>();
  const accepted: AcceptedRow[] = [];

  for (const row of rows) {
    const canonical: Record<CanonicalField, unknown> = {
      transaction_date: row[mapping.transaction_date],
      sku: row[mapping.sku],
      location_code: row[mapping.location_code],
      qty_sold: row[mapping.qty_sold],
    };

    // Exact duplicate within the file (first occurrence wins). Tracked for
    // every row, so a later copy of a rejected row is still a duplicate --
    // but it only becomes the row's reason if nothing earlier applies.
    const dupKey = JSON.stringify([canonical.transaction_date, canonical.sku, canonical.location_code, canonical.qty_sold]);
    const isDuplicate = seen.has(dupKey);
    seen.add(dupKey);

    const date = parseIsoDate(cellToString(canonical.transaction_date).trim());
    const qty = toNumeric(canonical.qty_sold);
    const sku = cellToString(canonical.sku).trim();
    const loc = cellToString(canonical.location_code).trim();

    let reason: RejectionReason | null = null;
    if (date === null) reason = "unparseable_date";
    else if (date > today) reason = "future_date";
    else if (qty === null) reason = "non_numeric_quantity";
    else if (!knownSkus.has(sku)) {
      reason = "unknown_sku";
      unknownSkus.add(sku);
    } else if (!knownLocations.has(loc)) {
      reason = "unknown_location";
      unknownLocations.add(loc);
    } else if (isDuplicate) reason = "duplicate_row";

    if (reason === null) {
      accepted.push({ transaction_date: date!, sku, location_code: loc, quantity: Math.trunc(qty!) });
      continue;
    }

    report.rejected_by_reason[reason] = (report.rejected_by_reason[reason] ?? 0) + 1;
    const examples = (report.examples_by_reason[reason] ??= []);
    if (examples.length < MAX_EXAMPLE_ROWS_PER_REASON) examples.push(canonical);
  }

  report.rows_accepted = accepted.length;
  report.rows_rejected = report.rows_total - report.rows_accepted;
  report.unknown_skus = [...unknownSkus].sort().slice(0, MAX_LISTED_UNKNOWNS);
  report.unknown_locations = [...unknownLocations].sort().slice(0, MAX_LISTED_UNKNOWNS);

  if (accepted.length > 0) {
    let min = accepted[0]!.transaction_date;
    let max = min;
    for (const r of accepted) {
      if (r.transaction_date < min) min = r.transaction_date;
      if (r.transaction_date > max) max = r.transaction_date;
    }
    report.detected_date_range = [min, max];
    report.history_depth_days = daysBetween(min, max);
    // FR-027: 24mo+ enables full seasonal capability; <12mo disables it entirely.
    report.seasonal_forecasting_enabled = report.history_depth_days >= 365 * 2;
  }

  return { accepted, report };
}
