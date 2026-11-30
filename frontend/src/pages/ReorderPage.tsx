import { Check, Download, Info, PackageCheck, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useState } from "react";

import { RecommendationDrawer } from "../components/RecommendationDrawer";
import { Badge, Card, cx, EmptyState, ErrorBanner, LoadingBlock, PageHeader, RecStatusBadge, Tabs, UrgencyBadge, useToast } from "../components/ui";
import { approveRec, dismissRec, downloadOrdersCsv, errorMessage, fetchRecommendations, type Recommendation, refreshRecs } from "../lib/api";
import { fmtDate, fmtInt, fmtMoney } from "../lib/format";
import { useRuns } from "../lib/runContext";
import { useAsync } from "../lib/useAsync";

type TabKey = "review" | "approved" | "dismissed";
const TAB_FILTER: Record<TabKey, (r: Recommendation) => boolean> = {
  review: (r) => r.status === "pending",
  approved: (r) => r.status === "approved" || r.status === "edited",
  dismissed: (r) => r.status === "dismissed",
};

export default function ReorderPage() {
  const { completedTick } = useRuns();
  const toast = useToast();
  const recs = useAsync(() => fetchRecommendations(["pending", "approved", "edited", "dismissed"]), [completedTick]);
  const [tab, setTab] = useState<TabKey>("review");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Recommendation | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const all = recs.data ?? [];
  const counts = useMemo(() => ({
    review: all.filter(TAB_FILTER.review).length,
    approved: all.filter(TAB_FILTER.approved).length,
    dismissed: all.filter(TAB_FILTER.dismissed).length,
  }), [all]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter(TAB_FILTER[tab])
      .filter((r) => !q || [r.product.name, r.product.sku, r.location.name, r.location.code, r.product.supplier?.name ?? ""].some((s) => s.toLowerCase().includes(q)));
  }, [all, tab, query]);

  const approvedValue = all.filter(TAB_FILTER.approved).reduce((s, r) => s + (r.approved_quantity ?? r.recommended_quantity) * (r.product.unit_cost ?? 0), 0);

  function replace(updated: Recommendation) {
    recs.setData((prev) => prev?.map((r) => (r.id === updated.id ? { ...updated, rank: r.rank } : r)));
  }

  async function quick(r: Recommendation, action: "approve" | "dismiss") {
    setBusyId(r.id);
    try {
      replace(await (action === "approve" ? approveRec(r.id) : dismissRec(r.id)));
      toast(action === "approve" ? `Approved ${fmtInt(r.recommended_quantity)} × ${r.product.sku}` : `Dismissed ${r.product.sku}`);
    } catch (e) {
      toast(errorMessage(e), "critical");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Reorder list"
        description="Ranked by urgency: earliest order-by date first, then revenue at risk. Click a line to see why."
        actions={
          <>
            <button
              className="btn-secondary"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                try {
                  const s = await refreshRecs();
                  await recs.reload();
                  toast(`Recalculated: ${s.recommendations} lines from current stock`);
                } catch (e) {
                  toast(errorMessage(e), "critical");
                } finally {
                  setRefreshing(false);
                }
              }}
              title="Recalculate from the latest forecast and current stock"
            >
              <RefreshCw className={cx("h-4 w-4", refreshing && "animate-spin")} /> Recalculate
            </button>
            <button
              className="btn-primary"
              disabled={counts.approved === 0}
              onClick={() => downloadOrdersCsv().catch((e) => toast(errorMessage(e), "critical"))}
              title={counts.approved === 0 ? "Approve some lines first" : "Download approved orders as CSV"}
            >
              <Download className="h-4 w-4" /> Export approved ({counts.approved})
            </button>
          </>
        }
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            { value: "review", label: "To review", count: counts.review },
            { value: "approved", label: "Approved", count: counts.approved },
            { value: "dismissed", label: "Dismissed", count: counts.dismissed },
          ]}
        />
        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input className="input pl-9" placeholder="Search product, SKU, location…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>

      {tab === "approved" && counts.approved > 0 && (
        <p className="mb-3 text-sm text-slate-600">
          Approved order value at cost: <strong className="num font-semibold text-slate-900">{fmtMoney(approvedValue)}</strong>
        </p>
      )}

      <Card bodyClassName="overflow-x-auto">
        {recs.loading ? (
          <LoadingBlock />
        ) : recs.error ? (
          <div className="p-5"><ErrorBanner message={recs.error} onRetry={recs.reload} /></div>
        ) : rows.length === 0 ? (
          <EmptyState icon={PackageCheck} title={query ? "No matches" : tab === "review" ? "All caught up" : "Nothing here yet"}>
            {query ? "Try a different search." : tab === "review" ? "No orders are waiting for a decision." : undefined}
          </EmptyState>
        ) : (
          <table className="table-base">
            <thead>
              <tr>
                {tab === "review" && <th className="w-10">#</th>}
                <th>Product</th>
                <th className="hidden lg:table-cell">Location</th>
                <th className="text-right">Order qty</th>
                <th>Order by</th>
                <th className="hidden md:table-cell">Runs out</th>
                <th className="hidden text-right xl:table-cell">At risk</th>
                <th className="hidden sm:table-cell">Status</th>
                {tab === "review" && <th className="w-24 text-right"><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const qty = r.approved_quantity ?? r.recommended_quantity;
                return (
                  <tr key={r.id} onClick={() => setOpen(r)} className={cx("cursor-pointer transition-colors hover:bg-slate-50", busyId === r.id && "opacity-50")}>
                    {tab === "review" && <td className="num text-slate-400">{i + 1}</td>}
                    <td className="max-w-[16rem]">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-slate-900">{r.product.name}</span>
                        {r.explanation.low_confidence && <Info className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-label="Low confidence forecast" />}
                      </div>
                      <div className="font-mono text-xs text-slate-500">{r.product.sku}<span className="lg:hidden"> · {r.location.code}</span></div>
                    </td>
                    <td className="hidden text-slate-600 lg:table-cell">{r.location.name}</td>
                    <td className="num text-right">
                      <div className="font-semibold text-slate-900">{fmtInt(qty)}</div>
                      {r.approved_quantity != null && r.approved_quantity !== r.recommended_quantity && (
                        <div className="text-xs text-slate-400 line-through">{fmtInt(r.recommended_quantity)}</div>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <span className="num whitespace-nowrap">{fmtDate(r.order_by_date, { year: false })}</span>
                        {tab === "review" && <UrgencyBadge overdue={r.explanation.overdue} stockoutBeforeResupply={r.explanation.stockout_before_resupply} />}
                      </div>
                    </td>
                    <td className="num hidden whitespace-nowrap text-slate-600 md:table-cell">{fmtDate(r.projected_stockout_date, { year: false })}</td>
                    <td className="num hidden text-right text-slate-600 xl:table-cell">{fmtMoney(r.revenue_at_risk)}</td>
                    <td className="hidden sm:table-cell">
                      {tab === "review" ? <Badge tone="brand">{r.explanation.method_label}</Badge> : <RecStatusBadge status={r.status} />}
                    </td>
                    {tab === "review" && (
                      <td className="text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex gap-1">
                          <button className="btn-icon text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800" disabled={busyId === r.id} onClick={() => quick(r, "approve")} title="Approve" aria-label={`Approve ${r.product.sku}`}>
                            <Check className="h-4 w-4" />
                          </button>
                          <button className="btn-icon" disabled={busyId === r.id} onClick={() => quick(r, "dismiss")} title="Dismiss" aria-label={`Dismiss ${r.product.sku}`}>
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>

      <RecommendationDrawer
        rec={open}
        onClose={() => setOpen(null)}
        onChanged={(u) => {
          replace(u);
          setOpen(null);
        }}
      />
    </>
  );
}
