"use client";

import { useMemo, useState } from "react";
import { BrainCircuit, KeyRound, Loader2, Plus, RefreshCw, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge, Card, Field, List, Notice, Row, Toggle } from "@/components/ui/fields";
import { Choice } from "@/components/builder/controls";
import type { Can } from "@/components/console";
import { useT, type T } from "@/lib/i18n";

export type LlmKind = "deepseek" | "openai" | "anthropic" | "openai-compatible";
interface Model {
  id: string;
  label?: string;
  costMultiplier?: number;
}
export interface LlmView {
  id: string;
  title: string;
  kind: LlmKind;
  baseUrl: string;
  hasKey: boolean;
  models: Model[];
  defaultModel: string | null;
  isDefault: boolean;
  status: "open" | "closed";
}
interface ListResponse {
  items: LlmView[];
  defaults: Record<LlmKind, string | null>;
}
interface Probe {
  ok: boolean;
  models: Model[];
  error?: string;
}

export const KINDS: { value: LlmKind; label: string; hint: string }[] = [
  { value: "deepseek", label: "DeepSeek", hint: "api.deepseek.com" },
  { value: "openai", label: "OpenAI", hint: "api.openai.com" },
  { value: "anthropic", label: "Anthropic", hint: "api.anthropic.com" },
  {
    value: "openai-compatible",
    label: "OpenAI-совместимый",
    hint: "vLLM, Ollama, LM Studio, свой шлюз",
  },
];
const KIND_LABEL = Object.fromEntries(KINDS.map((k) => [k.value, k.label])) as Record<LlmKind, string>;

const PROBE_ERRORS: Record<string, string> = {
  unauthorized: "Провайдер отклонил ключ.",
  unreachable: "Адрес недоступен.",
  timeout: "Провайдер не ответил за 10 секунд.",
};
export const probeError = (t: T, e?: string) => (e ? (PROBE_ERRORS[e] ? t(PROBE_ERRORS[e]) : t("Провайдер ответил ошибкой ({code}).", { code: e.replace("http_", "HTTP ") })) : t("Проверка не прошла."));

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** System Settings → LLM connections: model providers for agents; keys are stored in vault. */
export function LlmSettingsSection({ can }: { can: Can }) {
  const t = useT();
  const list = useOne<ListResponse>("/admin/settings/llm");
  const [editing, setEditing] = useState<LlmView | "new" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const edit = can("admin:settings:edit");
  const items = list.data?.items ?? [];
  const done = async (text: string) => {
    await list.reload();
    setEditing(null);
    setMsg(text);
  };
  return (
    <Page
      testId="llm-settings"
      title={t("Подключения LLM")}
      lead={t("Провайдеры моделей, на которых работают агенты. Ключи API хранятся в vault и в консоли не показываются.")}
      actions={
        edit && editing === null ? (
          <Button onClick={() => (setMsg(null), setEditing("new"))} data-testid="llm-add">
            <Plus className="h-4 w-4" /> {t("Добавить подключение")}
          </Button>
        ) : null
      }
    >
      {msg ? (
        <Notice tone="ok" testId="llm-msg">
          {msg}
        </Notice>
      ) : null}
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      {list.data && editing === null ? <EngineSettings edit={edit} onSaved={setMsg} /> : null}
      {list.data && editing === null ? <HarnessModel items={items} edit={edit} onSaved={(text) => setMsg(text)} /> : null}
      {list.data && editing === null ? <EmbeddingSettings items={items} edit={edit} onSaved={setMsg} /> : null}
      {list.data && editing === null ? <RerankerSettings items={items} edit={edit} onSaved={setMsg} /> : null}
      {editing !== null && list.data ? (
        <LlmForm key={editing === "new" ? "new" : editing.id} initial={editing === "new" ? null : editing} defaults={list.data.defaults} taken={items.map((i) => i.id)} onDone={done} onCancel={() => setEditing(null)} />
      ) : null}
      {list.data ? (
        <List testId="llm-list" empty={t("Подключений пока нет. Пока их нет, агенты работают на DeepSeek из настроек сервера.")}>
          {items.map((c) => (
            <Row key={c.id} testId="llm-row" onClick={edit ? () => (setMsg(null), setEditing(c)) : undefined}>
              <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                <BrainCircuit className="h-4 w-4 text-muted-foreground" />
              </span>
              <div className="row-title min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {c.title} <span className="text-xs font-normal text-muted-foreground">{c.id}</span>
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {t(KIND_LABEL[c.kind])} · {c.baseUrl} · {c.models.length ? t("моделей: {n}", { n: c.models.length }) : t("модели не выбраны")}
                  {c.defaultModel ? t(" · по умолчанию {model}", { model: c.defaultModel }) : ""}
                </p>
              </div>
              {c.isDefault ? (
                <Badge tone="ok" testId="llm-default">
                  {t("основное")}
                </Badge>
              ) : null}
              {!c.hasKey ? <Badge tone="warn">{t("без ключа")}</Badge> : null}
              {c.status === "closed" ? <Badge tone="bad">{t("закрыто")}</Badge> : null}
            </Row>
          ))}
        </List>
      ) : null}
    </Page>
  );
}

