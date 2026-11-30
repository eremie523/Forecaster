/**
 * Calendar-date helpers. Dates are handled as ISO "YYYY-MM-DD" strings or as
 * integer day numbers (days since 1970-01-01, UTC) -- never as local-time
 * Date objects, so a server's timezone can't shift a sale onto the wrong day.
 */

const MS_PER_DAY = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

/** Strict YYYY-MM-DD (zero padding optional) -> normalized ISO string, or null if invalid. */
export function parseIsoDate(s: string): string | null {
  const m = ISO_DATE.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  // Reject rollovers like 2024-02-30 -> 2024-03-01.
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

export function isoToDay(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / MS_PER_DAY);
}

export function dayToIso(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return isoToDay(toIso) - isoToDay(fromIso);
}

/** Today's date in the server's local timezone (matches Python's date.today()). */
export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Inclusive range of day numbers. */
export function dayRange(start: number, end: number): number[] {
  const out: number[] = [];
  for (let d = start; d <= end; d++) out.push(d);
  return out;
}
