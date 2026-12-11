# HTML Specification, RFC & Implementation Plan (`page-spec`)

Build navigable, review-ready HTML specifications, RFCs, technical design documents, architecture proposals, and implementation plans.

## When to use this skill

- "Write a spec / RFC / design document / proposal for X"
- "Explore architectural approaches and tradeoffs for Y"
- "Create an implementation plan with concrete steps and risks"
- Any planning document longer than a screen that will be reviewed by engineers or product stakeholders

## Output requirements

- Use Page Kit components (`Report`, `Section`, `StickyTOC`, `Callout`, `CodeBlock`, `DiagramNode`, `StatusPill`, `ProgressBar`, `Footer`).
- Include a sticky table of contents (`StickyTOC`) for documents with 4+ sections, ensuring every target section has `scroll-margin-top` greater than any sticky header height.
- Render all code examples and API contracts via semantic `CodeBlock` (`<pre><code>`) so reviewers can copy them cleanly.
- Visually highlight **Open Questions**, **Constraints**, and **Non-Goals / Out of Scope** using `Callout` blocks so they are never buried in prose.

## Core structure

Use the sections appropriate to the spec's stage:
1. **Title & one-sentence framing** — scope, status badge (`Draft` / `Proposal` / `Approved`), authors/date
2. **Context & Problem** — what problem is being solved and why now
3. **Goals & Non-Goals (Out of Scope)** — explicit boundaries
4. **Constraints** — security, performance, compatibility, compliance invariants
5. **Approach(es)** — either the chosen design or a structured comparison of 2–5 alternatives (pros, cons, "best when...")
6. **Architecture & Data Flow** — inline SVG diagrams (`DiagramNode`) showing components, boundaries, and sequences
7. **API / Data Contracts** — schemas, endpoints, state transitions in `CodeBlock` and semantic tables
8. **Implementation Plan & Rollout** — ordered phases, migration/rollback strategy, verification checklist
9. **Risks & Open Questions** — prominent callouts for unresolved decisions

## Patterns

- **Single-direction design spec**: lead with the chosen approach and rationale, then detail interfaces, diagrams, failure modes, and rollout plan.
- **N-way design exploration**: present 3–5 distinct approaches in structured cards (`name`, diagram/sketch, pros, cons, fit criteria) with a clear recommendation block.
- **Implementation plan**: phased work breakdown, impacted components, concrete test plan, and rollback criteria.

## Secret hygiene

Never embed real credentials, tokens, or private keys in example payloads or curl snippets — always use `<REDACTED:KIND>` or clearly synthetic example values.

## Anti-patterns

- Burying open questions or non-goals in long unstructured paragraphs.
- Decorative diagrams that repeat prose without adding structural clarity.
- Code blocks rendered as images instead of selectable `<pre><code>`.
- Missing status, date, or rollback considerations on a design proposal.

## Page Kit & offline HTML foundation

- Build exclusively with React + Tailwind CSS + Page Kit (`src/kit/`) inside the sandbox; output compiles to a single self-contained HTML file (≤ 10 MiB).
- Zero external network requests: no CDN scripts, no external stylesheets, no remote fonts, no external image URLs.
- Complete document shell (`<!doctype html>`, `<html lang>`, `<meta charset="utf-8">`, `<meta name="viewport">`, `<title>`).
- Responsive layout collapsing cleanly to a single column below 700px without horizontal overflow.
- Never use persistent browser storage or unsafe raw HTML injection; render all text safely through React JSX.
- Accessible (WCAG AA contrast, keyboard focus indicators, status conveyed by label/icon as well as color), print-readable (`@media print`), and dated in `<Footer>` with `<time datetime="...">`.
