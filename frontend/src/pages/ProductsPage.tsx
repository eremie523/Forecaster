import { Boxes, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Card, EmptyState, ErrorBanner, LoadingBlock, PageHeader } from "../components/ui";
import { fetchProducts, fetchStock } from "../lib/api";
import { fmtInt, fmtMoney } from "../lib/format";
import { useAsync } from "../lib/useAsync";

export default function ProductsPage() {
  const navigate = useNavigate();
  const products = useAsync(fetchProducts, []);
  const stock = useAsync(fetchStock, []);
  const [query, setQuery] = useState("");

  const stockBy = useMemo(() => {
    const m = new Map<string, { onHand: number; onOrder: number; locations: number }>();
    for (const s of stock.data ?? []) {
      const cur = m.get(s.product_id) ?? { onHand: 0, onOrder: 0, locations: 0 };
      m.set(s.product_id, { onHand: cur.onHand + s.on_hand, onOrder: cur.onOrder + s.on_order, locations: cur.locations + 1 });
    }
    return m;
  }, [stock.data]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (products.data ?? []).filter((p) => !q || [p.sku, p.name, p.category ?? "", p.supplier?.name ?? ""].some((s) => s.toLowerCase().includes(q)));
  }, [products.data, query]);

  return (
    <>
      <PageHeader
        title="Products"
        description="Your catalogue with suppliers, lead times and current stock. Open a product to see its forecast."
        actions={
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <input className="input pl-9" placeholder="Search products…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        }
      />
      <Card bodyClassName="overflow-x-auto">
        {products.loading ? (
          <LoadingBlock />
        ) : products.error ? (
          <div className="p-5"><ErrorBanner message={products.error} onRetry={products.reload} /></div>
        ) : rows.length === 0 ? (
          <EmptyState icon={Boxes} title={query ? "No matches" : "No products yet"} action={!query && <Link to="/data" className="btn-primary">Import products</Link>}>
            {query ? "Try a different search." : "Import your product master file to get started."}
          </EmptyState>
        ) : (
          <table className="table-base">
            <thead>
              <tr>
                <th>Product</th>
                <th className="hidden md:table-cell">Category</th>
                <th className="hidden lg:table-cell">Supplier</th>
                <th className="hidden text-right sm:table-cell">Lead time</th>
                <th className="hidden text-right lg:table-cell">Price</th>
                <th className="text-right">On hand</th>
                <th className="hidden text-right md:table-cell">On order</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const s = stockBy.get(p.id);
                return (
                  <tr key={p.id} onClick={() => navigate(`/products/${p.id}`)} className="cursor-pointer hover:bg-slate-50">
                    <td>
                      <div className="font-medium text-slate-900">{p.name}</div>
                      <div className="font-mono text-xs text-slate-500">{p.sku}</div>
                    </td>
                    <td className="hidden text-slate-600 md:table-cell">{p.category ?? "—"}</td>
                    <td className="hidden text-slate-600 lg:table-cell">{p.supplier?.name ?? <span className="text-slate-400">None</span>}</td>
                    <td className="num hidden text-right text-slate-600 sm:table-cell">
                      {p.supplier?.lead_time_days != null ? `${p.supplier.lead_time_days} d` : <span className="text-slate-400">default</span>}
                    </td>
                    <td className="num hidden text-right text-slate-600 lg:table-cell">{fmtMoney(p.unit_price)}</td>
                    <td className="num text-right font-medium">{s ? fmtInt(s.onHand) : <span className="text-slate-400">—</span>}</td>
                    <td className="num hidden text-right text-slate-600 md:table-cell">{s ? fmtInt(s.onOrder) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
