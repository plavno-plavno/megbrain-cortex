"use client";

import CodeMirror from "@uiw/react-codemirror";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { linter, lintGutter } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

/** Тема редактора под консоль: фон карточки, моноширинный шрифт, фиолетовый акцент. */
const theme = EditorView.theme(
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
const highlight = HighlightStyle.define([
  { tag: t.propertyName, color: "#b9a6ff" },
  { tag: t.string, color: "#e5e5e5" },
  { tag: [t.number, t.bool, t.null], color: "#7dd3fc" },
  { tag: t.punctuation, color: "#8a8a8a" },
]);

export function JsonEditor({ value, onChange, readOnly, testId }: { value: string; onChange: (v: string) => void; readOnly?: boolean; testId?: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-input bg-black/40" data-testid={testId}>
      <CodeMirror
        value={value}
        onChange={onChange}
        readOnly={readOnly}
        theme={theme}
        minHeight="320px"
        maxHeight="560px"
        basicSetup={{ foldGutter: true, highlightActiveLine: true, autocompletion: false, searchKeymap: true }}
        extensions={[json(), linter(jsonParseLinter()), lintGutter(), syntaxHighlighting(highlight)]}
      />
    </div>
  );
}