function LlmForm({ initial, defaults, taken, onDone, onCancel }: { initial: LlmView | null; defaults: Record<LlmKind, string | null>; taken: string[]; onDone: (msg: string) => Promise<void>; onCancel: () => void }) {
  const t = useT();
  const isNew = initial === null;
  const [kind, setKind] = useState<LlmKind>(initial?.kind ?? "deepseek");
  const [title, setTitle] = useState(initial?.title ?? "DeepSeek");
  const [id, setId] = useState(initial?.id ?? "deepseek");
  const [idTouched, setIdTouched] = useState(!isNew);
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? defaults.deepseek ?? "");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<Model[]>(initial?.models ?? []);
  const [multipliers, setMultipliers] = useState<Record<string, string>>(() =>
    Object.fromEntries((initial?.models ?? []).map((m) => [m.id, m.costMultiplier !== undefined ? String(m.costMultiplier) : "1"])),
  );
  const [offered, setOffered] = useState<Model[]>([]);
  const [defaultModel, setDefaultModel] = useState(initial?.defaultModel ?? "");
  const [isDefault, setIsDefault] = useState(initial?.isDefault ?? taken.length === 0);
  const [open, setOpen] = useState(initial?.status !== "closed");
  const [manual, setManual] = useState("");
  const [probe, setProbe] = useState<Probe | "busy" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState(false);

  // Provider change in a new connection: default URL, name, and identifier.
  const pickKind = (k: LlmKind) => {
    setKind(k);
    if (!isNew) return;
    setBaseUrl(defaults[k] ?? "");
    const label = KINDS.find((x) => x.value === k)!.label;
    if (!title || KINDS.some((x) => x.label === title || t(x.label) === title)) setTitle(t(label));
    if (!idTouched) setId(k === "openai-compatible" ? "local" : k);
    setModels([]);
    setOffered([]);
    setProbe(null);
  };

  // Listed models: selected ones plus those discovered by verification, deduplicated.
  const all = useMemo(() => {
    const seen = new Map<string, Model>();
    for (const m of [...models, ...offered]) if (!seen.has(m.id)) seen.set(m.id, m);
    return [...seen.values()];
  }, [models, offered]);
  const selected = new Set(models.map((m) => m.id));
  // Default model is chosen from selected ones; deselecting it falls back to the first.
  const effDefault = selected.has(defaultModel) ? defaultModel : (models[0]?.id ?? "");

  const toggle = (m: Model, on: boolean) => {
    setModels((cur) => (on ? [...cur, m] : cur.filter((x) => x.id !== m.id)));
    if (on) setMultipliers((cur) => (m.id in cur ? cur : { ...cur, [m.id]: m.costMultiplier !== undefined ? String(m.costMultiplier) : "1" }));
  };
  const addManual = () => {
    const v = manual.trim();
    if (!v || selected.has(v)) return;
    setModels((cur) => [...cur, { id: v }]);
    setMultipliers((cur) => (v in cur ? cur : { ...cur, [v]: "1" }));
    setManual("");
  };

  const runProbe = async () => {
    setProbe("busy");
    try {
      const r = await api<Probe>("/admin/settings/llm/probe", {
        method: "POST",
        body: {
          kind,
          baseUrl: baseUrl || undefined,
          apiKey: apiKey || undefined,
          id: isNew ? undefined : initial.id,
        },
      });
      setProbe(r);
      if (r.ok) {
        setOffered(r.models);
        // First connection: if no models are selected yet, take all discovered ones (usually only a few).
        if (!models.length && r.models.length <= 6) {
          setModels(r.models);
          setMultipliers((cur) => ({ ...Object.fromEntries(r.models.map((m) => [m.id, m.costMultiplier !== undefined ? String(m.costMultiplier) : "1"])), ...cur }));
        }
      }
    } catch (e) {
      setProbe({
        ok: false,
        models: [],
        error: e instanceof ApiError ? e.message : undefined,
      });
    }
  };

  const save = async () => {
    setError(null);
    const errs: Record<string, string> = {};
    if (!title.trim()) errs.title = t("Нужно название");
    if (isNew && !ID.test(id)) errs.id = t("Латиница в нижнем регистре, цифры, «-», «.», «_»");
    if (isNew && taken.includes(id)) errs.id = t("Такой идентификатор уже есть");
    if (!baseUrl.trim()) errs.baseUrl = t("Нужен адрес API");
    const modelsPayload: Model[] = [];
    for (const m of models) {
      const raw = (multipliers[m.id] ?? (m.costMultiplier !== undefined ? String(m.costMultiplier) : "1")).trim().replace(",", ".");
      const n = raw === "" ? 1 : Number(raw);
      if (!Number.isFinite(n) || n < 0.1 || n > 100) {
        errs[`mult:${m.id}`] = t("Коэффициент должен быть от 0.1 до 100");
      } else {
        modelsPayload.push({
          id: m.id,
          ...(m.label ? { label: m.label } : {}),
          costMultiplier: n,
        });
      }
    }
    setFieldErr(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const body = {
        title: title.trim(),
        baseUrl: baseUrl.trim(),
        models: modelsPayload,
        defaultModel: effDefault || null,
        isDefault,
        ...(apiKey ? { apiKey } : {}),
      };
      if (isNew)
        await api("/admin/settings/llm", {
          method: "POST",
          body: { ...body, id, kind },
        });
      else
        await api(`/admin/settings/llm/${encodeURIComponent(initial.id)}`, {
          method: "PATCH",
          body: { ...body, status: open ? "open" : "closed" },
        });
      await onDone(isNew ? t("Подключение «{title}» добавлено.", { title: title.trim() }) : t("Подключение «{title}» сохранено.", { title: title.trim() }));
    } catch (e) {
      if (e instanceof ApiError && e.errors.length) setFieldErr(Object.fromEntries(e.errors.map((x) => [x.path, x.message])));
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={isNew ? t("Новое подключение") : t("Подключение «{title}»", { title: initial.title })}
      testId="llm-form"
      actions={
        <Button variant="ghost" className="h-8 w-8 px-0" onClick={onCancel} aria-label={t("Закрыть")} data-testid="llm-cancel">
          <X className="h-4 w-4" />
        </Button>
      }
    >
      <div className="space-y-5">
        <div className="grid items-end gap-4 sm:grid-cols-[auto_1fr_1fr]">
          <div>
            <p className="mb-1.5 text-xs text-muted-foreground">{t("Провайдер")}</p>
            <Choice value={kind} onChange={pickKind} options={KINDS.map((k) => ({ ...k, label: t(k.label), hint: t(k.hint) }))} testId="llm-kind" disabled={!isNew} className="h-9 min-w-56 text-sm" />
          </div>
          <Field label={t("Название")} value={title} onChange={setTitle} testId="llm-title" invalid={fieldErr.title} />
          <Field label={t("Идентификатор")} value={id} onChange={(v) => (setId(v.toLowerCase()), setIdTouched(true))} testId="llm-id" invalid={fieldErr.id} hint={t("По нему агенты ссылаются на подключение; не меняется")} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t("Адрес API")}
            value={baseUrl}
            onChange={setBaseUrl}
            testId="llm-url"
            invalid={fieldErr.baseUrl}
            hint={kind === "openai-compatible" ? t("Например, {url}", { url: "http://127.0.0.1:11434/v1" }) : t("Обычно менять не нужно")}
          />
          <Field
            label={initial?.hasKey ? t("Новый ключ API") : t("Ключ API")}
            type="password"
            value={apiKey}
            onChange={setApiKey}
            testId="llm-key"
            hint={initial?.hasKey ? t("Ключ сохранён в vault. Оставьте пустым, чтобы не менять.") : kind === "openai-compatible" ? t("Можно оставить пустым, если сервер без ключа") : t("Хранится в vault, в консоль не возвращается")}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={() => void runProbe()} disabled={probe === "busy" || !baseUrl} data-testid="llm-probe">
            {probe === "busy" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} {t("Проверить и загрузить модели")}
          </Button>
          {probe && probe !== "busy" ? (
            <span className={cn("text-sm", probe.ok ? "text-emerald-200" : "text-destructive")} data-testid="llm-probe-result">
              {probe.ok ? t("Подключение работает, моделей: {n}.", { n: probe.models.length }) : probeError(t, probe.error)}
            </span>
          ) : null}
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">{t("Модели для агентов")}</p>
          <p className="text-xs text-muted-foreground">{t("Отмеченные модели появятся в выборе модели конструктора агентов.")}</p>
          {all.length ? (
            <div className="grid max-h-64 gap-1 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3" data-testid="llm-models">
              {all.map((m) => (
                <label key={m.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-accent/60">
                  <Checkbox checked={selected.has(m.id)} onChange={(on) => toggle(m, on)} testId={`llm-model-${m.id}`} />
                  <span className="min-w-0 truncate">{m.label ?? m.id}</span>
                  {m.label && m.label !== m.id ? <span className="truncate text-xs text-muted-foreground">{m.id}</span> : null}
                </label>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("Нажмите «Проверить и загрузить модели» или добавьте модель вручную.")}</p>
          )}
          <div className="flex items-end gap-3">
            <div className="max-w-sm flex-1">
              <Field label={t("Добавить модель вручную")} value={manual} onChange={setManual} testId="llm-model-manual" />
            </div>
            <Button variant="outline" onClick={addManual} disabled={!manual.trim()} data-testid="llm-model-add">
              {t("Добавить")}
            </Button>
          </div>
          {models.length > 0 ? (
            <div className="space-y-2 rounded-xl border border-border/60 p-3" data-testid="llm-model-multipliers">
              <p className="text-xs font-medium">{t("Коэффициенты стоимости моделей для квот")}</p>
              <p className="text-xs text-muted-foreground">{t("Множитель от 0.1 до 100 (по умолчанию 1). Например, 3 для более дорогой модели.")}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {models.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/50 px-3 py-1.5">
                    <span className="min-w-0 truncate text-xs font-mono">{m.label ?? m.id}</span>
                    <div className="flex flex-col items-end">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={t("Коэффициент стоимости для {model}", { model: m.id })}
                        value={multipliers[m.id] ?? (m.costMultiplier !== undefined ? String(m.costMultiplier) : "1")}
                        onChange={(e) => setMultipliers((cur) => ({ ...cur, [m.id]: e.target.value }))}
                        data-testid={`llm-model-multiplier-${m.id}`}
                        className={cn(
                          "w-20 rounded-md border bg-transparent px-2 py-1 text-right font-mono text-xs outline-none",
                          fieldErr[`mult:${m.id}`] ? "border-destructive" : "border-input",
                        )}
                      />
                      {fieldErr[`mult:${m.id}`] ? <span className="mt-0.5 text-[11px] text-destructive">{fieldErr[`mult:${m.id}`]}</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-1.5 text-xs text-muted-foreground">{t("Модель по умолчанию")}</p>
            {models.length ? (
              <Choice
                value={effDefault}
                onChange={setDefaultModel}
                options={models.map((m) => ({
                  value: m.id,
                  label: m.label ?? m.id,
                }))}
                testId="llm-default-model"
                className="h-9 min-w-56 text-sm"
              />
            ) : (
              <p className="text-sm text-muted-foreground">{t("Сначала выберите модели")}</p>
            )}
          </div>
          <div className="space-y-3">
            <label className="flex items-center gap-3 text-sm">
              <Toggle checked={isDefault} onChange={setIsDefault} testId="llm-is-default" />
              {t("Основное подключение платформы")}
            </label>
            {!isNew ? (
              <label className="flex items-center gap-3 text-sm">
                <Toggle checked={open} onChange={setOpen} testId="llm-open" />
                {open ? t("Открыто: агенты могут его использовать") : t("Закрыто: новым агентам недоступно")}
              </label>
            ) : null}
          </div>
        </div>

        {error ? (
          <Notice tone="bad" testId="llm-error">
            {error}
          </Notice>
        ) : null}
        <div className="flex items-center gap-3">
          <Button onClick={() => void save()} disabled={busy} data-testid="llm-save">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} {isNew ? t("Добавить") : t("Сохранить")}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            {t("Отмена")}
          </Button>
          {!isNew ? (
            <Button variant="destructive" className="ml-auto" onClick={() => setRemoving(true)} data-testid="llm-remove">
              {t("Удалить")}
            </Button>
          ) : null}
        </div>
      </div>
      {removing && initial ? (
        <Confirm
          title={t("Удалить подключение?")}
          object={`${initial.title} (${initial.id})`}
          consequences={t("Ключ будет удалён из vault. Агенты, которые указывают это подключение, перестанут получать ответы модели, пока их не переведут на другое.")}
          action={t("Удалить")}
          onClose={() => setRemoving(false)}
          onConfirm={async () => {
            await api(`/admin/settings/llm/${encodeURIComponent(initial.id)}`, {
              method: "DELETE",
            });
            await onDone(t("Подключение «{title}» удалено.", { title: initial.title }));
          }}
        />
      ) : null}
    </Card>
  );
}

/** Built-in cortex assistant model (agent builder assistant): from open connections or default. */
function HarnessModel({ items, edit, onSaved }: { items: LlmView[]; edit: boolean; onSaved: (text: string) => void }) {
  const t = useT();
  const cur = useOne<{ model: { provider: string; id: string } | null; source: "setting" | "default" | null }>("/admin/settings/llm/harness");
  const [error, setError] = useState<string | null>(null);
  const options = [
    { value: "default", label: t("По умолчанию"), hint: t("модель по умолчанию основного подключения") },
    ...items.filter((c) => c.status === "open").flatMap((c) => c.models.map((m) => ({ value: `${c.id}/${m.id}`, label: m.label || m.id, hint: c.title }))),
  ];
  const value = cur.data?.source === "setting" && cur.data.model ? `${cur.data.model.provider}/${cur.data.model.id}` : "default";
  const choose = async (v: string) => {
    setError(null);
    const slash = v.indexOf("/");
    try {
      const r = await api<typeof cur.data>("/admin/settings/llm/harness", { method: "PUT", body: { model: v !== "default" ? { provider: v.slice(0, slash), id: v.slice(slash + 1) } : null } });
      cur.setData(r);
      onSaved(t("Модель помощника cortex сохранена."));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    }
  };
  return (
    <Card testId="llm-harness">
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{t("Модель встроенного помощника cortex")}</p>
          <p className="text-xs text-muted-foreground">
            {t("Помогает собирать и править агентов в конструкторе.")} {cur.data?.model ? t("Сейчас: {model}.", { model: `${cur.data.model.provider}/${cur.data.model.id}` }) : t("Модель не выбрана: нет основного подключения с моделью.")}
          </p>
        </div>
        <Choice value={value} options={options} onChange={(v) => void choose(v)} disabled={!edit} testId="llm-harness-model" className="w-72 justify-between" />
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </Card>
  );
}

type Engine = "megabrain" | "deepseek";
type EngineTarget = "harness" | "page-builder";
interface Engines {
  defaultEngine: Engine;
  overrides: Partial<Record<EngineTarget, Engine>>;
}

const engineOptions = [
  { value: "megabrain", label: "Megabrain" },
  { value: "deepseek", label: "DeepSeek Harness" },
] as const;

function EngineSettings({ edit, onSaved }: { edit: boolean; onSaved: (message: string) => void }) {
  const t = useT();
  const path = "/admin/settings/llm/engines";
  const current = useOne<Engines>(path);
  const [draft, setDraft] = useState<Engines | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const value = draft ?? current.data;
  if (current.error) return <Notice tone="bad">{current.error}</Notice>;
  if (!value) return null;
  const inherited = engineOptions.find((o) => o.value === value.defaultEngine)?.label;
  const targets = [
    { id: "harness", label: t("Основной чат") },
    { id: "page-builder", label: t("HTML-агент") },
  ] as const;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      current.setData(await api<Engines>(path, { method: "PUT", body: value }));
      setDraft(null);
      onSaved(t("Настройки движков сохранены."));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card testId="llm-engines">
      <h3 className="text-sm font-medium">{t("Движки агентов Megabrain")}</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("Выбор действует со следующего запроса. Модели агентов сохраняются.")}
      </p>
      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <label className="grid gap-1.5 text-xs">{t("По умолчанию")}
          <Choice<Engine> value={value.defaultEngine} options={[...engineOptions]} disabled={!edit || busy} testId="engine-default"
            className="w-full justify-between" onChange={(defaultEngine) => setDraft({ ...value, defaultEngine })} />
        </label>
        {targets.map(({ id, label }) => (
          <label key={id} className="grid gap-1.5 text-xs">{label}
            <Choice<Engine | "inherit">
              value={value.overrides[id] ?? "inherit"}
              options={[{ value: "inherit", label: t("Как у всех ({engine})", { engine: inherited ?? "" }) }, ...engineOptions]}
              disabled={!edit || busy}
              testId={`engine-${id}`}
              className="w-full justify-between"
              onChange={(engine) => {
                const overrides = { ...value.overrides };
                if (engine === "inherit") delete overrides[id];
                else overrides[id] = engine;
                setDraft({ ...value, overrides });
              }}
            />
          </label>
        ))}
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-destructive">{error}</p> : null}
      {edit && draft ? (
        <div className="mt-4 flex gap-2">
          <Button disabled={busy} onClick={() => void save()} data-testid="engine-save">{t("Сохранить")}</Button>
          <Button disabled={busy} variant="outline" onClick={() => { setDraft(null); setError(null); }}>{t("Отмена")}</Button>
        </div>
      ) : null}
    </Card>
  );
}

export type EmbeddingMode = "preset" | "local" | "connection";
export type EmbeddingPresetId = "openai" | "voyage" | "cohere" | "jina" | "mistral" | "openrouter";

export interface EmbeddingPresetModelView {
  id: string;
  label: string;
  defaultDimensions: number;
}

export interface EmbeddingPresetView {
  id: EmbeddingPresetId;
  label: string;
  baseUrl: string;
  requiresKey: boolean;
  models: EmbeddingPresetModelView[];
}

export interface EmbeddingAdminView {
  enabled: boolean;
  mode: EmbeddingMode;
  preset?: EmbeddingPresetId;
  baseUrl?: string;
  connectionId?: string;
  model?: string;
  dimensions?: number;
  batchSize: number;
  generation: number;
  hasKey: boolean;
  connectionClosed?: boolean;
  presets: EmbeddingPresetView[];
}

export interface EmbeddingDraft {
  enabled: boolean;
  mode: EmbeddingMode;
  preset: EmbeddingPresetId;
  baseUrl: string;
  connectionId: string;
  model: string;
  dimensions: string;
  batchSize: string;
  apiKey: string;
  clearKey: boolean;
}

export interface EmbeddingProbeView {
  ok: boolean;
  dimensions?: number;
  latencyMs: number;
  error?: string;
}

export function toEmbeddingDraft(view: EmbeddingAdminView): EmbeddingDraft {
  const preset = view.preset ?? view.presets[0]?.id ?? "openai";
  const presetSpec = view.presets.find((p) => p.id === preset);
  const defaultModel = presetSpec?.models[0]?.id ?? "";
  const defaultDims = presetSpec?.models[0]?.defaultDimensions;
  return {
    enabled: view.enabled,
    mode: view.mode ?? "preset",
    preset,
    baseUrl: view.baseUrl ?? (view.mode === "preset" ? (presetSpec?.baseUrl ?? "") : ""),
    connectionId: view.connectionId ?? "",
    model: view.model ?? (view.mode === "preset" ? defaultModel : ""),
    dimensions: view.dimensions !== undefined ? String(view.dimensions) : defaultDims !== undefined && view.mode === "preset" ? String(defaultDims) : "",
    batchSize: String(view.batchSize ?? 32),
    apiKey: "",
    clearKey: false,
  };
}

export function resolveDraftBaseUrl(draft: EmbeddingDraft, presets: EmbeddingPresetView[], connections: LlmView[]): string {
  if (draft.mode === "preset") {
    return presets.find((p) => p.id === draft.preset)?.baseUrl ?? "";
  }
  if (draft.mode === "connection") {
    return connections.find((c) => c.id === draft.connectionId)?.baseUrl ?? "";
  }
  return draft.baseUrl.trim().replace(/\/+$/, "");
}

export function requiresReindexConfirmation(saved: EmbeddingAdminView, draft: EmbeddingDraft, connections: LlmView[]): boolean {
  if (!saved.enabled || saved.generation < 1 || !draft.enabled) return false;
  const nextDims = Number(draft.dimensions.trim());
  const prevBaseUrl = (saved.baseUrl ?? "").replace(/\/+$/, "");
  const nextBaseUrl = resolveDraftBaseUrl(draft, saved.presets, connections).replace(/\/+$/, "");
  return saved.model !== draft.model.trim() || saved.dimensions !== nextDims || prevBaseUrl !== nextBaseUrl;
}

export function validateEmbeddingDraft(
  draft: EmbeddingDraft,
  saved: EmbeddingAdminView,
  connections: LlmView[],
): { ok: true; payload: Record<string, unknown> } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const batchSize = Number(draft.batchSize.trim());
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 256) {
    errors.batchSize = "Размер пакета должен быть целым числом от 1 до 256";
  }

  const presetSpec = saved.presets.find((p) => p.id === draft.preset);
  const model = draft.model.trim();
  const dimsRaw = draft.dimensions.trim();
  const dimensions = dimsRaw ? Number(dimsRaw) : undefined;

  if (draft.enabled) {
    if (!model) errors.model = "Укажите имя модели эмбеддингов";
    if (draft.mode === "local" && !draft.baseUrl.trim()) {
      errors.baseUrl = "Нужен адрес API";
    }
    if (draft.mode === "connection") {
      const conn = connections.find((c) => c.id === draft.connectionId && c.status === "open");
      if (!conn) errors.connectionId = "Выберите открытое подключение LLM";
    }
    if (dimensions === undefined || !Number.isInteger(dimensions) || dimensions < 64 || dimensions > 4000) {
      errors.dimensions = "Размерность должна быть от 64 до 4000 (нажмите «Проверить»)";
    }
    if (draft.mode === "preset" && presetSpec?.requiresKey) {
      const hasEffectiveKey = Boolean(draft.apiKey.trim()) || (saved.hasKey && !draft.clearKey && saved.mode !== "connection");
      if (!hasEffectiveKey) {
        errors.apiKey = "Введите API-ключ провайдера";
      }
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const payload: Record<string, unknown> = {
    enabled: draft.enabled,
    mode: draft.mode,
    batchSize,
    ...(draft.mode === "preset" ? { preset: draft.preset } : {}),
    ...(draft.mode === "local" && draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
    ...(draft.mode === "connection" && draft.connectionId ? { connectionId: draft.connectionId } : {}),
    ...(model ? { model } : {}),
    ...(dimensions !== undefined && Number.isInteger(dimensions) ? { dimensions } : {}),
  };
  if (draft.mode !== "connection") {
    if (draft.clearKey) payload.apiKey = "";
    else if (draft.apiKey.trim()) payload.apiKey = draft.apiKey.trim();
  }
  return { ok: true, payload };
}

const EMBEDDING_PROBE_ERRORS: Record<string, string> = {
  unauthorized: "Провайдер отклонил ключ.",
  unreachable: "Адрес недоступен.",
  timeout: "Провайдер не ответил за 10 секунд.",
  unsupported_dimensions: "Размерность вектора вне допустимого диапазона 64–4000.",
  invalid_response: "Сервер вернул некорректный ответ /embeddings.",
  connection_closed: "Выбранное подключение LLM закрыто.",
};

export function embeddingProbeError(t: T, e?: string): string {
  if (!e) return t("Проверка не прошла.");
  if (EMBEDDING_PROBE_ERRORS[e]) return t(EMBEDDING_PROBE_ERRORS[e]);
  return t("Провайдер ответил ошибкой ({code}).", { code: e.replace("http_", "HTTP ") });
}

export function EmbeddingSettings({ items, edit, onSaved }: { items: LlmView[]; edit: boolean; onSaved: (message: string) => void }) {
  const t = useT();
  const path = "/admin/settings/llm/embedding";
  const current = useOne<EmbeddingAdminView>(path);
  const [draft, setDraft] = useState<EmbeddingDraft | null>(null);
  const [probe, setProbe] = useState<EmbeddingProbeView | "busy" | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReindex, setConfirmReindex] = useState(false);

  if (current.error) return <Notice tone="bad">{current.error}</Notice>;
  if (!current.data) return null;

  const saved = current.data;
  const form = draft ?? toEmbeddingDraft(saved);
  const openConnections = items.filter((c) => c.status === "open");
  const presetSpec = saved.presets.find((p) => p.id === form.preset) ?? saved.presets[0];

  const update = (patch: Partial<EmbeddingDraft>) => {
    setDraft({ ...form, ...patch });
    setFieldErr({});
    setError(null);
  };

  const pickMode = (mode: EmbeddingMode) => {
    if (mode === "preset") {
      const p = presetSpec ?? saved.presets[0];
      update({
        mode,
        preset: p?.id ?? "openai",
        baseUrl: p?.baseUrl ?? "",
        model: p?.models[0]?.id ?? "",
        dimensions: p?.models[0]?.defaultDimensions ? String(p.models[0].defaultDimensions) : "",
        clearKey: false,
      });
    } else if (mode === "local") {
      update({
        mode,
        baseUrl: saved.mode === "local" && saved.baseUrl ? saved.baseUrl : "",
        model: saved.mode === "local" && saved.model ? saved.model : "",
        dimensions: saved.mode === "local" && saved.dimensions ? String(saved.dimensions) : "",
        clearKey: false,
      });
    } else {
      const firstOpen = openConnections[0];
      update({
        mode,
        connectionId: form.connectionId || firstOpen?.id || "",
        model: saved.mode === "connection" && saved.model ? saved.model : (firstOpen?.defaultModel ?? firstOpen?.models[0]?.id ?? ""),
        dimensions: saved.mode === "connection" && saved.dimensions ? String(saved.dimensions) : "",
        clearKey: false,
      });
    }
    setProbe(null);
  };

  const pickPreset = (preset: EmbeddingPresetId) => {
    const spec = saved.presets.find((p) => p.id === preset);
    update({
      preset,
      baseUrl: spec?.baseUrl ?? "",
      model: spec?.models[0]?.id ?? "",
      dimensions: spec?.models[0]?.defaultDimensions ? String(spec.models[0].defaultDimensions) : "",
    });
    setProbe(null);
  };

  const runProbe = async () => {
    setError(null);
    if (!form.model.trim()) {
      setFieldErr({ model: t("Укажите имя модели эмбеддингов") });
      return;
    }
    setProbe("busy");
    try {
      const body: Record<string, unknown> = {
        mode: form.mode,
        model: form.model.trim(),
        ...(form.mode === "preset" ? { preset: form.preset } : {}),
        ...(form.mode === "local" && form.baseUrl.trim() ? { baseUrl: form.baseUrl.trim() } : {}),
        ...(form.mode === "connection" && form.connectionId ? { connectionId: form.connectionId } : {}),
        ...(form.mode !== "connection" && form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
      };
      const res = await api<EmbeddingProbeView>(`${path}/probe`, { method: "POST", body });
      setProbe(res);
      if (res.ok && res.dimensions) {
        update({ dimensions: String(res.dimensions) });
      }
    } catch (e) {
      setProbe({
        ok: false,
        latencyMs: 0,
        error: e instanceof ApiError ? e.message : undefined,
      });
    }
  };

  const commitSave = async () => {
    const check = validateEmbeddingDraft(form, saved, items);
    if (!check.ok) {
      setFieldErr(Object.fromEntries(Object.entries(check.errors).map(([k, v]) => [k, t(v)])));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await api<EmbeddingAdminView>(path, { method: "PUT", body: check.payload });
      current.setData(updated);
      setDraft(null);
      setProbe(null);
      onSaved(t("Настройка модели эмбеддингов сохранена."));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveClick = () => {
    const check = validateEmbeddingDraft(form, saved, items);
    if (!check.ok) {
      setFieldErr(Object.fromEntries(Object.entries(check.errors).map(([k, v]) => [k, t(v)])));
      return;
    }
    if (requiresReindexConfirmation(saved, form, items)) {
      setConfirmReindex(true);
      return;
    }
    void commitSave();
  };

  return (
    <Card testId="llm-embedding">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{t("Модель эмбеддингов")}</h3>
            {saved.enabled ? (
              <Badge tone="ok" testId="embedding-status">
                {t("включена")} · v{saved.generation}
              </Badge>
            ) : (
              <Badge testId="embedding-status">{t("выключена")}</Badge>
            )}
            {saved.hasKey ? (
              <Badge tone="ok" testId="embedding-has-key">
                <KeyRound className="me-1 inline h-3 w-3" />
                {t("ключ сохранён")}
              </Badge>
            ) : null}
            {saved.connectionClosed ? <Badge tone="bad">{t("подключение закрыто")}</Badge> : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("Используется для гибридного векторного поиска по файлам пространств. Ключ API хранится только в vault.")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{form.enabled ? t("Векторный поиск включён") : t("Только текстовый поиск")}</span>
          <Toggle checked={form.enabled} disabled={!edit || busy} testId="embedding-enabled" onChange={(enabled) => update({ enabled })} />
        </div>
      </div>

      {saved.connectionClosed ? (
        <Notice tone="bad">{t("Привязанное подключение LLM закрыто или удалено — векторный поиск приостановлен до обновления настройки.")}</Notice>
      ) : null}

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="grid gap-1.5 text-xs">
          {t("Источник модели")}
          <Choice<EmbeddingMode>
            value={form.mode}
            disabled={!edit || busy}
            testId="embedding-mode"
            className="w-full justify-between"
            options={[
              { value: "preset", label: t("Внешний провайдер (пресет)") },
              { value: "local", label: t("Локальный / OpenAI-совместимый") },
              { value: "connection", label: t("Существующее подключение LLM") },
            ]}
            onChange={pickMode}
          />
        </label>

        {form.mode === "preset" ? (
          <label className="grid gap-1.5 text-xs">
            {t("Провайдер")}
            <Choice<EmbeddingPresetId>
              value={form.preset}
              disabled={!edit || busy}
              testId="embedding-preset"
              className="w-full justify-between"
              options={saved.presets.map((p) => ({ value: p.id, label: p.label, hint: p.baseUrl.replace(/^https?:\/\//, "") }))}
              onChange={pickPreset}
            />
          </label>
        ) : form.mode === "connection" ? (
          <label className="grid gap-1.5 text-xs">
            {t("Подключение LLM")}
            <Choice<string>
              value={form.connectionId}
              disabled={!edit || busy || openConnections.length === 0}
              testId="embedding-connection"
              className="w-full justify-between"
              options={openConnections.map((c) => ({ value: c.id, label: c.title, hint: c.baseUrl }))}
              onChange={(connectionId) => update({ connectionId })}
            />
            {fieldErr.connectionId ? <span className="text-xs text-destructive">{fieldErr.connectionId}</span> : null}
          </label>
        ) : (
          <Field
            label={t("Адрес OpenAI-совместимого сервера (baseUrl)")}
            value={form.baseUrl}
            onChange={(baseUrl) => update({ baseUrl })}
            testId="embedding-base-url"
            invalid={fieldErr.baseUrl}
            hint={t("Например: http://tei.internal:8080/v1 или http://ollama:11434/v1")}
          />
        )}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {form.mode === "preset" && presetSpec ? (
          <label className="grid gap-1.5 text-xs">
            {t("Модель")}
            <Choice<string>
              value={form.model}
              disabled={!edit || busy}
              testId="embedding-model-select"
              className="w-full justify-between"
              options={presetSpec.models.map((m) => ({ value: m.id, label: m.label }))}
              onChange={(model) => {
                const found = presetSpec.models.find((m) => m.id === model);
                update({ model, ...(found ? { dimensions: String(found.defaultDimensions) } : {}) });
              }}
            />
            {fieldErr.model ? <span className="text-xs text-destructive">{fieldErr.model}</span> : null}
          </label>
        ) : (
          <Field
            label={t("Имя модели")}
            value={form.model}
            onChange={(model) => update({ model })}
            testId="embedding-model"
            invalid={fieldErr.model}
            hint={t("Например: BAAI/bge-m3")}
          />
        )}

        <Field
          label={t("Размерность вектора (64–4000)")}
          value={form.dimensions}
          onChange={(dimensions) => update({ dimensions })}
          testId="embedding-dimensions"
          invalid={fieldErr.dimensions}
          hint={t("Определяется автоматически кнопкой «Проверить»")}
        />

        <Field
          label={t("Размер пакета (batchSize)")}
          value={form.batchSize}
          onChange={(batchSize) => update({ batchSize })}
          testId="embedding-batch-size"
          invalid={fieldErr.batchSize}
        />
      </div>

      {form.mode !== "connection" && edit ? (
        <div className="mt-4 grid gap-2 md:grid-cols-2 md:items-end">
          <Field
            label={form.mode === "local" ? t("API-ключ (необязательно для локального сервера)") : t("API-ключ провайдера")}
            type="password"
            value={form.apiKey}
            onChange={(apiKey) => update({ apiKey, clearKey: false })}
            testId="embedding-api-key"
            invalid={fieldErr.apiKey}
            hint={saved.hasKey && !form.clearKey ? t("Оставьте пустым, чтобы сохранить текущий ключ в vault.") : undefined}
          />
          {form.mode === "local" && saved.hasKey && !form.clearKey ? (
            <Button variant="ghost" onClick={() => update({ apiKey: "", clearKey: true })} data-testid="embedding-clear-key">
              {t("Удалить сохранённый ключ")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {probe && probe !== "busy" ? (
        <div className="mt-3">
          {probe.ok ? (
            <Notice tone="ok" testId="embedding-probe-ok">
              {t("Подключение работает: {dims} изм., {ms} мс.", { dims: probe.dimensions ?? 0, ms: probe.latencyMs })}
            </Notice>
          ) : (
            <Notice tone="bad" testId="embedding-probe-error">
              {embeddingProbeError(t, probe.error)}
            </Notice>
          )}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive" data-testid="embedding-error">
          {error}
        </p>
      ) : null}

      {edit ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || probe === "busy"} onClick={() => void runProbe()} data-testid="embedding-probe">
            {probe === "busy" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {t("Проверить")}
          </Button>
          <Button disabled={busy} onClick={handleSaveClick} data-testid="embedding-save">
            {t("Сохранить")}
          </Button>
          {draft ? (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setProbe(null);
                setFieldErr({});
                setError(null);
              }}
            >
              {t("Отмена")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {confirmReindex ? (
        <Confirm
          title={t("Сменить модель эмбеддингов?")}
          object={`${saved.model ?? "—"} (${saved.dimensions ?? 0}) → ${form.model.trim()} (${form.dimensions.trim()})`}
          consequences={t("Запустится фоновая переиндексация контекстов нового поколения. Поиск продолжит работать на текущем индексе до её завершения.")}
          action={t("Сменить и переиндексировать")}
          onConfirm={async () => {
            await commitSave();
          }}
          onClose={() => setConfirmReindex(false)}
        />
      ) : null}
    </Card>
  );
}

export type RerankerMode = "preset" | "local" | "connection";
export type RerankerPresetId = "cohere" | "jina" | "voyage";

export interface RerankerPresetView {
  id: RerankerPresetId;
  label: string;
  baseUrl: string;
  requiresKey: boolean;
  models: { id: string; label: string }[];
}

export interface RerankerAdminView {
  enabled: boolean;
  mode: RerankerMode;
  preset?: RerankerPresetId;
  baseUrl?: string;
  connectionId?: string;
  model?: string;
  topN: number;
  hasKey: boolean;
  connectionClosed?: boolean;
  presets: RerankerPresetView[];
}

export interface RerankerDraft {
  enabled: boolean;
  mode: RerankerMode;
  preset: RerankerPresetId;
  baseUrl: string;
  connectionId: string;
  model: string;
  topN: string;
  apiKey: string;
  clearKey: boolean;
}

interface RerankerProbeView {
  ok: boolean;
  resultsCount?: number;
  latencyMs: number;
  error?: string;
}

export function toRerankerDraft(view: RerankerAdminView): RerankerDraft {
  const preset: RerankerPresetId = view.preset ?? view.presets[0]?.id ?? "cohere";
  const presetSpec = view.presets.find((p) => p.id === preset) ?? view.presets[0];
  const defaultModel = presetSpec?.models[0]?.id ?? "";
  return {
    enabled: view.enabled,
    mode: view.mode ?? "preset",
    preset,
    baseUrl: view.baseUrl ?? (view.mode === "preset" ? (presetSpec?.baseUrl ?? "") : ""),
    connectionId: view.connectionId ?? "",
    model: view.model ?? (view.mode === "preset" ? defaultModel : ""),
    topN: String(view.topN ?? 25),
    apiKey: "",
    clearKey: false,
  };
}

export function validateRerankerDraft(
  draft: RerankerDraft,
  saved: RerankerAdminView,
  connections: LlmView[],
): { ok: true; payload: Record<string, unknown> } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const topN = Number(draft.topN.trim());
  if (!Number.isInteger(topN) || topN < 1 || topN > 100) {
    errors.topN = "Количество кандидатов должно быть целым числом от 1 до 100";
  }

  const presetSpec = saved.presets.find((p) => p.id === draft.preset);
  const model = draft.model.trim();

  if (draft.enabled) {
    if (!model) errors.model = "Укажите имя модели переранжирования";
    if (draft.mode === "local" && !draft.baseUrl.trim()) {
      errors.baseUrl = "Нужен адрес API";
    }
    if (draft.mode === "connection") {
      const conn = connections.find((c) => c.id === draft.connectionId && c.status === "open");
      if (!conn) errors.connectionId = "Выберите открытое подключение LLM";
    }
    if (draft.mode === "preset" && presetSpec?.requiresKey) {
      const hasEffectiveKey = Boolean(draft.apiKey.trim()) || (saved.hasKey && !draft.clearKey && saved.mode !== "connection");
      if (!hasEffectiveKey) {
        errors.apiKey = "Введите API-ключ провайдера";
      }
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const payload: Record<string, unknown> = {
    enabled: draft.enabled,
    mode: draft.mode,
    topN,
    ...(draft.mode === "preset" ? { preset: draft.preset } : {}),
    ...(draft.mode === "local" && draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
    ...(draft.mode === "connection" && draft.connectionId ? { connectionId: draft.connectionId } : {}),
    ...(model ? { model } : {}),
  };
  if (draft.mode !== "connection") {
    if (draft.clearKey) payload.apiKey = "";
    else if (draft.apiKey.trim()) payload.apiKey = draft.apiKey.trim();
  }
  return { ok: true, payload };
}

const RERANKER_PROBE_ERRORS: Record<string, string> = {
  unauthorized: "Провайдер отклонил ключ.",
  unreachable: "Адрес недоступен.",
  timeout: "Провайдер не ответил за 10 секунд.",
  invalid_response: "Сервер вернул некорректный ответ переранжирования.",
  connection_closed: "Выбранное подключение LLM закрыто.",
};

export function rerankerProbeError(t: T, e?: string): string {
  if (!e) return t("Проверка не прошла.");
  if (RERANKER_PROBE_ERRORS[e]) return t(RERANKER_PROBE_ERRORS[e]);
  return t("Провайдер ответил ошибкой ({code}).", { code: e.replace("http_", "HTTP ") });
}

export function RerankerSettings({ items, edit, onSaved }: { items: LlmView[]; edit: boolean; onSaved: (message: string) => void }) {
  const t = useT();
  const path = "/admin/settings/llm/reranker";
  const current = useOne<RerankerAdminView>(path);
  const [draft, setDraft] = useState<RerankerDraft | null>(null);
  const [probe, setProbe] = useState<RerankerProbeView | "busy" | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (current.error) return <Notice tone="bad">{current.error}</Notice>;
  if (!current.data) return null;

  const saved = current.data;
  const form = draft ?? toRerankerDraft(saved);
  const openConnections = items.filter((c) => c.status === "open");
  const presetSpec = saved.presets.find((p) => p.id === form.preset) ?? saved.presets[0];

  const update = (patch: Partial<RerankerDraft>) => {
    setDraft({ ...form, ...patch });
    setFieldErr({});
    setError(null);
  };

  const pickMode = (mode: RerankerMode) => {
    if (mode === "preset") {
      const p = presetSpec ?? saved.presets[0];
      update({
        mode,
        preset: p?.id ?? "cohere",
        baseUrl: p?.baseUrl ?? "",
        model: p?.models[0]?.id ?? "",
        clearKey: false,
      });
    } else if (mode === "local") {
      update({
        mode,
        baseUrl: saved.mode === "local" && saved.baseUrl ? saved.baseUrl : "",
        model: saved.mode === "local" && saved.model ? saved.model : "",
        clearKey: false,
      });
    } else {
      const firstOpen = openConnections[0];
      update({
        mode,
        connectionId: form.connectionId || firstOpen?.id || "",
        model: saved.mode === "connection" && saved.model ? saved.model : (firstOpen?.defaultModel ?? firstOpen?.models[0]?.id ?? ""),
        clearKey: false,
      });
    }
    setProbe(null);
  };

  const pickPreset = (preset: RerankerPresetId) => {
    const spec = saved.presets.find((p) => p.id === preset);
    update({
      preset,
      baseUrl: spec?.baseUrl ?? "",
      model: spec?.models[0]?.id ?? "",
    });
    setProbe(null);
  };

  const runProbe = async () => {
    setError(null);
    if (!form.model.trim()) {
      setFieldErr({ model: t("Укажите имя модели переранжирования") });
      return;
    }
    setProbe("busy");
    try {
      const body: Record<string, unknown> = {
        mode: form.mode,
        model: form.model.trim(),
        ...(form.mode === "preset" ? { preset: form.preset } : {}),
        ...(form.mode === "local" && form.baseUrl.trim() ? { baseUrl: form.baseUrl.trim() } : {}),
        ...(form.mode === "connection" && form.connectionId ? { connectionId: form.connectionId } : {}),
        ...(form.mode !== "connection" && form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
      };
      const res = await api<RerankerProbeView>(`${path}/probe`, { method: "POST", body });
      setProbe(res);
    } catch (e) {
      setProbe({
        ok: false,
        latencyMs: 0,
        error: e instanceof ApiError ? e.message : undefined,
      });
    }
  };

  const save = async () => {
    const check = validateRerankerDraft(form, saved, items);
    if (!check.ok) {
      setFieldErr(Object.fromEntries(Object.entries(check.errors).map(([k, v]) => [k, t(v)])));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await api<RerankerAdminView>(path, { method: "PUT", body: check.payload });
      current.setData(updated);
      setDraft(null);
      setProbe(null);
      onSaved(t("Настройка модели переранжирования сохранена."));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card testId="llm-reranker">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{t("Модель переранжирования (уточнение поиска)")}</h3>
            {saved.enabled ? (
              <Badge tone="ok" testId="reranker-status">
                {t("включена")}
              </Badge>
            ) : (
              <Badge testId="reranker-status">{t("выключена")}</Badge>
            )}
            {saved.hasKey ? (
              <Badge tone="ok" testId="reranker-has-key">
                <KeyRound className="me-1 inline h-3 w-3" />
                {t("ключ сохранён")}
              </Badge>
            ) : null}
            {saved.connectionClosed ? <Badge tone="bad">{t("подключение закрыто")}</Badge> : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("Уточняет порядок найденных документов перед ответом помощника без переиндексации. Ключ API хранится только в vault.")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{form.enabled ? t("Переранжирование включено") : t("Стандартный порядок")}</span>
          <Toggle checked={form.enabled} disabled={!edit || busy} testId="reranker-enabled" onChange={(enabled) => update({ enabled })} />
        </div>
      </div>

      {saved.connectionClosed ? (
        <Notice tone="bad">{t("Привязанное подключение LLM закрыто или удалено — переранжирование приостановлено.")}</Notice>
      ) : null}

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="grid gap-1.5 text-xs">
          {t("Источник модели")}
          <Choice<RerankerMode>
            value={form.mode}
            disabled={!edit || busy}
            testId="reranker-mode"
            className="w-full justify-between"
            options={[
              { value: "preset", label: t("Внешний провайдер (пресет)") },
              { value: "local", label: t("Локальный сервер") },
              { value: "connection", label: t("Существующее подключение LLM") },
            ]}
            onChange={pickMode}
          />
        </label>

        {form.mode === "preset" ? (
          <label className="grid gap-1.5 text-xs">
            {t("Провайдер")}
            <Choice<RerankerPresetId>
              value={form.preset}
              disabled={!edit || busy}
              testId="reranker-preset"
              className="w-full justify-between"
              options={saved.presets.map((p) => ({ value: p.id, label: p.label, hint: p.baseUrl.replace(/^https?:\/\//, "") }))}
              onChange={pickPreset}
            />
          </label>
        ) : form.mode === "connection" ? (
          <label className="grid gap-1.5 text-xs">
            {t("Подключение LLM")}
            <Choice<string>
              value={form.connectionId}
              disabled={!edit || busy || openConnections.length === 0}
              testId="reranker-connection"
              className="w-full justify-between"
              options={openConnections.map((c) => ({ value: c.id, label: c.title, hint: c.baseUrl }))}
              onChange={(connectionId) => update({ connectionId })}
            />
            {fieldErr.connectionId ? <span className="text-xs text-destructive">{fieldErr.connectionId}</span> : null}
          </label>
        ) : (
          <Field
            label={t("Адрес сервера переранжирования (baseUrl)")}
            value={form.baseUrl}
            onChange={(baseUrl) => update({ baseUrl })}
            testId="reranker-base-url"
            invalid={fieldErr.baseUrl}
            hint={t("Например: http://reranker.internal:8081")}
          />
        )}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {form.mode === "preset" && presetSpec ? (
          <label className="grid gap-1.5 text-xs">
            {t("Модель")}
            <Choice<string>
              value={form.model}
              disabled={!edit || busy}
              testId="reranker-model-select"
              className="w-full justify-between"
              options={presetSpec.models.map((m) => ({ value: m.id, label: m.label }))}
              onChange={(model) => update({ model })}
            />
            {fieldErr.model ? <span className="text-xs text-destructive">{fieldErr.model}</span> : null}
          </label>
        ) : (
          <Field
            label={t("Имя модели")}
            value={form.model}
            onChange={(model) => update({ model })}
            testId="reranker-model"
            invalid={fieldErr.model}
            hint={t("Например: BAAI/bge-reranker-v2-m3")}
          />
        )}

        <Field
          label={t("Кандидатов для уточнения (1–100)")}
          value={form.topN}
          onChange={(topN) => update({ topN })}
          testId="reranker-top-n"
          invalid={fieldErr.topN}
        />
      </div>

      {form.mode !== "connection" && edit ? (
        <div className="mt-4 grid gap-2 md:grid-cols-2 md:items-end">
          <Field
            label={form.mode === "local" ? t("API-ключ (необязательно для локального сервера)") : t("API-ключ провайдера")}
            type="password"
            value={form.apiKey}
            onChange={(apiKey) => update({ apiKey, clearKey: false })}
            testId="reranker-api-key"
            invalid={fieldErr.apiKey}
            hint={saved.hasKey && !form.clearKey ? t("Оставьте пустым, чтобы сохранить текущий ключ в vault.") : undefined}
          />
          {form.mode === "local" && saved.hasKey && !form.clearKey ? (
            <Button variant="ghost" onClick={() => update({ apiKey: "", clearKey: true })} data-testid="reranker-clear-key">
              {t("Удалить сохранённый ключ")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {probe && probe !== "busy" ? (
        <div className="mt-3">
          {probe.ok ? (
            <Notice tone="ok" testId="reranker-probe-ok">
              {t("Подключение работает: {ms} мс.", { ms: probe.latencyMs })}
            </Notice>
          ) : (
            <Notice tone="bad" testId="reranker-probe-error">
              {rerankerProbeError(t, probe.error)}
            </Notice>
          )}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive" data-testid="reranker-error">
          {error}
        </p>
      ) : null}

      {edit ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || probe === "busy"} onClick={() => void runProbe()} data-testid="reranker-probe">
            {probe === "busy" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {t("Проверить")}
          </Button>
          <Button disabled={busy} onClick={() => void save()} data-testid="reranker-save">
            {t("Сохранить")}
          </Button>
          {draft ? (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setProbe(null);
                setFieldErr({});
                setError(null);
              }}
            >
              {t("Отмена")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
