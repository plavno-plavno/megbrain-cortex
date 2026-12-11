# HTML Data Explorer & Analytics Dashboard (`page-analytics`)

Build interactive self-contained HTML analytics dashboards and data explorers for CSV, JSON, log, metric, and tabular datasets — complete with KPI cards, live faceted filters, ECharts SVG visualizations, sortable tables, and row detail inspection.

## When to use this skill

- "Analyze / explore this CSV, JSON, spreadsheet, or log data"
- "Build a dashboard / KPI view / chart breakdown of X"
- "Show trends, anomalies, or A/B test metrics for Y"
- Any ad-hoc or shareable analytical view backed by structured datasets

## Output requirements

- Use Page Kit components (`Dashboard`, `KpiCard`, `Chart`, `DataTable`, `FilterBar`, `StatusPill`, `Legend`, `Footer`).
- Bake the dataset directly into the page bundle (no runtime `fetch` calls). All filtering, searching, sorting, and re-aggregation happen live in browser memory.
- **Explicit row-count disclosure**: always show total row count and active filtered count. If displaying a subset/slice of a larger dataset, explicitly display a truncation notice such as «Показано N из M» / "Showing N of M" — never silently truncate.
- **Charts**: use Page Kit `Chart` (bundled Apache ECharts SVG renderer) with clear axis titles, units, non-overlapping labels, and responsive resize. Never load Chart.js/D3 from a CDN.

## Redact secrets before embedding (mandatory)

The single-file HTML carries the full embedded dataset — filters only hide rows from view, not from the bundle. Before embedding any rows:
1. Scan credential-like field names (`password`, `passwd`, `secret`, `token`, `api_key`, `authorization`, `cookie`, `private_key`, `client_secret`, `access_key`).
2. Scan values regardless of column name for keys, JWTs (`eyJ...`), PEM private keys, `Bearer`/`Basic` auth headers, and credentials inside URLs (`scheme://user:pass@host`).
3. Replace each match with a stable indexed placeholder (`<REDACTED:TOKEN#1>`, `<REDACTED:JWT#2>`) so group-bys and cardinality remain intact without exposing real secrets.
4. Note what categories were redacted in the summary.

## Core structure

1. **Header** — dataset title, total row count, covered time range, and disclosure that the dataset is embedded locally
2. **Filter bar (`FilterBar`)** — live search + categorical facets + active filter count + "Clear all filters" button (no "Apply" button)
3. **KPI summary strip (`KpiCard`)** — counts, sums, deltas, or rates that dynamically recompute as filters change
4. **Visualizations (`Chart`)** — bar, line, area, scatter, or breakdown charts updating live with active filters
5. **Interactive table (`DataTable`)** — sortable columns, pagination for large tables (> 200 rows), click-to-inspect detail drawer/panel
6. **Footer (`Footer`)** — generation timestamp `<time datetime="...">` and data source attribution

## Patterns

- **Filterable table**: multi-facet filtering (AND across facets, OR within a facet), sortable headers, visible match count, expandable row details.
- **Time-series explorer**: metric trend chart up top with range/period selector, detailed event table below.
- **A/B or cohort dashboard**: variant KPI cards with sample size, conversion/lift, and status badges (`StatusPill` with text + color).
- **Interactive chart explorer**: metric/dimension switchers that update the SVG chart immediately.

## Behavior verification

Always include `page.behave` scenarios exercising:
- applying a filter/search and asserting the KPI and visible table row count update;
- clearing filters and verifying the full count returns;
- sorting a column or opening a row detail view.

## Anti-patterns

- Silent truncation without a visible "Showing N of M" indicator.
- Charts missing axis labels, units, or with colliding tick labels.
- Requiring an "Apply" button for filters instead of instant updates.
- Embedding live tokens, cookies, or passwords in raw logs/records.

## Page Kit & offline HTML foundation

- Build exclusively with React + Tailwind CSS + Page Kit (`src/kit/`) inside the sandbox; output compiles to a single self-contained HTML file (≤ 10 MiB).
- Zero external network requests: no CDN scripts, no external stylesheets, no remote fonts, no external image URLs. Use bundled Apache ECharts (SVG renderer) and bundled fonts.
- Complete document shell (`<!doctype html>`, `<html lang>`, `<meta charset="utf-8">`, `<meta name="viewport">`, `<title>`).
- Responsive layout collapsing cleanly to a single column below 700px without horizontal overflow.
- Never use persistent browser storage or unsafe raw HTML injection; render all text safely through React JSX.
- Accessible (WCAG AA contrast, keyboard focus indicators, status conveyed by label/icon as well as color), print-readable (`@media print`), and dated in `<Footer>` with `<time datetime="...">`.
