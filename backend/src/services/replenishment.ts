/**
 * FR-080-089: turning a demand forecast into "order N units by date D".
 * Pure function -- no I/O -- so every number on a recommendation can be
 * reproduced and unit-tested.
 *
 * Policy: periodic review, order-up-to (R, S). Orders are placed every
 * `reviewDays`; an order placed today arrives after `leadTimeDays`. If we don't
 * order today, the next order arrives reviewDays + leadTimeDays from now, so
 * today's stock position has to cover that whole protection period P = L + R:
 *
 *   demand over P        D_P = sum of daily *mean* forecasts (means add up; medians don't)
 *   uncertainty          sigma_P = sqrt( sum sigma_day^2  +  (D_P / P)^2 * (cv * L)^2 )
 *                          sigma_day from the q10-q90 band, floored at Poisson noise (variance >= mean)
 *                          second term: lead-time variability (FR-082 deferred: one default CV)
 *   safety stock         SS = z(service level) * sigma_P
 *   order-up-to level    S  = D_P + SS
 *   stock position       IP = on hand + on order
 *   order                Q  = S - IP if positive, rounded UP to whole case packs
 *
 * Plus, from walking stock forward day by day with the mean forecast:
 *   projected stockout   first day cumulative demand exceeds IP
 *   order-by date        stockout - lead time (order later and it arrives too late)
 */

/** Width of a normal 10-90 band in standard deviations: 2 * 1.2816. */
const BAND_SDS = 2.5631;

export interface DailyForecast {
  mean: number[];
  q10: number[];
  q90: number[];
}

export interface ReplenishmentInput {
  forecast: DailyForecast; // day 0 = the day after `startDate`
  startDate: string; // YYYY-MM-DD: date the stock position is as-of
  onHand: number;
  onOrder: number;
  leadTimeDays: number;
  reviewDays: number;
  serviceLevel: number; // e.g. 0.95
  leadTimeCv: number; // e.g. 0.25
  casePack: number;
  unitPrice: number | null;
}

export interface ReplenishmentResult {
  protection_days: number;
  lead_time_demand: number;
  lead_time_demand_range: [number, number];
  protection_demand: number;
  sigma: number;
  z: number;
  safety_stock: number;
  order_up_to: number;
  stock_position: number;
  raw_need: number;
  recommended_quantity: number;
  projected_stockout_date: string | null;
  order_by_date: string | null;
  /** Stock runs out before an order placed today could arrive. */
  stockout_before_resupply: boolean;
  revenue_at_risk: number;
  /** Forecast horizon shorter than the protection period -- numbers cover only what's forecast. */
  truncated: boolean;
}

/** Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). */
export function normInv(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError(`normInv: p must be in (0, 1), got ${p}`);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) /
    (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function computeReplenishment(input: ReplenishmentInput): ReplenishmentResult {
  const { forecast, leadTimeDays: L, reviewDays: R } = input;
  const P = L + R;
  const n = forecast.mean.length;
  const truncated = n < P;

  const sumOver = (arr: number[], days: number) => arr.slice(0, Math.min(days, n)).reduce((a, b) => a + b, 0);
  const dailyVar = forecast.mean.map((m, i) => {
    const band = Math.max(0, forecast.q90[i]! - forecast.q10[i]!) / BAND_SDS;
    return Math.max(band * band, m); // Poisson floor: count demand is at least that noisy
  });

  const leadTimeDemand = sumOver(forecast.mean, L);
  const protectionDemand = sumOver(forecast.mean, P);
  const demandVar = sumOver(dailyVar, P);
  const dailyRate = P > 0 ? protectionDemand / Math.min(P, Math.max(n, 1)) : 0;
  const leadTimeSd = input.leadTimeCv * L;
  const sigma = Math.sqrt(demandVar + dailyRate * dailyRate * leadTimeSd * leadTimeSd);

  const z = normInv(input.serviceLevel);
  const safetyStock = Math.max(0, z * sigma);
  const orderUpTo = protectionDemand + safetyStock;
  const position = input.onHand + input.onOrder;
  const rawNeed = orderUpTo - position;
  const pack = Math.max(1, input.casePack);
  const recommended = rawNeed > 0 ? Math.ceil(rawNeed / pack) * pack : 0;

  // Walk the stock position forward with expected demand.
  let stockoutDay: number | null = null;
  let cum = 0;
  for (let i = 0; i < n; i++) {
    cum += forecast.mean[i]!;
    if (cum > position) {
      stockoutDay = i + 1;
      break;
    }
  }
  const stockoutDate = stockoutDay === null ? null : addDays(input.startDate, stockoutDay);
  const orderBy =
    stockoutDate !== null ? addDays(stockoutDate, -L) : recommended > 0 ? input.startDate : null;

  const shortfall = Math.max(0, protectionDemand - position);

  return {
    protection_days: P,
    lead_time_demand: round3(leadTimeDemand),
    lead_time_demand_range: [round3(sumOver(forecast.q10, L)), round3(sumOver(forecast.q90, L))],
    protection_demand: round3(protectionDemand),
    sigma: round3(sigma),
    z: round3(z),
    safety_stock: round3(safetyStock),
    order_up_to: round3(orderUpTo),
    stock_position: position,
    raw_need: round3(rawNeed),
    recommended_quantity: recommended,
    projected_stockout_date: stockoutDate,
    order_by_date: orderBy,
    stockout_before_resupply: stockoutDay !== null && stockoutDay <= L,
    revenue_at_risk: Math.round(shortfall * (input.unitPrice ?? 0) * 100) / 100,
    truncated,
  };
}
