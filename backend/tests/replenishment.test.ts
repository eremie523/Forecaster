import { describe, expect, test } from "bun:test";

import { addDays, computeReplenishment, normInv, type ReplenishmentInput } from "../src/services/replenishment";

const flat = (days: number, mean: number, q10: number, q90: number) => ({
  mean: Array(days).fill(mean),
  q10: Array(days).fill(q10),
  q90: Array(days).fill(q90),
});

const base: ReplenishmentInput = {
  forecast: flat(180, 2, 1, 3),
  startDate: "2026-09-01",
  onHand: 10,
  onOrder: 0,
  leadTimeDays: 14,
  reviewDays: 7,
  serviceLevel: 0.95,
  leadTimeCv: 0,
  casePack: 1,
  unitPrice: 50,
};

describe("normInv", () => {
  test("matches standard z-scores", () => {
    expect(normInv(0.5)).toBeCloseTo(0, 9);
    expect(normInv(0.95)).toBeCloseTo(1.6449, 4);
    expect(normInv(0.975)).toBeCloseTo(1.96, 3);
    expect(normInv(0.01)).toBeCloseTo(-2.3263, 4);
  });
});

describe("computeReplenishment", () => {
  test("order-up-to arithmetic", () => {
    const r = computeReplenishment(base);
    // P = 21 days * 2/day = 42. Daily sd = max(band, Poisson): band (3-1)/2.5631 = 0.78 -> var 0.609 < mean 2 -> var 2.
    const sigma = Math.sqrt(21 * 2);
    expect(r.protection_days).toBe(21);
    expect(r.lead_time_demand).toBe(28);
    expect(r.protection_demand).toBe(42);
    expect(r.sigma).toBeCloseTo(sigma, 3);
    expect(r.safety_stock).toBeCloseTo(1.6449 * sigma, 2);
    expect(r.order_up_to).toBeCloseTo(42 + 1.6449 * sigma, 2);
    expect(r.recommended_quantity).toBe(Math.ceil(42 + 1.6449 * sigma - 10));
  });

  test("rounds up to whole case packs", () => {
    const r = computeReplenishment({ ...base, casePack: 12 });
    expect(r.recommended_quantity % 12).toBe(0);
    expect(r.recommended_quantity).toBeGreaterThanOrEqual(r.raw_need);
    expect(r.recommended_quantity - r.raw_need).toBeLessThan(12);
  });

  test("no order when stock position already covers the protection period", () => {
    const r = computeReplenishment({ ...base, onHand: 200 });
    expect(r.recommended_quantity).toBe(0);
    // 200 units at 2/day run out on day 101 (2026-12-11); order 14 days before that.
    expect(r.projected_stockout_date).toBe("2026-12-11");
    expect(r.order_by_date).toBe("2026-11-27");
    expect(r.stockout_before_resupply).toBe(false);
  });

  test("on-order stock counts toward the position", () => {
    const a = computeReplenishment({ ...base, onHand: 10, onOrder: 0 });
    const b = computeReplenishment({ ...base, onHand: 5, onOrder: 5 });
    expect(b.recommended_quantity).toBe(a.recommended_quantity);
  });

  test("projected stockout and order-by dates", () => {
    const r = computeReplenishment(base); // 10 units at 2/day -> runs out on day 6
    expect(r.projected_stockout_date).toBe("2026-09-07");
    expect(r.order_by_date).toBe("2026-08-24"); // 14 days earlier: already overdue
    expect(r.stockout_before_resupply).toBe(true);
    expect(r.revenue_at_risk).toBe((42 - 10) * 50);
  });

  test("a slow seller still gets reordered (sum of means, not medians)", () => {
    // ~0.2 units/day, median day = 0: summing medians would say "never order".
    const r = computeReplenishment({ ...base, forecast: flat(180, 0.2, 0, 1), onHand: 1 });
    expect(r.protection_demand).toBeCloseTo(4.2, 6);
    expect(r.recommended_quantity).toBeGreaterThan(3);
  });

  test("lead-time variability adds safety stock", () => {
    const steady = computeReplenishment({ ...base, leadTimeCv: 0 });
    const variable = computeReplenishment({ ...base, leadTimeCv: 0.5 });
    expect(variable.safety_stock).toBeGreaterThan(steady.safety_stock);
  });

  test("higher service level -> more safety stock", () => {
    const lo = computeReplenishment({ ...base, serviceLevel: 0.9 });
    const hi = computeReplenishment({ ...base, serviceLevel: 0.99 });
    expect(hi.safety_stock).toBeGreaterThan(lo.safety_stock);
  });

  test("flags a forecast shorter than the protection period", () => {
    const r = computeReplenishment({ ...base, forecast: flat(10, 2, 1, 3) });
    expect(r.truncated).toBe(true);
  });

  test("addDays crosses month and year boundaries", () => {
    expect(addDays("2026-12-25", 10)).toBe("2027-01-04");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});
