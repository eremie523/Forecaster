import { CheckCircle2, FileSpreadsheet, Loader2, Play, Upload, XCircle } from "lucide-react";
import { type DragEvent, type ReactNode, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { Badge, Card, cx, ErrorBanner, Notice, PageHeader, useToast } from "../components/ui";
import {
  commitImport,
  errorMessage,
  fetchDashboard,
  fetchImports,
  fetchLocations,
  fetchProducts,
  fetchStock,
  fetchSuppliers,
  type QualityReport,
  rowErrors,
  uploadFile,
  type UploadKind,
} from "../lib/api";
import { fmtDate, fmtDateTime, fmtInt } from "../lib/format";
import { useRuns } from "../lib/runContext";
import { useAsync } from "../lib/useAsync";

const REASON_LABEL: Record<string, string> = {
  unparseable_date: "Unreadable date",
  future_date: "Date in the future",
  non_numeric_quantity: "Quantity isn't a number",
  unknown_sku: "Unknown SKU",
  unknown_location: "Unknown location",
  duplicate_row: "Duplicate row",
};

export default function DataPage() {
  const toast = useToast();
  const { completedTick, inProgress, latest, start } = useRuns();
  const counts = useAsync(async () => {
    const [suppliers, locations, products, stock, dash, imports] = await Promise.all([
      fetchSuppliers(), fetchLocations(), fetchProducts(), fetchStock(), fetchDashboard(), fetchImports(),
    ]);
    return { suppliers: suppliers.length, locations: locations.length, products: products.length, stock: stock.length, series: dash.catalog.series, imports };
  }, [completedTick]);
  const c = counts.data;
  const committed = c?.imports.filter((i) => i.status === "committed") ?? [];
  const hasForecast = latest?.status === "completed";

  return (
    <>
      <PageHeader
        title="Data & imports"
        description={<>Upload CSV or Excel files in this order. Column names are matched flexibly (e.g. <code className="text-xs">qty</code>, <code className="text-xs">quantity</code> and <code className="text-xs">units_sold</code> all work). Re-uploading a master-data file updates existing records.</>}
      />
      {counts.error && <div className="mb-4"><ErrorBanner message={counts.error} onRetry={counts.reload} /></div>}

      <ol className="space-y-4">
        <Step n={1} title="Suppliers" done={!!c?.suppliers} status={c && `${c.suppliers} suppliers`}
          columns="supplier_code, name, lead_time_days"
          hint="Lead time is how many days an order takes to arrive. Leave it blank to use your workspace default.">
          <SimpleUpload kind="suppliers" onDone={(r) => { toast(`Suppliers: ${r.created} added, ${r.updated} updated`); void counts.reload(); }} />
        </Step>

        <Step n={2} title="Locations" done={!!c?.locations} status={c && `${c.locations} locations`}
          columns="location_code, name, latitude, longitude"
          hint="Coordinates let the model use local climate. Without them a location just forecasts without weather.">
          <SimpleUpload kind="locations" onDone={(r) => { toast(`Locations: ${r.created} added, ${r.updated} updated`); void counts.reload(); }} />
        </Step>

        <Step n={3} title="Products" done={!!c?.products} status={c && `${c.products} products`}
          columns="sku, name, category, supplier_code, unit_cost, unit_price, case_pack_size"
          hint="Import suppliers first: each product's supplier_code must exist.">
          <SimpleUpload kind="products" onDone={(r) => { toast(`Products: ${r.created} added, ${r.updated} updated`); void counts.reload(); }} />
        </Step>

        <Step n={4} title="Sales history" done={committed.length > 0}
          status={c && (committed.length ? `${fmtInt(committed.reduce((s, i) => s + i.rows_accepted, 0))} rows · ${c.series} product-locations` : "Not imported")}
          columns="transaction_date (YYYY-MM-DD), sku, location_code, qty_sold"
          hint="Two years or more lets the model learn full seasonality. You'll see a quality report before anything is saved.">
          <SalesUpload onCommitted={() => void counts.reload()} />
          {c && c.imports.length > 0 && (
            <ul className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
              {c.imports.slice(0, 4).map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <FileSpreadsheet className="h-4 w-4 text-slate-400" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{i.filename}</span>
                  <span className="num text-xs text-slate-500">{fmtInt(i.rows_accepted)} rows</span>
                  <Badge tone={i.status === "committed" ? "good" : "neutral"}>{i.status}</Badge>
                  <span className="text-xs text-slate-400">{fmtDateTime(i.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Step>

        <Step n={5} title="Stock on hand" done={!!c?.stock} status={c && `${c.stock} product-locations`}
          columns="sku, location_code, on_hand, on_order, snapshot_date"
          hint="Upload a fresh snapshot whenever stock changes. The reorder list recalculates immediately; no new forecast needed.">
          <SimpleUpload kind="stock" onDone={(r) => {
            const s = r.recommendations_refreshed as { recommendations?: number } | null;
            toast(s ? `Stock updated: reorder list now has ${s.recommendations} lines` : `Stock updated: ${r.rows} rows`);
            void counts.reload();
          }} />
        </Step>

        <Step n={6} title="Run the forecast" done={hasForecast} status={latest ? `Last run: ${latest.status}` : "Not run yet"}
          hint="Trains the model on your history, tests it against simple methods, and builds the reorder list. Takes a few minutes.">
          <div className="flex flex-wrap items-center gap-3">
            <button
              className="btn-primary"
              disabled={inProgress || !committed.length}
              onClick={async () => {
                const err = await start();
                toast(err ?? "Forecast started", err ? "critical" : "neutral");
              }}
            >
              {inProgress ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              {inProgress ? "Forecasting…" : "Run forecast"}
            </button>
            {hasForecast && <Link to="/reorder" className="btn-secondary">Open reorder list</Link>}
          </div>
        </Step>
      </ol>

      <div className="mt-6">
        <Notice>Sample files for every step are in the repository under <code className="text-xs">data/synthetic/</code>.</Notice>
      </div>
    </>
  );
}

function Step({ n, title, done, status, columns, hint, children }: {
  n: number;
  title: string;
  done: boolean;
  status?: ReactNode;
  columns?: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <li className="card card-pad">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <div className="flex gap-4 lg:w-[44%]">
          <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold", done ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}>
            {done ? <CheckCircle2 className="h-5 w-5" aria-label="Done" /> : n}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-slate-900">{title}</h2>
              {status && <span className="text-xs text-slate-500">{status}</span>}
            </div>
            <p className="mt-1 text-sm text-slate-500">{hint}</p>
            {columns && <p className="mt-2 break-words font-mono text-xs text-slate-500">{columns}</p>}
          </div>
        </div>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </li>
  );
}

function DropZone({ onFile, busy, label = "Drop a CSV or Excel file, or click to browse" }: { onFile: (f: File) => void; busy: boolean; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const f = e.dataTransfer.files[0];
    if (f && !busy) onFile(f);
  };
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => input.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={cx(
        "flex w-full items-center justify-center gap-3 rounded-lg border-2 border-dashed px-4 py-5 text-sm transition-colors",
        over ? "border-brand-400 bg-brand-50 text-brand-700" : "border-slate-200 text-slate-500 hover:border-slate-300 hover:bg-slate-50",
        busy && "cursor-wait opacity-70",
      )}
    >
      {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
      <span>{busy ? "Uploading…" : label}</span>
      <input
        ref={input}
        type="file"
        accept=".csv,.xlsx"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
    </button>
  );
}

function UploadErrors({ error, rows }: { error: string; rows: { row: number; errors: string[] }[] }) {
  return (
    <div className="mt-3 space-y-2">
      <ErrorBanner message={error} />
      {rows.length > 0 && (
        <ul className="max-h-40 overflow-auto rounded-lg border border-red-100 bg-white px-3 py-2 text-xs text-red-800">
          {rows.map((r) => <li key={r.row}><span className="font-medium">Row {r.row}:</span> {r.errors.join("; ")}</li>)}
        </ul>
      )}
    </div>
  );
}

function SimpleUpload({ kind, onDone }: { kind: UploadKind; onDone: (r: Record<string, number> & Record<string, unknown>) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ message: string; rows: { row: number; errors: string[] }[] } | null>(null);
  return (
    <div>
      <DropZone
        busy={busy}
        onFile={async (f) => {
          setBusy(true);
          setErr(null);
          try {
            onDone(await uploadFile<Record<string, number> & Record<string, unknown>>(kind, f));
          } catch (e) {
            setErr({ message: errorMessage(e), rows: rowErrors(e) });
          } finally {
            setBusy(false);
          }
        }}
      />
      {err && <UploadErrors error={err.message} rows={err.rows} />}
    </div>
  );
}

function SalesUpload({ onCommitted }: { onCommitted: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: string; report: QualityReport; filename: string } | null>(null);

  async function commit() {
    if (!pending) return;
    setBusy(true);
    try {
      const r = await commitImport(pending.id);
      toast(`Imported ${fmtInt(r.rows_committed)} sales rows`);
      setPending(null);
      onCommitted();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (pending) {
    const q = pending.report;
    return (
      <div className="rounded-lg border border-slate-200">
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 text-sm font-medium">
          <FileSpreadsheet className="h-4 w-4 text-slate-400" /> Quality report: {pending.filename}
        </div>
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-3 gap-3 text-center">
            <Mini label="Rows" value={fmtInt(q.rows_total)} />
            <Mini label="Accepted" value={fmtInt(q.rows_accepted)} tone="good" />
            <Mini label="Rejected" value={fmtInt(q.rows_rejected)} tone={q.rows_rejected ? "critical" : undefined} />
          </div>
          {q.detected_date_range && (
            <p className="text-sm text-slate-600">
              Covers <strong>{fmtDate(q.detected_date_range[0])}</strong> to <strong>{fmtDate(q.detected_date_range[1])}</strong>
              {" "}({fmtInt(q.history_depth_days)} days).{" "}
              {q.seasonal_forecasting_enabled ? "Enough history for full seasonal forecasting." : "Less than 2 years: seasonal patterns will be learned only partially."}
            </p>
          )}
          {Object.keys(q.rejected_by_reason).length > 0 && (
            <ul className="space-y-1 text-sm">
              {Object.entries(q.rejected_by_reason).map(([reason, n]) => (
                <li key={reason} className="flex items-center gap-2 text-slate-700">
                  <XCircle className="h-4 w-4 text-red-500" aria-hidden />
                  <span className="flex-1">{REASON_LABEL[reason] ?? reason}</span>
                  <span className="num font-medium">{fmtInt(n)}</span>
                </li>
              ))}
              {q.unknown_skus.length > 0 && <li className="pl-6 text-xs text-slate-500">Unknown SKUs: {q.unknown_skus.slice(0, 8).join(", ")}{q.unknown_skus.length > 8 ? "…" : ""}</li>}
              {q.unknown_locations.length > 0 && <li className="pl-6 text-xs text-slate-500">Unknown locations: {q.unknown_locations.slice(0, 8).join(", ")}</li>}
            </ul>
          )}
          {err && <ErrorBanner message={err} />}
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={busy || q.rows_accepted === 0} onClick={commit}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Import {fmtInt(q.rows_accepted)} rows
            </button>
            <button className="btn-ghost" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <DropZone
        busy={busy}
        onFile={async (f) => {
          setBusy(true);
          setErr(null);
          try {
            const r = await uploadFile<{ import_id: string; quality_report: QualityReport }>("sales", f);
            setPending({ id: r.import_id, report: r.quality_report, filename: f.name });
          } catch (e) {
            setErr(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      {err && <div className="mt-3"><ErrorBanner message={err} /></div>}
    </div>
  );
}

function Mini({ label, value, tone }: { label: string; value: string; tone?: "good" | "critical" }) {
  return (
    <div className="rounded-lg bg-slate-50 px-2 py-2.5">
      <div className={cx("num text-lg font-semibold", tone === "good" ? "text-emerald-700" : tone === "critical" ? "text-red-700" : "text-slate-900")}>{value}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}
