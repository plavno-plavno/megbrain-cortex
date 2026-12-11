# HTML Timeline & Roadmap Views (`page-timeline`)

Build visual HTML timelines and roadmaps with horizontal lanes, status badges, milestone markers, dependency indicators, and interactive item inspection — ideal for quarterly roadmaps, sprint plans, release histories, project retrospectives, and incident timelines.

## When to use this skill

- "Make a roadmap / timeline / Gantt chart for X"
- "Plan the next quarter / 6 months / year across teams"
- "Visualize release history, sprint milestones, or project retrospective"
- "Map an incident timeline from detection through resolution"
- Any narrative where time order, durations, and milestones are central

## Output requirements

- Use Page Kit components (`Timeline`, `StatusPill`, `Legend`, `ProgressBar`, `Callout`, `Footer`).
- **Desktop (`1440×900`)**: horizontal time axis (left = earlier, right = later) with clear major/minor ticks matching the natural granularity (minutes/hours for incidents, days/weeks for sprints, months/quarters for roadmaps).
- **Mobile (`375×812` and `< 700px`)**: collapse cleanly into a vertical stacked card timeline with zero horizontal overflow.
- Include a clear **"Today" / "Now"** vertical marker whenever the timeline straddles the current date.
- Clickable items expand or display a detail panel with owner, dates, status, dependencies, and notes.

## Core structure

1. **Header** — title, covered time window, summary metrics
2. **Legend (`Legend`)** — explicit mapping for all status colors/shapes and markers
3. **Time axis & lanes (`Timeline`)** — one horizontal lane per team, workstream, or severity track
4. **Bars & milestones** — positioned by start/end dates, tagged with `StatusPill` (color + text label, never color-only)
5. **Dependencies** — selective arrows only for true blocking dependencies or critical path
6. **Detail view** — interactive selection showing full context for any item
7. **Footer (`Footer`)** — visible `<time datetime="...">` last-updated timestamp

## Patterns

- **Forward-looking roadmap**: lanes per workstream, bars sized by estimated duration, status pills (`Planned` / `In Progress` / `At Risk` / `Shipped`), selective dependency arrows, "Today" line.
- **Sprint / release plan**: week/day granularity with owners, deliverables, and completion `ProgressBar`.
- **Release history / retrospective**: past milestones annotated with decisions, incidents, and outcomes.
- **Incident timeline**: minute-level chronological stack showing detection, escalation, mitigation, and resolution alongside user-impact lane.

## Status vocabulary (color + explicit label)

- **On track / Shipped**: green + label
- **At risk / Slipping**: amber + label
- **Blocked / Failed**: red + label
- **Planned / Not started**: neutral outlined + label
- **Cancelled**: muted + strikethrough + label

## Anti-patterns

- Quarter-level estimates disguised with fake day precision.
- Arrows between every adjacent bar instead of real hard dependencies.
- All-green timelines where status indicators lose meaning.
- Status communicated only by color without text or icon.
- Forgetting a date stamp or "Today" marker on an active roadmap.

## Page Kit & offline HTML foundation

- Build exclusively with React + Tailwind CSS + Page Kit (`src/kit/`) inside the sandbox; output compiles to a single self-contained HTML file (≤ 10 MiB).
- Zero external network requests: no CDN scripts, no external stylesheets, no remote fonts, no external image URLs.
- Complete document shell (`<!doctype html>`, `<html lang>`, `<meta charset="utf-8">`, `<meta name="viewport">`, `<title>`).
- Responsive layout collapsing cleanly to vertical cards below 700px without horizontal overflow.
- Never use persistent browser storage or unsafe raw HTML injection; render all text safely through React JSX.
- Accessible (WCAG AA contrast, keyboard focus indicators, status conveyed by label/icon as well as color), print-readable (`@media print`), and dated in `<Footer>` with `<time datetime="...">`.
