/** Display formatting. Dates from the API are ISO strings; calendar dates are treated as UTC. */

const nf0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat("en-GB", { notation: "compact", maximumFractionDigits: 1 });

export const fmtInt = (n: number | null | undefined) => (n == null ? "—" : nf0.format(n));
export const fmtNum = (n: number | null | undefined) => (n == null ? "—" : Math.abs(n) >= 10 ? nf0.format(n) : nf1.format(n));
export const fmtCompact = (n: number | null | undefined) => (n == null ? "—" : Math.abs(n) >= 10_000 ? compact.format(n) : nf0.format(n));
export const fmtPct = (x: number | null | undefined, digits = 1) => (x == null ? "—" : `${(x * 100).toFixed(digits)}%`);

/** Money without a currency symbol: the tenant's currency isn't modelled yet. */
export const fmtMoney = (n: number | null | undefined) =>
  n == null ? "—" : Math.abs(n) >= 100_000 ? compact.format(n) : new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }).format(n);

const toDate = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);

export function fmtDate(iso: string | null | undefined, opts: { year?: boolean } = {}): string {
  if (!iso) return "—";
  return toDate(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(opts.year !== false ? { year: "numeric" } : {}), timeZone: "UTC" });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return "—";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

export const isoDay = (iso: string) => iso.slice(0, 10);

export const METHOD_LABEL: Record<string, string> = {
  lightgbm_quantile: "ML model",
  baseline_seasonal_naive: "Same period last year",
  baseline_moving_average: "4-week average",
};
