"use client";

import { useEffect, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import { ArrowUp, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Markdown } from "@/lib/markdown";
import type { BuilderForm, Policy } from "@/lib/builder/model";
import type { Issue } from "@/lib/builder/states";
import { useBuilder } from "./context";

/** Conversation message in AI SDK format — the screen stores the conversation and sends it in full on every step. */
type ModelMessage = { role: "user" | "assistant" | "tool"; content: unknown };
interface ToolCall {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}
interface StepResult {
  messages: ModelMessage[];
  toolCalls: ToolCall[];
  text: string;
  model: { provider: string; id: string };
}
/** Feed item: user message, assistant reply, or form edit. */
type Line = { kind: "user" | "assistant"; text: string } | { kind: "action"; text: string; ok: boolean };

const MAX_STEPS = 8;

/**
 * Builder assistant on the right: the user describes what they need, the model calls edit tools, and the screen
 * applies them to the form — changes appear on the left immediately, auto-save persists the draft, and the same validation runs.
 */
export function AssistantPanel({ agentId, issues }: { agentId: string; issues: Issue[] }) {
  const { t, lang } = useI18n();
  const { getValues, setValue } = useFormContext<BuilderForm>();
  const { catalog, models, readOnly } = useBuilder();
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const messages = useRef<ModelMessage[]>([]);
  const end = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);
  const historyUrl = `/admin/agents/${encodeURIComponent(agentId)}/draft/assist/history`;

  // Conversation is stored on the server (per admin and agent) and survives page reloads.
  useEffect(() => {
    let live = true;
    api<{ messages: ModelMessage[]; lines: Line[] }>(historyUrl)
      .then((h) => {
        if (!live) return;
        messages.current = h.messages;
        setLines(h.lines);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [historyUrl]);

  const persist = async (next: Line[]) => {
    try {
      await api(historyUrl, { method: "PUT", body: { messages: messages.current, lines: next } });
    } catch {
      setError(t("Не удалось сохранить разговор с помощником"));
    }
  };

  const reset = async () => {
    messages.current = [];
    setLines([]);
    setError(null);
    await persist([]);
  };
  useEffect(() => {
    // Omit return: in modern browsers scrollIntoView returns a Promise, which React would treat as a cleanup function.
    void end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [lines, busy]);

  const opts = { shouldDirty: true, shouldValidate: true, shouldTouch: true } as const;
  const known = new Map(catalog.flatMap((g) => g.tools).map((x) => [x.key, x]));

  /** Form edit triggered by a tool call; any error is returned to the model so it can self-correct. */
  const apply = (c: ToolCall): { ok: boolean; result: unknown; label: string } => {
    const f = getValues();
    const i = c.input;
    switch (c.toolName) {
      case "set_basics":
        if (typeof i.title === "string") setValue("title", i.title, opts);
        if (typeof i.description === "string") setValue("description", i.description, opts);
        return { ok: true, result: "ok", label: t("Изменено: основное") };
      case "set_instructions":
        setValue("instructions", String(i.text ?? ""), opts);
        return { ok: true, result: "ok", label: t("Изменено: инструкции") };
      case "upsert_skill": {
        const s = { name: String(i.name), description: String(i.description ?? ""), text: String(i.text ?? "") };
        const has = f.skills.some((x) => x.name === s.name);
        setValue("skills", has ? f.skills.map((x) => (x.name === s.name ? s : x)) : [...f.skills, s], opts);
        return { ok: true, result: "ok", label: t("Навык {name}", { name: s.name }) };
      }
      case "remove_skill":
        setValue(
          "skills",
          f.skills.filter((x) => x.name !== i.name),
          opts,
        );
        return { ok: true, result: "ok", label: t("Удалён навык {name}", { name: String(i.name) }) };
      case "set_tools": {
        const add = (i.add as { key: string; approval?: Policy }[] | undefined) ?? [];
        const remove = (i.remove as string[] | undefined) ?? [];
        const bad = add.filter((a) => !known.get(a.key)?.risk).map((a) => a.key);
        const next = f.tools.filter((x) => !remove.includes(x.key));
        for (const a of add) {
          if (bad.includes(a.key)) continue;
          const at = next.findIndex((x) => x.key === a.key);
          const tool = { key: a.key, approval: a.approval ?? "never" };
          if (at >= 0) next[at] = tool;
          else next.push(tool);
        }
        setValue("tools", next, opts);
        const label = t("Инструменты: +{add} −{remove}", { add: add.length - bad.length, remove: remove.length });
        return bad.length ? { ok: false, result: { error: "not in catalog or has no risk class", keys: bad }, label } : { ok: true, result: "ok", label };
      }
      case "set_model": {
        const m = models.find((x) => x.provider === i.provider && x.id === i.id);
        if (!m) return { ok: false, result: { error: "model is not available" }, label: t("Модель не найдена") };
        setValue("model", { provider: m.provider, id: m.id }, opts);
        return { ok: true, result: "ok", label: t("Модель: {model}", { model: m.label }) };
      }
      case "set_limits":
        setValue("limits", { ...f.limits, ...(i as Partial<BuilderForm["limits"]>) }, opts);
        return { ok: true, result: "ok", label: t("Изменено: лимиты") };
      case "set_starters":
        setValue("starters", (i.starters as string[]) ?? [], opts);
        return { ok: true, result: "ok", label: t("Изменено: примеры") };
      default:
        return { ok: false, result: { error: "unknown tool" }, label: c.toolName };
    }
  };

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy || readOnly || !loaded) return;
    setInput("");
    setError(null);
    setBusy(true);
    let feed: Line[] = [...lines, { kind: "user", text: q }];
    const show = (more: Line[]) => {
      feed = [...feed, ...more];
      setLines(feed);
    };
    setLines(feed);
    messages.current = [...messages.current, { role: "user", content: q }];
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const { instructions, ...rest } = getValues();
        const r = await api<StepResult>(`/admin/agents/${encodeURIComponent(agentId)}/draft/assist`, {
          method: "POST",
          body: { messages: messages.current, form: { ...rest, instructions }, issues: issues.map((x) => ({ path: x.path, message: x.message })), lang },
        });
        setModel(`${r.model.provider}/${r.model.id}`);
        messages.current = [...messages.current, ...r.messages];
        if (r.text.trim()) show([{ kind: "assistant", text: r.text.trim() }]);
        if (!r.toolCalls.length) break;
        const results = r.toolCalls.map((c) => ({ c, ...apply(c) }));
        show(results.map((x) => ({ kind: "action" as const, text: x.label, ok: x.ok })));
        messages.current = [
          ...messages.current,
          {
            role: "tool",
            content: results.map((x) => ({ type: "tool-result", toolCallId: x.c.toolCallId, toolName: x.c.toolName, output: x.ok ? { type: "json", value: x.result } : { type: "error-json", value: x.result } })),
          },
        ];
        await persist(feed);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Помощник не ответил"));
    } finally {
      // Conversation is saved even on model error so the user's prompt is not lost.
      await persist(feed);
      setBusy(false);
    }
  };

  const ideas = [t("Опиши агента, которого хочешь собрать, — я заполню форму."), t("Подключи нужные инструменты и выбери согласования для опасных."), t("Проверь инструкции и исправь ошибки проверки.")];

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="assistant">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-3" data-testid="assistant-lines">
        {lines.length > 0 && !readOnly ? (
          <div className="flex justify-end">
            <button type="button" onClick={() => void reset()} disabled={busy} className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50" data-testid="assistant-reset">
              <RotateCcw className="h-3.5 w-3.5" /> {t("Новый разговор")}
            </button>
          </div>
        ) : null}
        {!loaded ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          </p>
        ) : lines.length === 0 ? (
          <div className="space-y-3 pt-1">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Sparkles className="h-4 w-4" /> {t("Помощник конструктора")}
            </p>
            <p className="text-sm text-muted-foreground">{t("Пишите, что нужно изменить в агенте. Правки сразу появляются слева, черновик сохраняется сам; публикуете вы.")}</p>
            <div className="space-y-2">
              {ideas.map((x) => (
                <button
                  key={x}
                  type="button"
                  disabled={readOnly}
                  onClick={() => setInput(x)}
                  className="block w-full rounded-xl border border-input px-3 py-2 text-start text-xs text-foreground/80 transition-colors duration-500 hover:border-white/60 disabled:opacity-50"
                >
                  {x}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {lines.map((l, i) =>
          l.kind === "action" ? (
            <p key={i} className={cn("text-xs", l.ok ? "text-emerald-400" : "text-destructive")} data-testid="assistant-action">
              {l.ok ? "✓" : "✕"} {l.text}
            </p>
          ) : (
            <div key={i} data-testid={l.kind === "user" ? "assistant-user" : "assistant-reply"} className={cn("rounded-2xl px-3.5 py-2.5 text-sm", l.kind === "user" ? "ms-8 bg-white whitespace-pre-wrap text-black" : "me-4 bg-muted/60")}>
              {l.kind === "assistant" ? <Markdown text={l.text} openLink={(url) => window.open(url, "_blank", "noopener,noreferrer")} /> : l.text}
            </div>
          ),
        )}
        {busy ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="assistant-busy">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("Помощник думает…")}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive" data-testid="assistant-error">
            {error}
          </p>
        ) : null}
        <div ref={end} />
      </div>
      <form
        className="relative border-t border-border pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(input);
            }
          }}
          rows={3}
          disabled={readOnly}
          placeholder={readOnly ? t("Только просмотр") : t("Что изменить в агенте?")}
          className="w-full resize-none rounded-2xl border border-input bg-transparent px-3.5 py-2.5 pe-11 text-sm outline-none focus:border-white/60"
          data-testid="assistant-input"
        />
        <button
          type="submit"
          disabled={busy || readOnly || !loaded || !input.trim()}
          aria-label={t("Отправить")}
          className="absolute end-2.5 bottom-[1.15rem] grid h-8 w-8 place-items-center rounded-full bg-white text-black transition-opacity disabled:opacity-30"
          data-testid="assistant-send"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
        {model ? <p className="mt-1 text-[13px] text-muted-foreground">{t("Модель помощника: {model}", { model })}</p> : null}
      </form>
    </div>
  );
}
