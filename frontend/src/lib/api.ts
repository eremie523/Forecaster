import axios, { AxiosError } from "axios";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";

export const api = axios.create({ baseURL: API_BASE_URL });

// FR-001/003 (MVP subset) -- token lives in localStorage for dev convenience.
// Revisit before anything beyond a design-partner demo touches this (an
// httpOnly cookie is the production-grade version).
const TOKEN_KEY = "foresight_token";

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}
export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

/** Claims from the JWT payload (display only -- the server re-verifies everything). */
export function tokenClaims(): { role: string; exp: number } | null {
  const t = getToken();
  if (!t) return null;
  try {
    return JSON.parse(atob(t.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
}

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Expired/invalid session -> back to login, wherever the user is.
api.interceptors.response.use(undefined, (error: AxiosError) => {
  if (error.response?.status === 401 && !error.config?.url?.startsWith("/auth/")) {
    clearToken();
    if (!location.pathname.startsWith("/login")) location.assign(`/login?next=${encodeURIComponent(location.pathname)}`);
  }
  return Promise.reject(error);
});

/** Human-readable message from the API's `{ detail }` error envelope. */
export function errorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const detail = (err.response?.data as { detail?: unknown } | undefined)?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) return detail.map((d: { msg?: string; loc?: unknown[] }) => `${(d.loc ?? []).slice(1).join(".")}: ${d.msg}`).join("; ");
    if (detail && typeof detail === "object") {
      const d = detail as { detail?: string; reason?: string; missing_fields?: string[] };
      if (d.missing_fields) return `Missing required columns: ${d.missing_fields.join(", ")}`;
      return d.detail ?? d.reason ?? "Request failed";
    }
    if (!err.response) return "Can't reach the server. Is the API running?";
    return `Request failed (${err.response.status})`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Row-level problems from a rejected upload, if any. */
export function rowErrors(err: unknown): { row: number; errors: string[] }[] {
  if (!axios.isAxiosError(err)) return [];
  const detail = (err.response?.data as { detail?: { rows?: { row: number; errors: string[] }[] } })?.detail;
  return detail && typeof detail === "object" && Array.isArray(detail.rows) ? detail.rows : [];
}

// --- Types -----------------------------------------------------------------

export type Method = "lightgbm_quantile" | "baseline_seasonal_naive" | "baseline_moving_average";
export type RunStatus = "pending" | "running" | "forecasted" | "recommending" | "completed" | "failed";
export type RecStatus = "pending" | "approved" | "edited" | "dismissed" | "superseded";

export interface Supplier {
  id: string;
  code: string;
  name: string;
  lead_time_days: number | null;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  case_pack_size: number;
  unit_cost: number | null;
  unit_price: number | null;
  supplier: Supplier | null;
}

export interface Location {
  id: string;
  code: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
}

export interface StockRow {
  product_id: string;
  sku: string;
  location_id: string;
  location_code: string;
  on_hand: number;
  on_order: number;
  snapshot_date: string;
  stale: boolean;
}

export interface Settings {
  name: string;
  country: string;
  default_lead_time_days: number;
  service_level: number;
  review_period_days: number;
  lead_time_cv: number;
}

export interface RunMetrics {
  series?: number;
  eval_days?: number;
  folds?: number;
  chosen_counts?: Record<Method, number>;
  wape?: Record<Method, number | null>;
  bias_of_mean?: Record<Method, number | null>;
  coverage_80?: Record<Method, number | null>;
  wape_selected_in_sample?: number | null;
  wape_selected_holdout?: number | null;
  improvement_vs_seasonal_naive_pct?: number;
  model_band_widen_factor?: number;
  low_confidence_series?: number;
  intermittent_series?: number;
  weather_series?: number;
  top_features?: [string, number][];
  total_seconds?: number;
}

export interface ForecastRun {
  id: string;
  status: RunStatus;
  triggered_by: string;
  horizon_days: number;
  history_end_date: string | null;
  model_version: string;
  feature_set_version: string;
  attempts: number;
  error: string | null;
  metrics: RunMetrics;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface SeriesEvaluation {
  chosen_method: Method;
  mae_model: number | null;
  mae_seasonal: number | null;
  mae_moving_avg: number | null;
  actual_total: number | null;
  eval_points: number;
  coverage_80: number | null;
  history_days: number;
  nonzero_share: number;
  intermittent: boolean;
  low_confidence: boolean;
  product: { id: string; sku: string; name: string };
  location: { id: string; code: string; name: string };
}

export interface Explanation {
  summary: string;
  method: Method;
  method_label: string;
  low_confidence: boolean;
  intermittent: boolean;
  backtest_wape: number | null;
  band_coverage: number | null;
  forecast: {
    start_date: string;
    lead_time_demand: number;
    lead_time_demand_range: [number, number];
    protection_days: number;
    protection_demand: number;
    truncated: boolean;
  };
  stock: { on_hand: number; on_order: number; position: number; snapshot_date: string; stale: boolean; stale_days: number };
  lead_time: { days: number; source: "supplier" | "tenant_default"; supplier: string | null; cv: number };
  review_period_days: number;
  service_level: number;
  z: number;
  sigma: number;
  safety_stock: number;
  order_up_to: number;
  raw_need: number;
  case_pack: number;
  stockout_before_resupply: boolean;
  overdue: boolean;
}

export interface Recommendation {
  rank?: number;
  id: string;
  run_id: string;
  status: RecStatus;
  recommended_quantity: number;
  approved_quantity: number | null;
  safety_stock: number;
  reorder_point: number;
  projected_stockout_date: string | null;
  order_by_date: string | null;
  revenue_at_risk: number;
  explanation: Explanation;
  decided_at: string | null;
  created_at: string;
  product: { id: string; sku: string; name: string; category: string | null; case_pack_size: number; unit_cost: number | null; supplier: { code: string; name: string } | null };
  location: { id: string; code: string; name: string };
}

export interface Alert {
  type: "projected_stockout";
  severity: "critical" | "warning";
  message: string;
  recommendation: Recommendation;
}

export interface Dashboard {
  catalog: { products: number; locations: number; series: number };
  latest_run: { id: string; status: RunStatus; created_at: string; error: string | null } | null;
  forecast: {
    run_id: string;
    history_end_date: string;
    model_version: string;
    accuracy: {
      wape_holdout: number | null;
      wape_in_sample: number | null;
      wape_by_method: Record<Method, number | null> | null;
      improvement_vs_seasonal_naive_pct: number | null;
      band_coverage: Record<Method, number | null> | null;
      chosen_counts: Record<Method, number> | null;
      low_confidence_series: number | null;
    };
  } | null;
  reorder: {
    open_lines: number;
    units: number;
    order_value: number;
    revenue_at_risk: number;
    stockout_alerts: number;
    overdue: number;
    low_confidence: number;
  };
}

export interface SeriesForecast {
  run_id: string;
  history_end_date: string;
  method: Method;
  evaluation: Omit<SeriesEvaluation, "product" | "location" | "history_days" | "nonzero_share"> | null;
  history: { date: string; qty: number }[];
  forecast: { date: string; q10: number; q50: number; q90: number; mean: number }[];
}

export interface QualityReport {
  rows_total: number;
  rows_accepted: number;
  rows_rejected: number;
  rejected_by_reason: Record<string, number>;
  examples_by_reason: Record<string, Record<string, unknown>[]>;
  detected_date_range: [string, string] | null;
  history_depth_days: number | null;
  seasonal_forecasting_enabled: boolean;
  unknown_skus: string[];
  unknown_locations: string[];
}

export interface ImportRecord {
  id: string;
  filename: string;
  status: string;
  rows_accepted: number;
  rows_rejected: number;
  quality_report: QualityReport;
  created_at: string;
}

// --- Calls -----------------------------------------------------------------

export async function login(email: string, password: string): Promise<string> {
  const form = new URLSearchParams({ username: email, password });
  const { data } = await api.post("/auth/login", form, { headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  return data.access_token;
}

export async function signup(companyName: string, email: string, password: string): Promise<string> {
  const { data } = await api.post("/auth/signup", { company_name: companyName, email, password });
  return data.access_token;
}

const get = <T,>(url: string, params?: Record<string, unknown>) => api.get<T>(url, { params }).then((r) => r.data);

export const fetchDashboard = () => get<Dashboard>("/dashboard");
export const fetchSettings = () => get<Settings>("/settings");
export const updateSettings = (body: Partial<Settings>) => api.patch<Settings>("/settings", body).then((r) => r.data);
export const fetchProducts = () => get<Product[]>("/products");
export const fetchLocations = () => get<Location[]>("/locations");
export const fetchSuppliers = () => get<Supplier[]>("/suppliers");
export const fetchStock = () => get<StockRow[]>("/stock");
export const fetchImports = () => get<ImportRecord[]>("/imports");
export const fetchRuns = () => get<ForecastRun[]>("/forecast-runs");
export const fetchRun = (id: string) => get<ForecastRun & { evaluations: SeriesEvaluation[] }>(`/forecast-runs/${id}`);
export const startRun = () => api.post<ForecastRun>("/forecast-runs", {}).then((r) => r.data);
export const fetchSeriesForecast = (productId: string, locationId: string, historyDays = 365) =>
  get<SeriesForecast>("/forecasts", { product_id: productId, location_id: locationId, history_days: historyDays });
export const fetchRecommendations = (status: RecStatus[]) => get<Recommendation[]>("/recommendations", { status: status.join(",") });
export const fetchAlerts = () => get<Alert[]>("/alerts");
export const approveRec = (id: string) => api.post<Recommendation>(`/recommendations/${id}/approve`).then((r) => r.data);
export const dismissRec = (id: string) => api.post<Recommendation>(`/recommendations/${id}/dismiss`).then((r) => r.data);
export const editRecQuantity = (id: string, qty: number) =>
  api.patch<Recommendation>(`/recommendations/${id}/quantity`, { approved_quantity: qty }).then((r) => r.data);
export const refreshRecs = () => api.post("/recommendations/refresh").then((r) => r.data);

export type UploadKind = "suppliers" | "locations" | "products" | "sales" | "stock";
const UPLOAD_PATHS: Record<UploadKind, string> = {
  suppliers: "/imports/master-data/suppliers",
  locations: "/imports/master-data/locations",
  products: "/imports/master-data/products",
  sales: "/imports/sales-history",
  stock: "/imports/stock-snapshots",
};
export async function uploadFile<T = Record<string, unknown>>(kind: UploadKind, file: File): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  return (await api.post<T>(UPLOAD_PATHS[kind], form)).data;
}
export const commitImport = (id: string) => api.post(`/imports/${id}/commit`).then((r) => r.data);

/** Downloads the approved-orders CSV through the authenticated client. */
export async function downloadOrdersCsv(): Promise<void> {
  const res = await api.get("/recommendations/export.csv", { responseType: "blob" });
  const name = /filename="([^"]+)"/.exec(res.headers["content-disposition"] ?? "")?.[1] ?? "purchase-orders.csv";
  const url = URL.createObjectURL(res.data as Blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
