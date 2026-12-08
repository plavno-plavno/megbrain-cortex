"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { Decoration, EditorView, MatchDecorator, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { editorTheme } from "@/components/editor-theme";
import { RISK_LABEL, type Risk } from "@/lib/builder/model";

export interface MentionTool {
  name: string;
  risk: Risk | null;
  connected: boolean;
  group: string;
}

/** Текст инструкций — обычным шрифтом, как поле сообщения клиента; заголовки markdown — жирным, без подчёркивания. */
export const proseTheme = EditorView.theme({
  "&.cm-editor .cm-content": { fontFamily: "var(--font-sans)", fontSize: "14px", lineHeight: "1.65", padding: "14px 6px" },
});
export const proseHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.heading1, fontWeight: "700", fontSize: "1.15em" },
    { tag: [t.heading2, t.heading3, t.heading4], fontWeight: "650" },
    { tag: t.processingInstruction, color: "#5c5c5c" },
    { tag: t.strong, fontWeight: "700" },
    { tag: t.emphasis, fontStyle: "italic" },
    { tag: t.monospace, fontFamily: "var(--font-mono)", color: "#b9a6ff" },
    { tag: t.list, color: "#8a8a8a" },
  ]),
);

const mentionTheme = EditorView.theme({
  ".cm-mention": { color: "#c4b5fd", backgroundColor: "rgba(124,92,255,0.14)", borderRadius: "4px", padding: "0 2px" },
  ".cm-mention-missing": { color: "#fcd34d", backgroundColor: "rgba(252,211,77,0.12)", borderRadius: "4px", padding: "0 2px", textDecoration: "underline dotted" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "#262626", color: "#fff" },
  ".cm-completionDetail": { color: "#8a8a8a", fontStyle: "normal", marginLeft: "8px" },
});

/** Подсветка упоминаний `/инструмент`: подключённые — фиолетовым, неподключённые — жёлтым с подчёркиванием. */
function mentionHighlighter(known: () => Set<string>) {
  const deco = new MatchDecorator({
    regexp: /(?<=^|[\s(«"])\/([a-z0-9][a-z0-9._-]*[a-z0-9])/g,
    decoration: (m) => Decoration.mark({ class: known().has(m[1]) ? "cm-mention" : "cm-mention-missing", attributes: { "data-mention": m[1] } }),
  });
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = deco.createDeco(view);
      }
      update(u: ViewUpdate) {
        this.decorations = deco.updateDeco(u, this.decorations);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/** Подсчёт токенов в Web Worker с задержкой: на экране «≈ N», для DeepSeek это оценка. */
function useTokenCount(text: string): number | null {
  const [count, setCount] = useState<number | null>(null);
  const worker = useRef<Worker | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const w = new Worker(new URL("../../lib/builder/tokens.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<{ id: number; count: number }>) => {
      if (e.data.id === seq.current) setCount(e.data.count);
    };
    worker.current = w;
    return () => w.terminate();
  }, []);
  useEffect(() => {
    const t = setTimeout(() => worker.current?.postMessage({ id: ++seq.current, text }), 400);
    return () => clearTimeout(t);
  }, [text]);
  return count;
}

export function InstructionsEditor({
  value,
  onChange,
  tools,
  readOnly,
  testId,
  minHeight = "360px",
}: {
  value: string;
  onChange?: (v: string) => void;
  tools: MentionTool[];
  readOnly?: boolean;
  testId: string;
  minHeight?: string;
}) {
  const toolsRef = useRef(tools);
  toolsRef.current = tools;
  const tokens = useTokenCount(value);
  const extensions = useMemo(
    () => [
      markdown(),
      EditorView.lineWrapping,
      proseTheme,
      proseHighlight,
      mentionTheme,
      mentionHighlighter(() => new Set(toolsRef.current.filter((t) => t.connected).map((t) => t.name))),
      autocompletion({
        override: [
          (ctx: CompletionContext) => {
            const word = ctx.matchBefore(/(?:^|[\s(«"])\/[a-z0-9._-]*/);
            if (!word) return null;
            const from = word.from + word.text.indexOf("/") + 1;
            return {
              from,
              options: toolsRef.current.map((t) => ({
                label: t.name,
                detail: `${t.risk ? RISK_LABEL[t.risk] : "без класса"}${t.connected ? "" : " · не подключён"}`,
                section: t.group,
                boost: t.connected ? 1 : 0,
              })),
              validFor: /^[a-z0-9._-]*$/,
            };
          },
        ],
      }),
    ],
    [],
  );
  return (
    <div className="overflow-hidden rounded-2xl border border-input bg-card transition-[border-color] duration-500 focus-within:border-white/60" data-testid={testId}>
      <CodeMirror
        value={value}
        onChange={onChange}
        readOnly={readOnly}
        theme={editorTheme}
        minHeight={minHeight}
        basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false, autocompletion: false }}
        extensions={extensions}
      />
      <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-xs text-muted-foreground">
        <span>
          Через <span className="font-mono text-foreground/80">/</span> — упоминание инструмента
        </span>
        <span className="flex-1" />
        <span data-testid={`${testId}-tokens`}>{tokens === null ? "…" : `≈ ${tokens.toLocaleString("ru-RU")} токенов`}</span>
      </div>
    </div>
  );
}
