"use client";

import { useMemo } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { TriangleAlert } from "lucide-react";
import { editorTheme } from "@/components/editor-theme";
import { proseHighlight, proseTheme } from "./instructions-editor";
import { SECTIONS, type Change, type Danger } from "@/lib/builder/diff";
import { useT } from "@/lib/i18n";

const mergeTheme = EditorView.theme({
  "&.cm-editor .cm-content": { fontSize: "12.5px", padding: "10px 4px" },
  ".cm-changedLine": { backgroundColor: "rgba(52,211,153,0.08) !important" },
  ".cm-changedText": { background: "rgba(52,211,153,0.28) !important" },
  ".cm-deletedChunk": { backgroundColor: "rgba(255,107,107,0.08) !important" },
  ".cm-deletedChunk del": { textDecoration: "none", background: "rgba(255,107,107,0.25)" },
});

/** Line-by-line text diff against the active version (unified @codemirror/merge view). */
export function TextDiff({ before, after, testId }: { before: string; after: string; testId: string }) {
  const ext = useMemo(() => [markdown(), EditorView.lineWrapping, EditorState.readOnly.of(true), proseTheme, proseHighlight, mergeTheme, unifiedMergeView({ original: before, mergeControls: false, gutter: false })], [before]);
  return (
    <div className="overflow-hidden rounded-xl border border-input" data-testid={testId}>
      <CodeMirror value={after} editable={false} theme={editorTheme} basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false }} extensions={ext} />
    </div>
  );
}

export function DiffView({ baseVersion, dangers, changes, texts }: { baseVersion: number | null; dangers: Danger[]; changes: Change[]; texts: { label: string; before: string; after: string }[] }) {
  const t = useT();
  const bySection = SECTIONS.map((s) => ({ ...s, items: changes.filter((c) => c.section === s.key) })).filter((s) => s.items.length);
  return (
    <div className="space-y-5" data-testid="diff">
      <p className="text-xs text-muted-foreground">{baseVersion ? t("Черновик против действующей версии v{version}", { version: baseVersion }) : t("Первая версия: всё содержимое новое")}</p>
      <section>
        <p className="mb-2 flex items-center gap-2 text-sm font-medium">
          <TriangleAlert className="h-4 w-4 text-amber-300" /> {t("Стало опаснее")}
        </p>
        {dangers.length ? (
          <ul className="space-y-1.5 rounded-xl border border-amber-300/30 bg-amber-300/5 px-4 py-3" data-testid="dangers">
            {dangers.map((d, i) => (
              <li key={i} className="text-sm text-amber-100" data-testid="danger" data-code={d.code}>
                {d.text}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="dangers-empty">
            {t("Ничего — автор с правом публикации публикует сам.")}
          </p>
        )}
      </section>
      {bySection.length === 0 ? <p className="text-sm text-muted-foreground">{t("Отличий нет.")}</p> : null}
      {bySection.map((s) => (
        <section key={s.key} data-testid="diff-section">
          <p className="mb-1.5 text-xs tracking-wide text-muted-foreground uppercase">{t(s.label)}</p>
          <ul className="space-y-1">
            {s.items.map((c, i) => (
              <li key={i} className="text-sm" data-testid="diff-change">
                <span>{c.label}</span>
                {c.before !== undefined || c.after !== undefined ? (
                  <span className="text-muted-foreground">
                    {": "}
                    {c.before !== undefined ? <span className="text-destructive line-through decoration-destructive/50">{c.before}</span> : null}
                    {c.before !== undefined && c.after !== undefined ? " → " : null}
                    {c.after !== undefined ? <span className="text-emerald-300">{c.after}</span> : null}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {texts.map((x) => (
        <section key={x.label}>
          <p className="mb-1.5 text-xs tracking-wide text-muted-foreground uppercase">{x.label}</p>
          <TextDiff before={x.before} after={x.after} testId="text-diff" />
        </section>
      ))}
    </div>
  );
}
