import { Table2, TrendingUp } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { SeriesForecast } from "../lib/api";
import { fmtDate, fmtNum } from "../lib/format";
import { cx } from "./ui";

// Categorical slots 1 and 2 of the validated palette.
const ACTUAL = "#2a78d6";
const FORECAST = "#eb6834";
const GRID = "#e2e8f0";
const AXIS_TEXT = "#64748b";
const Z90 = 1.2816;
const BAND_SDS = 2.5631;

interface Point {
  date: string;
  actual?: number;
  expected?: number;
  band?: [number, number];
}

const DAY = 86_400_000;
const dayNum = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY);
const isoOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/**
 * Weekly buckets aligned so a week boundary falls exactly where the forecast
 * starts. The weekly range is NOT the sum of daily q10/q90 (quantiles don't
 * add): it's expected +/- z * sqrt(sum of daily variances), the same
 * approximation replenishment uses.
 */
function buildPoints(data: SeriesForecast, weekly: boolean): Point[] {
  if (!weekly) {
    return [
      ...data.history.map((h) => ({ date: h.date, actual: h.qty })),
      ...data.forecast.map((f) => ({ date: f.date, expected: f.mean, band: [f.q10, f.q90] as [number, number] })),
    ];
  }
  const start = data.forecast.length ? dayNum(data.forecast[0]!.date) : dayNum(data.history_end_date) + 1;
  const bucket = (iso: string) => Math.floor((dayNum(iso) - start) / 7);
  const hist = new Map<number, { sum: number; n: number }>();
  for (const h of data.history) {
    const b = bucket(h.date);
    const cur = hist.get(b) ?? { sum: 0, n: 0 };
    hist.set(b, { sum: cur.sum + h.qty, n: cur.n + 1 });
  }
  const fc = new Map<number, { mean: number; v: number; n: number }>();
  for (const f of data.forecast) {
    const b = bucket(f.date);
    const sd = Math.max(0, f.q90 - f.q10) / BAND_SDS;
    const cur = fc.get(b) ?? { mean: 0, v: 0, n: 0 };
    fc.set(b, { mean: cur.mean + f.mean, v: cur.v + Math.max(sd * sd, f.mean), n: cur.n + 1 });
  }
  const out: Point[] = [];
  for (const [b, { sum, n }] of [...hist].sort((a, c) => a[0] - c[0])) if (n === 7) out.push({ date: isoOf(start + b * 7), actual: sum });
  for (const [b, { mean, v, n }] of [...fc].sort((a, c) => a[0] - c[0])) {
    if (n !== 7) continue;
    const half = Z90 * Math.sqrt(v);
    out.push({ date: isoOf(start + b * 7), expected: mean, band: [Math.max(0, mean - half), mean + half] });
  }
  return out;
}

function ChartTooltip({ active, payload, weekly }: { active?: boolean; payload?: { payload: Point }[]; weekly: boolean }) {
  if (!active || !payload?.length) return null;
  const p = payload[0]!.payload;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs shadow-lift">
      <div className="mb-1.5 font-medium text-slate-500">{weekly ? `Week of ${fmtDate(p.date)}` : fmtDate(p.date)}</div>
      {p.actual != null && <Row color={ACTUAL} label="Actual sales" value={fmtNum(p.actual)} />}
      {p.expected != null && <Row color={FORECAST} label="Expected" value={fmtNum(p.expected)} />}
      {p.band && <Row color={FORECAST} faint label="80% range" value={`${fmtNum(p.band[0])} – ${fmtNum(p.band[1])}`} />}
    </div>
  );
}

function Row({ color, label, value, faint }: { color: string; label: string; value: string; faint?: boolean }) {
  return (
    <div className="flex items-center gap-2 py-0.5">
      <span className="h-0.5 w-3 rounded-full" style={{ background: color, opacity: faint ? 0.35 : 1 }} />
      <span className="num font-semibold text-slate-900">{value}</span>
      <span className="text-slate-500">{label}</span>
    </div>
  );
}

export function ForecastChart({ data, height = 320 }: { data: SeriesForecast; height?: number }) {
  const [weekly, setWeekly] = useState(true);
  const [asTable, setAsTable] = useState(false);
  const points = useMemo(() => buildPoints(data, weekly), [data, weekly]);
  const firstForecast = points.find((p) => p.expected != null)?.date;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
          <LegendKey color={ACTUAL} label="Actual sales" />
          <LegendKey color={FORECAST} label="Forecast (expected)" />
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-4 rounded-sm" style={{ background: FORECAST, opacity: 0.15 }} />
            80% range
          </span>
        </div>
        <div className="flex items-center gap-1">
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
            {[true, false].map((w) => (
              <button
                key={String(w)}
                onClick={() => setWeekly(w)}
                className={cx("rounded-md px-2.5 py-1", weekly === w ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-900")}
              >
                {w ? "Weekly" : "Daily"}
              </button>
            ))}
          </div>
          <button className="btn-icon" onClick={() => setAsTable((t) => !t)} title={asTable ? "Show chart" : "Show as table"} aria-label={asTable ? "Show chart" : "Show as table"}>
            {asTable ? <TrendingUp className="h-4 w-4" /> : <Table2 className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {asTable ? (
        <div className="max-h-[360px] overflow-auto rounded-lg border border-slate-200">
          <table className="table-base">
            <thead className="sticky top-0">
              <tr>
                <th>{weekly ? "Week of" : "Date"}</th>
                <th className="text-right">Actual</th>
                <th className="text-right">Expected</th>
                <th className="text-right">80% range</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.date}>
                  <td>{fmtDate(p.date)}</td>
                  <td className="num text-right">{p.actual != null ? fmtNum(p.actual) : ""}</td>
                  <td className="num text-right">{p.expected != null ? fmtNum(p.expected) : ""}</td>
                  <td className="num text-right text-slate-500">{p.band ? `${fmtNum(p.band[0])} – ${fmtNum(p.band[1])}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ height }} className="-ml-2">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={points} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={GRID} strokeWidth={1} />
              <XAxis
                dataKey="date"
                tickFormatter={(d: string) => fmtDate(d, { year: false })}
                tick={{ fill: AXIS_TEXT, fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: GRID }}
                minTickGap={40}
              />
              <YAxis
                tick={{ fill: AXIS_TEXT, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={44}
                tickFormatter={(v: number) => (v >= 10_000 ? `${Math.round(v / 1000)}K` : String(Math.round(v)))}
                allowDecimals={false}
              />
              <Tooltip content={<ChartTooltip weekly={weekly} />} cursor={{ stroke: "#94a3b8", strokeWidth: 1 }} isAnimationActive={false} />
              {firstForecast && (
                <ReferenceLine
                  x={firstForecast}
                  stroke="#94a3b8"
                  strokeWidth={1}
                  label={{ value: "Forecast →", position: "insideTopLeft", fill: AXIS_TEXT, fontSize: 11 }}
                />
              )}
              <Area dataKey="band" stroke="none" fill={FORECAST} fillOpacity={0.14} isAnimationActive={false} activeDot={false} connectNulls={false} />
              <Line dataKey="actual" stroke={ACTUAL} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "#fff" }} isAnimationActive={false} connectNulls={false} />
              <Line dataKey="expected" stroke={FORECAST} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "#fff" }} isAnimationActive={false} connectNulls={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function LegendKey({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-0.5 w-4 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}
