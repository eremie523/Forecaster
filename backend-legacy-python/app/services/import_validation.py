"""
Sales history import validation. Covers, in MVP form:

  FR-020  CSV/XLSX upload (200MB cap enforced at the route, not here)
  FR-022  column-mapping suggestions based on column-name matching
  FR-024  reject the whole file, no partial commit, on unmapped required
          fields or an ambiguous date format
  FR-025  validate every row before commit, classify failures by reason
  FR-026  data-quality report for explicit confirmation before commit
  FR-027  history-depth detection (< 12mo = no seasonal forecasting)
  FR-029  duplicate-file detection (file content hash, done at the route)

Deferred past MVP (see docs/mvp-scope.md): FR-021's encoding auto-detect
(UTF-8 only for now), FR-023 saved mapping templates, FR-028 returns-netting.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime

import pandas as pd

REQUIRED_FIELDS = ["transaction_date", "sku", "location_code", "qty_sold"]

# FR-022: suggest a mapping by column-name matching. First match wins.
COLUMN_NAME_CANDIDATES: dict[str, list[str]] = {
    "transaction_date": ["transaction_date", "date", "sale_date", "order_date", "txn_date"],
    "sku": ["sku", "product_sku", "item_code", "product_code", "item_sku"],
    "location_code": ["location_code", "location", "store", "branch", "warehouse", "site"],
    "qty_sold": ["qty_sold", "quantity", "qty", "units_sold", "sales_qty", "sold_qty"],
}

MAX_EXAMPLE_ROWS_PER_REASON = 5


@dataclass
class QualityReport:
    rows_total: int = 0
    rows_accepted: int = 0
    rows_rejected: int = 0
    rejected_by_reason: dict[str, int] = field(default_factory=dict)
    examples_by_reason: dict[str, list[dict]] = field(default_factory=dict)
    detected_date_range: tuple[str, str] | None = None
    history_depth_days: int | None = None
    seasonal_forecasting_enabled: bool = False
    unknown_skus: list[str] = field(default_factory=list)
    unknown_locations: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "rows_total": self.rows_total,
            "rows_accepted": self.rows_accepted,
            "rows_rejected": self.rows_rejected,
            "rejected_by_reason": self.rejected_by_reason,
            "examples_by_reason": self.examples_by_reason,
            "detected_date_range": self.detected_date_range,
            "history_depth_days": self.history_depth_days,
            "seasonal_forecasting_enabled": self.seasonal_forecasting_enabled,
            "unknown_skus": self.unknown_skus[:50],
            "unknown_locations": self.unknown_locations[:50],
        }


class FileLevelRejection(Exception):
    """FR-024: the whole file is rejected before any row is touched."""

    def __init__(self, reason: str, detail: str):
        self.reason = reason
        self.detail = detail
        super().__init__(f"{reason}: {detail}")


def detect_column_mapping(headers: list[str]) -> dict[str, str | None]:
    """Returns {canonical_field: actual_header_or_None}. FR-022."""
    normalized = {h.strip().lower(): h for h in headers}
    mapping: dict[str, str | None] = {}
    for field_name, candidates in COLUMN_NAME_CANDIDATES.items():
        match = next((normalized[c] for c in candidates if c in normalized), None)
        mapping[field_name] = match
    return mapping


def check_date_format_unambiguous(sample_values: list[str]) -> None:
    """FR-024. MVP accepts ISO (YYYY-MM-DD) only -- unambiguous by construction.
    Anything else (e.g. DD/MM vs MM/DD slash formats) is rejected outright rather
    than offering a format picker, which is deferred past MVP.
    """
    for v in sample_values[:50]:
        v = str(v).strip()
        try:
            datetime.strptime(v, "%Y-%m-%d")
        except ValueError:
            raise FileLevelRejection(
                "ambiguous_or_unsupported_date_format",
                f"Value '{v}' is not in YYYY-MM-DD format. MVP supports ISO dates only; "
                "a format picker for DD/MM vs MM/DD files is deferred past MVP.",
            )


def validate_and_classify(
    df: pd.DataFrame,
    mapping: dict[str, str],
    known_skus: set[str],
    known_locations: set[str],
) -> tuple[pd.DataFrame, QualityReport]:
    """FR-025/026/027. Returns (accepted_rows_df, report). Never partially
    commits -- the caller only writes accepted_rows_df, and only after the
    user explicitly confirms the report (FR-026).
    """
    report = QualityReport(rows_total=len(df))
    today = date.today()

    working = df.rename(columns={v: k for k, v in mapping.items() if v})
    reasons: list[str | None] = [None] * len(working)

    # Reason: unparseable date
    parsed_dates = pd.to_datetime(working["transaction_date"], format="%Y-%m-%d", errors="coerce")
    for i, d in enumerate(parsed_dates):
        if pd.isna(d):
            reasons[i] = "unparseable_date"

    # Reason: future date
    for i, d in enumerate(parsed_dates):
        if reasons[i] is None and d.date() > today:
            reasons[i] = "future_date"

    # Reason: non-numeric quantity
    numeric_qty = pd.to_numeric(working["qty_sold"], errors="coerce")
    for i, q in enumerate(numeric_qty):
        if reasons[i] is None and pd.isna(q):
            reasons[i] = "non_numeric_quantity"

    # Reason: unknown SKU / location
    for i, row in working.iterrows():
        if reasons[i] is not None:
            continue
        sku = str(row["sku"]).strip()
        loc = str(row["location_code"]).strip()
        if sku not in known_skus:
            reasons[i] = "unknown_sku"
            report.unknown_skus.append(sku)
        elif loc not in known_locations:
            reasons[i] = "unknown_location"
            report.unknown_locations.append(loc)

    # Reason: exact duplicate row within the file
    dup_mask = working.duplicated(subset=["transaction_date", "sku", "location_code", "qty_sold"], keep="first")
    for i, is_dup in enumerate(dup_mask):
        if reasons[i] is None and is_dup:
            reasons[i] = "duplicate_row"

    working["_reason"] = reasons
    working["_parsed_date"] = parsed_dates
    working["_parsed_qty"] = numeric_qty

    for reason in working["_reason"].dropna().unique():
        subset = working[working["_reason"] == reason]
        report.rejected_by_reason[reason] = len(subset)
        report.examples_by_reason[reason] = subset.head(MAX_EXAMPLE_ROWS_PER_REASON)[
            ["transaction_date", "sku", "location_code", "qty_sold"]
        ].to_dict(orient="records")

    accepted = working[working["_reason"].isna()].copy()
    report.rows_accepted = len(accepted)
    report.rows_rejected = report.rows_total - report.rows_accepted
    report.unknown_skus = sorted(set(report.unknown_skus))
    report.unknown_locations = sorted(set(report.unknown_locations))

    if len(accepted) > 0:
        min_d, max_d = accepted["_parsed_date"].min(), accepted["_parsed_date"].max()
        report.detected_date_range = (min_d.date().isoformat(), max_d.date().isoformat())
        depth_days = (max_d.date() - min_d.date()).days
        report.history_depth_days = depth_days
        # FR-027: 24mo+ enables full seasonal capability; <12mo disables it entirely.
        report.seasonal_forecasting_enabled = depth_days >= 365 * 2

    accepted = accepted.rename(columns={"_parsed_date": "transaction_date_parsed", "_parsed_qty": "qty_sold_numeric"})
    return accepted[["transaction_date_parsed", "sku", "location_code", "qty_sold_numeric"]], report
