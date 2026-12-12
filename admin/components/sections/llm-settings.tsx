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
    setEditing(null);
    setMsg(text);
    await list.reload();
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

  const toggle = (m: Model, on: boolean) => setModels((cur) => (on ? [...cur, m] : cur.filter((x) => x.id !== m.id)));
  const addManual = () => {
    const v = manual.trim();
    if (!v || selected.has(v)) return;
    setModels((cur) => [...cur, { id: v }]);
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
        if (!models.length && r.models.length <= 6) setModels(r.models);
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
    setFieldErr(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const body = {
        title: title.trim(),
        baseUrl: baseUrl.trim(),
        models,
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
