# FORESIGHT — MVP Scope (Design-Partner Demo)

**Goal:** the smallest working slice that proves the core value prop end to end — a business uploads real sales history and gets back specific, explainable "order this much, by this date" recommendations that beat their own gut-feel or spreadsheet — so you have something to put in front of a real prospect and negotiate from. Not v1.0. Not production-ready. A convincing, honest demo you can run on one or two design-partner datasets.

Everything below is drawn from your own FR/NFR doc's IDs, so it stays traceable back to the full spec — nothing here contradicts it, it's a subset.

---

## The golden path

This is the one flow the MVP has to nail, start to finish:

1. Sign up, create a tenant → 2. Upload a sales history CSV → 3. Map columns → 4. See a data quality report → 5. Enter basic product/supplier/location master data → 6. Enter current stock on hand → 7. Run a forecast → 8. Get a ranked reorder list with a plain-English explanation per line → 9. Approve/edit/dismiss → 10. Export the approved list → 11. See a portfolio dashboard and one SKU's forecast chart.

If a prospect can do all 11 on their own data in a working session, you have a demo. Everything else in the FR/NFR doc is there to make that flow safe, scalable, or compliant at production volume — real work, but not what gets you into a room.

---

## In scope for MVP

### Auth & tenancy (minimal)
- FR‑001, FR‑003 (collapse to two roles: Owner, Purchasing Manager — skip Location Manager/Viewer for now)
- FR‑006 (cross-tenant isolation) — **keep this even in MVP.** It's cheap to do correctly at the schema level from day one (Postgres RLS, per the SRS) and brutally expensive to retrofit. Skipping it now to save a week risks the whole architecture later.
- Skip: FR‑002 email verification, FR‑004 invite flow, FR‑010 TOTP — single Owner login is enough for a demo tenant you provision yourself.

### Data import (core only)
- FR‑020, FR‑022, FR‑024, FR‑025, FR‑026, FR‑027, FR‑029
- Simplify FR‑021: support UTF‑8 CSV/XLSX only, defer Latin‑1/Windows‑1252 auto-detect
- Skip: FR‑023 saved mapping templates (map once by hand per demo), FR‑028 returns-netting (flag but don't net for v0), FR‑032 Shopify connector

### Master data (thin)
- FR‑040 (product master, flat), FR‑042/FR‑043 (supplier + lead time, tenant default), FR‑044 (location with lat/long, required for weather)
- Skip: FR‑041 category hierarchy (flat list is fine for a demo catalogue), FR‑045 per-product overrides, FR‑046 custom attributes

### Forecasting (real, but simplified)
- FR‑050, FR‑051 (quantile forecast, this is the whole product — don't cut it)
- FR‑052, FR‑053 (baseline + fallback — also don't cut; "beats their gut feel" *is* the pitch)
- FR‑055 (Fourier seasonality)
- FR‑056, FR‑058 — simplify FR‑057: climatological normals only for v0, defer the 16-day live forecast blend
- FR‑064 (record model/feature version — cheap now, expensive to bolt on later, keep it)
- Skip: FR‑054 intermittent-demand routing (Croston/SBA) — flag lumpy series as low-confidence instead of a separate model, FR‑059–061 stockout-censoring correction, FR‑062 custom events, FR‑063 scheduled retraining (run on demand for a demo), FR‑065, FR‑066

### Accuracy & explanation (keep — this is the trust layer)
- FR‑070, FR‑071, FR‑073 (backtest vs. seasonal-naive baseline — this number is your sales pitch)
- FR‑074, FR‑075 (the explanation object — this is what makes a Purchasing Manager trust the tool instead of overriding it)
- Skip: FR‑072 ABC/XYZ-segmented accuracy reporting

### Replenishment (core)
- FR‑080, FR‑081, FR‑083, FR‑084, FR‑085, FR‑086, FR‑087, FR‑089
- Skip: FR‑082 lead-time variability (use the documented default CV for everyone), FR‑088 supplier grouping/filtering, FR‑090–092 reason codes & override analysis, FR‑093 bulk approval, FR‑095 MOV flagging

### Alerts (one, not the system)
- A single alert type: projected stockout — in-app only, no digest logic, no snoozing
- Skip: FR‑100 (full set), FR‑101–106 — the alerting *system* is v1.0 work, not MVP work

### Dashboard & views
- FR‑110 (portfolio dashboard), FR‑111 (SKU detail chart with q10–q90 band)
- Skip: FR‑112 censored-period marking, FR‑113 excess-stock report, FR‑114 ABC/XYZ, FR‑117 cross-location comparison

### Export
- FR‑094, CSV only

### Explicitly deferred wholesale (not v0 at all)
- FR‑007/008 audit log, all of Part B NFRs (99.5% uptime, load targets, backup/DR, structured logging, runbooks, legal/compliance export) — these are what makes v1.0 *sellable and safe at scale*, not what makes it *demoable*. You'll build these for real before the first paying customer's data goes in, but they don't block a design-partner demo.

---

## What this leaves you with

A working system where a real prospect uploads their actual sales history and gets back a reorder list they didn't have yesterday, with a number showing it beats their current method. That's the whole negotiation opener. Roughly 45–50 of the ~140 FRs, concentrated almost entirely in the forecasting/replenishment core rather than spread thin across every feature.

## Suggested sequencing once you start scaffolding

1. **Skeleton**: tenant + auth + RLS + product/supplier/location tables (this is the architecture everything else sits on — get it right once)
2. **Import → validate → commit** pipeline
3. **Baseline forecast** (seasonal-naive + moving average) running end to end, stored, displayed — this alone gets you a chart and a number
4. **LightGBM quantile model** + weather (climatological) + Fourier seasonality, with fallback-to-baseline logic
5. **Safety stock → ROP → recommendation** calculation + explanation object
6. **Recommendation list UI** (approve/edit/dismiss) + portfolio dashboard + SKU detail view
7. **Export + one alert type**
8. Pick a real (or realistic synthetic) dataset and run the whole loop against it before you demo anything

Steps 3–4 are the highest-risk, highest-value work — get a forecast number on screen as early as possible, even against synthetic data, so you're not discovering ML problems in week 6.

---

## Cuts worth revisiting once you have a design partner

If a prospect's first reaction is "how do I trust this," FR‑070/071/073/074/075 (backtest + explanations) already cover that. If it's "can I connect my POS," that's when FR‑032 (Shopify) earns its place — not before someone asks.
