import { EditorView } from "@codemirror/view";
import { HighlightStyle } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

/** Тема редактора под консоль: фон карточки, моноширинный шрифт, фиолетовый акцент. */
export const editorTheme = EditorView.theme(
  {
    "&": { backgroundColor: "transparent", color: "var(--foreground)", fontSize: "13px" },
    ".cm-content": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", caretColor: "#fff", padding: "12px 0" },
    ".cm-gutters": { backgroundColor: "transparent", color: "#5c5c5c", border: "none" },
    ".cm-activeLine": { backgroundColor: "rgba(255,255,255,0.03)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "#bdbdbd" },
    "&.cm-focused": { outline: "none" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "rgba(124,92,255,0.35) !important" },
    ".cm-cursor": { borderLeftColor: "#fff" },
    ".cm-tooltip": { backgroundColor: "#111", border: "1px solid #343434", color: "#f5f5f5" },
    ".cm-diagnostic-error": { borderLeftColor: "#ef4444" },
  },
  { dark: true },
);
export const jsonHighlight = HighlightStyle.define([
  { tag: t.propertyName, color: "#b9a6ff" },
  { tag: t.string, color: "#e5e5e5" },
  { tag: [t.number, t.bool, t.null], color: "#7dd3fc" },
  { tag: t.punctuation, color: "#8a8a8a" },
]);

