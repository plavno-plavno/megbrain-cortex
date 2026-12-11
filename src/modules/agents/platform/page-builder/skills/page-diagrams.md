# HTML Technical & Architecture Diagrams (`page-diagrams`)

Create crisp inline-SVG diagrams inside HTML — system architectures, microservice maps, deployment topologies, data-flow diagrams, sequence diagrams, state machines, and dependency graphs.

## When to use this skill

- "Diagram / visualize / map our architecture, services, or infrastructure"
- "Show how requests, events, or data flow through X"
- "Draw a flowchart, sequence diagram, state machine, or dependency graph"
- Any spatial or relational explanation where boxes, layers, arrows, and boundaries clarify structure better than prose

## Output requirements

- Render diagrams as semantic inline `<svg viewBox="...">` using Page Kit `DiagramNode`, `Legend`, `Section`, `Callout`, and `Footer`.
- Never embed screenshots or ASCII art.
- Include a clear **Legend** whenever shapes, colors, or line styles carry meaning.
- Pair every diagram with a concise explanatory caption/notes underneath.
- For complex systems (> ~12 nodes), split into multi-zoom diagrams (System map → Zone deep-dives → Key flows) with anchor links (`scroll-margin-top` set) rather than one overcrowded canvas.

## Diagram types & conventions

- **Microservice & system architecture**: group services into bounded zones around owned data stores; distinguish internal vs third-party nodes; mark ownership and failure modes / SPOFs with margin notes.
- **Deployment topology**: regions, clusters, queues, caches, databases, ingress points.
- **Flowchart / data-flow**: stages, decision branches, payload/queue boundaries labeled on edges.
- **Sequence diagram**: vertical lifelines per actor, numbered horizontal arrows flowing top-to-bottom.
- **State machine**: clear state nodes, labeled transition edges with trigger + side effect.
- **Dependency graph**: layered by depth; highlight cycles clearly with warning styling + text label.

### Visual vocabulary
- **Edge styles**: solid = synchronous request/response; dashed = async event/queue; dotted = optional/fallback; bold = hot path.
- **Shapes**: rectangle = service/component; cylinder = database/store; pill/hexagon = queue/topic; cloud/dashed frame = external system.
- **Color**: encode one dimension consistently (by domain, criticality tier, or owning team) — max 3–4 colors plus neutrals, never purely decorative.

## Preventing SVG text overflow (mandatory)

SVG `<text>` does not auto-wrap. To prevent clipped or overlapping labels:
1. Use `DiagramNode` or `<foreignObject>` with `word-wrap: break-word; overflow-wrap: anywhere` and `padding >= 8px` for any label longer than ~12 characters or multi-line content.
2. For short fixed `<text>` labels, size the container width `>= label.length * 8.5 + 32` px (at 14px font) and ensure every `<text>` stays strictly inside its bounding box and `viewBox`.
3. Keep at least a `40px` gap between adjacent nodes.
4. Place a solid background `<rect>` behind edge labels so text never collides with crossing lines.

## Anti-patterns

- Text overflowing shapes or colliding with neighboring nodes/arrows.
- "Box of arrows" with no legend or unlabeled edges.
- Cramming 20+ nodes into one unreadable SVG instead of multi-zoom sections.
- Showing only the happy path while hiding async boundaries or failure modes.

## Page Kit & offline HTML foundation

- Build exclusively with React + Tailwind CSS + Page Kit (`src/kit/`) inside the sandbox; output compiles to a single self-contained HTML file (≤ 10 MiB).
- Zero external network requests: no CDN scripts, no external stylesheets, no remote fonts, no external image URLs.
- Complete document shell (`<!doctype html>`, `<html lang>`, `<meta charset="utf-8">`, `<meta name="viewport">`, `<title>`).
- Responsive layout: SVG scales cleanly via `viewBox`, and multi-column side panels collapse to a single column below 700px with zero horizontal overflow.
- Never use persistent browser storage or unsafe raw HTML injection; render all text safely through React JSX.
- Accessible (WCAG AA contrast, keyboard focus indicators, status conveyed by label/shape as well as color), print-readable (`@media print`), and dated in `<Footer>` with `<time datetime="...">`.
