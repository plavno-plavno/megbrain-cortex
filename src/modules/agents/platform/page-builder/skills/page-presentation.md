# HTML Slideshow Decks (`page-presentation`)

Build crisp, keyboard-navigable HTML slide decks for presentations, leadership briefings, tech talks, onboarding walkthroughs, and sequential visual narratives.

## When to use this skill

- "Make slides / a presentation / a deck for X"
- "Tech talk / lightning talk / briefing on Y"
- "Onboarding walkthrough deck for Z"
- Any sequential visual narrative meant for screen presentation or async sharing

## Output requirements

- Use Page Kit `SlideDeck` and `Slide` components.
- Keyboard navigation: `ArrowRight` / `Space` for next slide, `ArrowLeft` for previous, `f` for fullscreen, `n` to toggle speaker notes (`<aside>`), `Escape` to exit fullscreen/notes.
- Fixed 16:9 aspect ratio at `1920×1080` (`deck` viewport), letterboxed cleanly, with **zero internal scroll inside any slide**.
- Base body typography `>= 24px` on deck slides so content stays legible from across a room.
- Visible slide counter (e.g. `4 / 12`) and block-level `ProgressBar`.
- URL hash (`#3`) synced to slide index for direct linking.
- Print layout (`@media print`): each `<section class="slide">` prints cleanly as one page per slide without overflow.

## Core structure

1. **Title slide** — headline, subtitle, presenter/team, date (no bullets)
2. **Hook / motivation** — why the audience should care
3. **Body slides** — one core idea per slide
4. **Recap slide** — at most 3 memorable takeaways
5. **Closing / Q&A** — next step or call to action

Keep decks tight: ~10–15 slides for a 15-minute talk; never pad.

## Slide types

- **One-idea slide**: single headline + one focal visual or concise statement readable in 5 seconds.
- **Code slide**: monospace `CodeBlock`, ≤ 10 lines per slide, highlighting key lines.
- **Diagram slide**: large inline SVG with generous spacing and crisp caption.
- **Data / Chart slide**: focused `Chart` (ECharts SVG) or 2–3 `KpiCard` figures with clear units.
- **Comparison slide**: 2–3 structured columns side-by-side.
- **Section break**: bold divider phrase on a high-contrast surface to reset attention.
- **Recap slide**: 3 concise bullets the audience remembers.

## Style direction

Commit to one cohesive visual aesthetic across the whole deck (e.g., Editorial with generous whitespace, Engineering dark/high-contrast with single accent, or Clean Modern corporate). Ensure high contrast suitable for projectors (WCAG AA+).

## Speaker notes & behavior verification

- Put presenter talking points in `<aside>` toggleable via `n`.
- Always test keyboard navigation (`ArrowRight`, `ArrowLeft`, `n`, `Escape`) in `page.behave` scenarios.

## Anti-patterns

- Walls of bullets (> 3 short bullets per slide — split instead).
- Tiny text (`< 24px` body copy) or overflowing slides requiring scroll.
- Decorative animations that delay comprehension.
- Low-contrast palettes that wash out on screens/projectors.

## Page Kit & offline HTML foundation

- Build exclusively with React + Tailwind CSS + Page Kit (`src/kit/`) inside the sandbox; output compiles to a single self-contained HTML file (≤ 10 MiB).
- Zero external network requests: no CDN scripts, no external stylesheets, no remote fonts, no external image URLs. Use bundled fonts and SVG charts (`Chart` with SVG renderer).
- Complete document shell (`<!doctype html>`, `<html lang>`, `<meta charset="utf-8">`, `<meta name="viewport">`, `<title>`).
- Mobile fallback (`375×812`): slides stack or scale cleanly with zero horizontal overflow.
- Never use persistent browser storage or unsafe raw HTML injection; render all text safely through React JSX.
- Accessible (WCAG AA contrast, keyboard focus indicators, status conveyed by label/icon as well as color) and clean print styles (`@media print`).
