import React, { type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";

import AppShell from "./components/AppShell";
import { ToastProvider } from "./components/ui";
import { getToken, tokenClaims } from "./lib/api";
import DataPage from "./pages/DataPage";
import ForecastsPage from "./pages/ForecastsPage";
import LoginPage from "./pages/LoginPage";
import OverviewPage from "./pages/OverviewPage";
import ProductDetailPage from "./pages/ProductDetailPage";
import ProductsPage from "./pages/ProductsPage";
import ReorderPage from "./pages/ReorderPage";
import SettingsPage from "./pages/SettingsPage";
import SignupPage from "./pages/SignupPage";
import "./index.css";

function RequireAuth({ children }: { children: ReactNode }) {
  const location = useLocation();
  const claims = tokenClaims();
  const valid = getToken() && claims && claims.exp * 1000 > Date.now();
  if (!valid) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route element={<RequireAuth><AppShell /></RequireAuth>}>
            <Route index element={<OverviewPage />} />
            <Route path="reorder" element={<ReorderPage />} />
            <Route path="products" element={<ProductsPage />} />
            <Route path="products/:productId" element={<ProductDetailPage />} />
            <Route path="forecasts" element={<ForecastsPage />} />
            <Route path="data" element={<DataPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="dashboard" element={<Navigate to="/" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </ToastProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
