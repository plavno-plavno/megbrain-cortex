# HTML Weighted Comparison Matrix (`page-comparison`)

Build interactive, sortable, weighted comparison matrices for evaluating 2+ named candidates across multiple criteria — libraries, vendors, architectures, products, or implementation approaches.

## When to use this skill

- "Compare X, Y, and Z" (vendors, tools, libraries, designs, plans)
- "Help decide between A and B" / "Build vs. buy evaluation"
- Any evaluative comparison with named options and multi-axis selection criteria

## Output requirements

- Use Page Kit components (`WeightedMatrix`, `StatusPill`, `Callout`, `Legend`, `Footer`).
- **Interactive matrix**: candidates as rows, criteria as columns, per-criterion score cells, and a live-computed **Total** column.
- **Local adjustable weights**: weight sliders or numeric controls per criterion that automatically normalize to `1.0` (100%), recompute totals, re-rank rows, and update the **Verdict** pane in real time — strictly local viewing interactivity (no submit/round-trip button).
- **Hard requirements (pass/fail)**: surface mandatory constraints prominently; a failed hard requirement must clearly mark the candidate as disqualified (`StatusPill` with text + style) rather than hiding it inside a weighted average.
- **Per-cell rationale**: every score cell includes an expandable note or tooltip explaining *why* that score was given.

## Core structure

1. **Header** — decision framing, candidates compared, scoring scale (e.g. `0–10`)
2. **Verdict & sensitivity panel (`Callout`)** — live summary showing the current top-ranked candidate under active weights, any hard-requirement disqualifications, and sensitivity notes ("Option B wins when Performance ≥ 35%")
3. **Weighted matrix (`WeightedMatrix`)** — criterion headers with live weight controls (summing to 100%), pass/fail constraint row(s), scored cells with rationales, live-sorted totals
4. **Candidate breakdown cards** — concise pros, cons, and best-fit summary per candidate
5. **Sources & footer (`Footer`)** — benchmark/document citations and `<time datetime="...">` timestamp

## Patterns

- **Vendor / product selection**: criteria covering price, features, SLA, security/compliance (pass/fail), integration effort.
- **Library / technology evaluation**: bundle size, performance, ecosystem, maintenance health, license, stack compatibility.
- **Architecture comparison**: delivery time, operational complexity, scalability, team familiarity, extensibility.

## Behavior verification

Always include `page.behave` scenarios testing:
- adjusting a criterion weight slider and asserting the normalized weights sum to 100% and totals/verdict update;
- expanding a cell rationale or resetting weights to defaults.

## Anti-patterns

- Scores without written rationale.
- Weights that fail to normalize to 100%.
- Hiding hard-requirement disqualifications behind a high average score.
- Adding a submit/send-back button (this skill operates purely as an interactive viewing/decision explorer).

## Page Kit & offline HTML foundation

- Build exclusively with React + Tailwind CSS + Page Kit (`src/kit/`) inside the sandbox; output compiles to a single self-contained HTML file (≤ 10 MiB).
- Zero external network requests: no CDN scripts, no external stylesheets, no remote fonts, no external image URLs.
- Complete document shell (`<!doctype html>`, `<html lang>`, `<meta charset="utf-8">`, `<meta name="viewport">`, `<title>`).
- Responsive layout collapsing cleanly below 700px (horizontal table wrap or stacked candidate comparison cards) with zero page horizontal overflow.
- Never use persistent browser storage or unsafe raw HTML injection; render all text safely through React JSX.
- Accessible (WCAG AA contrast, keyboard-operable sliders/controls with visible focus, status conveyed by label/icon as well as color), print-readable (`@media print`), and dated in `<Footer>` with `<time datetime="...">`.
