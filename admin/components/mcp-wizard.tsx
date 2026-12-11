"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, BadgeCheck, BookOpen, Check, KeyRound, Loader2, PencilLine, RefreshCw, Search } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card, Field, Notice } from "@/components/ui/fields";
import { useI18n, useT } from "@/lib/i18n";

interface Header {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
}
interface Entry {
  id: number;
  name: string;
  title: string;
  description: string;
  url: string;
  websiteUrl: string | null;
  headers: Header[];
  version: string | null;
  category: string;
  official: boolean;
  hasIcon: boolean;
}
interface Status {
  entries: number;
  updatedAt: string | null;
  refreshing: boolean;
  loaded: number;
  error: string | null;
  source: string;
}

const STEPS = ["Источник", "Сервер", "Доступ и название", "Проверка"] as const;
const ID = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const idFrom = (s: string) =>
  s
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^(www|mcp|api)\./, "")
    .split(/[./]/)[0]
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};
const vendorOf = (e: Entry) => /^(?:com|io|ai|dev|app|so|co|net|org|us|cloud)\.(?:github\.)?([a-z0-9-]+)\//.exec(e.name)?.[1] ?? null;
const titleOf = (e: Entry) => {
  if (e.title !== e.name) return e.title;
  const v = (e.official ? vendorOf(e) : null) ?? e.name.split("/").pop() ?? e.name;
  return v.charAt(0).toUpperCase() + v.slice(1);
};
const CATEGORIES: { key: string; label: string }[] = [
  { key: "dev", label: "Разработка" },
  { key: "tasks", label: "Задачи и проекты" },
  { key: "docs", label: "Документы и знания" },
  { key: "crm", label: "CRM и продажи" },
  { key: "finance", label: "Финансы и платежи" },
  { key: "commerce", label: "Интернет-магазины" },
  { key: "marketing", label: "Маркетинг и аналитика" },
  { key: "comms", label: "Почта и общение" },
  { key: "data", label: "Данные и базы" },
  { key: "cloud", label: "Облако и DevOps" },
  { key: "security", label: "Безопасность" },
  { key: "design", label: "Дизайн и медиа" },
  { key: "search", label: "Поиск и веб" },
  { key: "ai", label: "ИИ и агенты" },
  { key: "other", label: "Другое" },
];
const fmt = (d: string | null, locale: string) => (d ? new Date(d).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : "—");

/** MCP connection wizard: from catalog (official MCP registry) or manual → key and name → test. */
export function McpWizard({ onBack, onDone }: { onBack: () => void; onDone: (id: string) => void }) {
  const t = useT();
  const [step, setStep] = useState(0);
  const [path, setPath] = useState<"catalog" | "manual" | null>(null);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [access, setAccess] = useState<"service" | "user">("service");
  const [title, setTitle] = useState("");
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "ok"; tools: string[]; pendingLogin?: boolean } | { kind: "bad"; text: string; auth?: boolean }>({ kind: "idle" });

  const target = path === "catalog" ? (entry?.url ?? "") : url.trim();
  const urlOk = /^https?:\/\/\S+$/.test(target);
  const authHeader = entry?.headers.find((h) => /^authorization$/i.test(h.name));
  const otherHeaders = entry?.headers.filter((h) => !/^authorization$/i.test(h.name) && h.isRequired) ?? [];
  const canNext = [path !== null, urlOk, title.trim() !== "" && ID.test(id) && !(access === "service" && authHeader?.isRequired && !token.trim())][step - 0] ?? false;

  const choose = (e: Entry) => {
    setEntry(e);
    setTitle(titleOf(e));
    if (!idTouched) setId(idFrom(e.websiteUrl || e.url) || idFrom(e.name.split("/").pop() ?? ""));
    setState({ kind: "idle" });
    setStep(2);
  };

  const submit = async (mode = access) => {
    setState({ kind: "busy" });
    try {
      const r = await api<{ tools: string[]; pendingLogin?: boolean }>("/connections/mcp", {
        method: "POST",
        body: {
          id,
          title: title.trim(),
          url: target,
          access: mode,
          ...(mode === "service" && token.trim() ? { token: token.trim() } : {}),
          ...(entry && path === "catalog" ? { catalogName: entry.name } : {}),
        },
      });
      setState({ kind: "ok", tools: r.tools, pendingLogin: r.pendingLogin });
    } catch (e) {
      if (e instanceof ApiError)
        setState({
          kind: "bad",
          auth: e.code === "mcp_needs_auth",
          text: e.code === "connection_exists" ? t("Подключение «{id}» уже есть — смените идентификатор на шаге «Доступ и название».", { id }) : e.message,
        });
      else setState({ kind: "bad", text: t("Подключение не создано") });
    }
  };

  return (
    <Page
      testId="mcp-wizard"
      title={t("Новое MCP-подключение")}
      lead={t("MCP-сервер даёт помощнику инструменты внешнего сервиса. Ключ доступа уходит в vault, в cortex хранится только ссылка на него.")}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К списку")}
        </Button>
      }
    >
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-3 text-sm" data-testid="wizard-steps" data-step={step}>
        {STEPS.map((s, i) => (
          <li key={s} className="flex items-center gap-2">
            <button
              type="button"
              disabled={i >= step || state.kind === "busy" || state.kind === "ok"}
              onClick={() => (setState({ kind: "idle" }), setStep(i))}
              className={cn("flex items-center gap-2 rounded-full py-1 pl-1 pr-3 transition-colors duration-500", i === step ? "text-foreground" : i < step ? "text-foreground/70 hover:text-foreground" : "text-muted-foreground/60")}
            >
              <span className={cn("grid h-6 w-6 place-items-center rounded-full border text-xs", i === step ? "border-white bg-white text-black" : i < step ? "border-white/40" : "border-input")}>
                {i < step ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              {t(s)}
            </button>
            {i < STEPS.length - 1 ? <span className="h-px w-6 bg-border" /> : null}
          </li>
        ))}
      </ol>

      {step === 0 ? (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="mcp-path">
          {(
            [
              { value: "catalog", icon: BookOpen, title: t("Из каталога"), text: t("Готовые удалённые MCP-серверы из официального реестра MCP: найдите сервис по названию — адрес подставится сам.") },
              { value: "manual", icon: PencilLine, title: t("Вручную"), text: t("Свой или внутренний MCP-сервер: укажите адрес (streamable HTTP) и, если нужен, ключ доступа.") },
            ] as const
          ).map((o) => (
            <button
              key={o.value}
              type="button"
              data-value={o.value}
              onClick={() => (setPath(o.value), setEntry(null), setStep(1))}
              className={cn("flex items-start gap-4 rounded-2xl border bg-card px-5 py-5 text-left transition-colors duration-500 hover:border-white/50", path === o.value ? "border-white" : "border-border")}
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent">
                <o.icon className="h-5 w-5" />
              </span>
              <span>
                <span className="block text-[18px] font-medium">{o.title}</span>
                <span className="mt-1 block text-sm text-muted-foreground">{o.text}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {step === 1 && path === "catalog" ? <Catalog selected={entry} onPick={choose} /> : null}

      {step === 1 && path === "manual" ? (
        <Card>
          <div className="flex flex-col gap-4">
            <Field
              label={t("Адрес MCP-сервера")}
              value={url}
              autoFocus
              onChange={setUrl}
              testId="mcp-url"
              hint={t("Streamable HTTP, например https://mcp.example.com/mcp или http://intranet:8080/mcp.")}
              invalid={url !== "" && !urlOk ? t("Нужен адрес http(s)://…") : null}
            />
          </div>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <div className="flex flex-col gap-5">
            {entry && path === "catalog" ? (
              <div className="flex items-start gap-3">
                <ServerIcon entry={entry} />
                <div className="min-w-0">
                  <p className="text-[18px] font-medium">{titleOf(entry)}</p>
                  <p className="truncate text-xs text-muted-foreground">{entry.url}</p>
                </div>
              </div>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t("Название")}
                value={title}
                onChange={(v) => {
                  setTitle(v);
                  if (!idTouched) setId(idFrom(v.replace(/\s+/g, "-")) || id);
                }}
                testId="mcp-title"
              />
              <Field
                label={t("Идентификатор")}
                value={id}
                onChange={(v) => (setIdTouched(true), setId(v.toLowerCase()))}
                testId="mcp-id"
                invalid={id !== "" && !ID.test(id) ? t("Латиница, цифры, - и _; 2–64 символа") : null}
                hint={id ? t("Подключение mcp:{id}", { id }) : undefined}
              />
              <div className="flex flex-col gap-2 sm:col-span-2" data-testid="mcp-access">
                <p className="text-sm text-muted-foreground">{t("Авторизация")}</p>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { value: "service", label: t("Общий ключ cortex") },
                      { value: "user", label: t("Авторизуется сотрудник") },
                    ] as const
                  ).map((o) => (
                    <button key={o.value} type="button" data-value={o.value} className={chip(access === o.value)} onClick={() => setAccess(o.value)}>
                      {o.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  {access === "service"
                    ? t("Все агенты ходят на сервер с одним ключом. Без ключа — если сервер открыт.")
                    : t("Ключ в cortex не задаётся: агент работает под учётной записью сотрудника, который его запустил, — тот входит в сервис сам (например, из основного помощника). Инструменты появятся после первого входа.")}
                </p>
              </div>
              {access === "service" ? (
                <div className="sm:col-span-2">
                  <Field
                    label={authHeader ? (authHeader.isRequired ? t("Ключ доступа") : t("Ключ доступа (необязательно)")) : t("Ключ доступа (если сервер его требует)")}
                    type="password"
                    value={token}
                    onChange={setToken}
                    testId="mcp-token"
                    hint={authHeader?.description ? t("{description} Хранится в vault.", { description: authHeader.description }) : t("Передаётся заголовком Authorization: Bearer …; хранится в vault, в cortex и журнале его нет.")}
                  />
                </div>
              ) : null}
            </div>
            {otherHeaders.length ? (
              <Notice tone="bad">{t("Сервер требует заголовки {headers} — их подключения cortex пока не передают. Подключение может не пройти проверку.", { headers: otherHeaders.map((h) => h.name).join(", ") })}</Notice>
            ) : null}
          </div>
        </Card>
      ) : null}

      {step === 3 ? (
        <Card>
          <div className="flex flex-col gap-4" data-testid="mcp-summary">
            <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">{t("Название")}</dt>
              <dd>{title}</dd>
              <dt className="text-muted-foreground">{t("Подключение")}</dt>
              <dd className="font-mono text-xs leading-5">mcp:{id}</dd>
              <dt className="text-muted-foreground">{t("Адрес")}</dt>
              <dd className="truncate">{target}</dd>
              <dt className="text-muted-foreground">{t("Авторизация")}</dt>
              <dd>{access === "user" ? t("авторизуется сотрудник") : token.trim() ? t("общий ключ, будет в vault") : t("без ключа")}</dd>
              {entry && path === "catalog" ? (
                <>
                  <dt className="text-muted-foreground">{t("Из каталога")}</dt>
                  <dd className="truncate font-mono text-xs leading-5">{entry.name}</dd>
                </>
              ) : null}
            </dl>
            {state.kind === "busy" ? (
              <Notice testId="mcp-busy">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> {t("Подключаемся к серверу и получаем список инструментов…")}
                </span>
              </Notice>
            ) : null}
            {state.kind === "bad" ? (
              <Notice tone="bad" testId="mcp-error">
                {state.text}
              </Notice>
            ) : null}
            {state.kind === "bad" && state.auth && access === "service" && !token.trim() ? (
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" onClick={() => (setAccess("user"), void submit("user"))} data-testid="mcp-as-user">
                  {t("Создать — авторизуется сотрудник")}
                </Button>
                <span className="text-xs text-muted-foreground">{t("Агент войдёт в сервис под учётной записью того, кто его запускает.")}</span>
              </div>
            ) : null}
            {state.kind === "ok" && state.pendingLogin ? (
              <Notice tone="ok" testId="mcp-ok">
                {t("Подключение создано. Сервер требует вход — инструменты появятся, когда сотрудник впервые авторизуется в сервисе.")}
              </Notice>
            ) : state.kind === "ok" ? (
              <Notice tone="ok" testId="mcp-ok">
                {t("Подключено, инструментов: {n}{list}. Дальше — классы риска в карточке подключения: без класса инструмент агентам недоступен.", {
                  n: state.tools.length,
                  list: state.tools.length ? ` (${state.tools.slice(0, 8).join(", ")}${state.tools.length > 8 ? "…" : ""})` : "",
                })}
              </Notice>
            ) : null}
          </div>
        </Card>
      ) : null}

      {step > 0 ? (
        <div className="flex items-center justify-between">
          {state.kind === "ok" ? (
            <span />
          ) : (
            <Button variant="ghost" disabled={state.kind === "busy"} onClick={() => (setState({ kind: "idle" }), setStep(state.kind === "bad" && state.auth ? 2 : step - 1))} data-testid="wizard-prev">
              {state.kind === "bad" && state.auth ? (
                <>
                  <KeyRound className="h-4 w-4" /> {t("Указать ключ")}
                </>
              ) : (
                <>
                  <ArrowLeft className="h-4 w-4" /> {t("Назад")}
                </>
              )}
            </Button>
          )}
          {step === 1 && path === "catalog" ? (
            <span />
          ) : step < 3 ? (
            <Button disabled={!canNext} onClick={() => setStep(step + 1)} data-testid="wizard-next">
              {t("Далее")} <ArrowRight className="h-4 w-4" />
            </Button>
          ) : state.kind === "ok" ? (
            <Button onClick={() => onDone(id)} data-testid="wizard-done">
              {t("Открыть подключение")}
            </Button>
          ) : (
            <Button disabled={state.kind === "busy"} onClick={() => void submit()} data-testid="wizard-submit">
              {state.kind === "bad" ? t("Повторить проверку") : t("Подключить и проверить")}
            </Button>
          )}
        </div>
      ) : null}
    </Page>
  );
}

const chip = (on: boolean) => cn("rounded-full border px-3 py-1 text-xs transition-colors duration-500", on ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:border-white/60 hover:text-foreground");

type Brand = { path: string; hex: string };
let brands: Promise<Map<string, Brand>> | null = null;
/** simple-icons brand logos — split into a separate chunk, loaded only when the catalog is open. */
const loadBrands = () =>
  (brands ??= import("simple-icons").then((m) => {
    const out = new Map<string, Brand>();
    for (const v of Object.values(m) as unknown[]) {
      const i = v as { slug?: string; path?: string; hex?: string };
      if (i?.slug && i.path && i.hex) out.set(i.slug, { path: i.path, hex: i.hex });
    }
    return out;
  }));

/** Brand keys for an official server: service name and primary domain (mcp.notion.com → notion). */
const brandKeys = (e: Entry) => {
  if (!e.official) return [];
  const labels = host(e.url).toLowerCase().split(".");
  const site = labels.length >= 2 ? labels[labels.length - 2] : "";
  return [vendorOf(e), site].filter((x): x is string => !!x).map((x) => x.replace(/[^a-z0-9]/g, ""));
};

/** Server icon: brand logo (official servers) → registry icon via cortex → initial letter. */
function ServerIcon({ entry }: { entry: Entry }) {
  const [brand, setBrand] = useState<Brand | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    const keys = brandKeys(entry);
    if (!keys.length) return;
    let live = true;
    void loadBrands().then((m) => {
      const b = keys.map((k) => m.get(k)).find(Boolean);
      if (live && b) setBrand(b);
    });
    return () => {
      live = false;
    };
  }, [entry]);
  if (brand) {
    const light = parseInt(brand.hex.slice(0, 2), 16) * 0.299 + parseInt(brand.hex.slice(2, 4), 16) * 0.587 + parseInt(brand.hex.slice(4, 6), 16) * 0.114 > 160;
    return (
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/10" style={{ background: `#${brand.hex}`, color: light ? "#000" : "#fff" }} data-icon="brand" aria-hidden>
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
          <path d={brand.path} />
        </svg>
      </span>
    );
  }
  if (entry.hasIcon && !imgFailed)
    return (
      <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-white/10 bg-white" data-icon="registry" aria-hidden>
        <img src={`/api/connections/catalog/${entry.id}/icon`} alt="" className="h-full w-full object-contain" loading="lazy" onError={() => setImgFailed(true)} />
      </span>
    );
  return <Mono text={titleOf(entry)} />;
}

function Mono({ text }: { text: string }) {
  const letter = (text.trim()[0] ?? "?").toUpperCase();
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/10 text-sm font-semibold text-white" style={{ background: `hsl(${h} 45% 32%)` }} aria-hidden>
      {letter}
    </span>
  );
}

/** Catalog: search by name, description, and URL; fetched from the official MCP registry. */
function Catalog({ selected, onPick }: { selected: Entry | null; onPick: (e: Entry) => void }) {
  const { t, locale } = useI18n();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [official, setOfficial] = useState<"" | "true" | "false">("true");
  const [res, setRes] = useState<{ data: Entry[]; total: number; facets: Record<string, number>; status: Status } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const h = setTimeout(
      () =>
        void api<{ data: Entry[]; total: number; facets: Record<string, number>; status: Status }>(
          `/connections/catalog?limit=30&q=${encodeURIComponent(q)}${category ? `&category=${category}` : ""}${official ? `&official=${official}` : ""}`,
        )
          .then((r) => (setRes(r), setError(null)))
          .catch((e) => setError(e instanceof ApiError ? e.message : "")),
      q ? 250 : 0,
    );
    return () => clearTimeout(h);
  }, [q, tick, category, official]);

  const refreshing = res?.status.refreshing;
  useEffect(() => {
    if (!refreshing) return;
    const h = setInterval(() => setTick((x) => x + 1), 2000);
    return () => clearInterval(h);
  }, [refreshing]);

  const refresh = async () => {
    await api("/connections/catalog/refresh", { method: "POST", body: {} }).catch(() => undefined);
    setTick((x) => x + 1);
  };

  const st = res?.status;
  return (
    <div className="flex flex-col gap-4" data-testid="mcp-catalog">
      <div className="flex items-center gap-3">
        <label className="flex flex-1 items-center gap-3 border-b border-input py-2 text-sm transition-colors duration-500 focus-within:border-white/60">
          <Search className="h-4 w-4 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("Найти сервис: jira, github, notion, stripe…")}
            className="w-full bg-transparent outline-none placeholder:text-muted-foreground"
            autoFocus
            data-testid="catalog-search"
          />
        </label>
        <Button variant="outline" disabled={!!refreshing} onClick={() => void refresh()} data-testid="catalog-refresh">
          {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} {st?.entries ? t("Обновить") : t("Загрузить каталог")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="catalog-status">
        {refreshing
          ? t("Загрузка из реестра MCP… записей: {n}", { n: st?.loaded ?? 0 })
          : st
            ? t("Серверов в каталоге: {n} · обновлён {date} · источник — официальный реестр MCP", { n: st.entries.toLocaleString(locale), date: fmt(st.updatedAt, locale) })
            : "…"}
        {st?.error ? <span className="text-destructive"> · {t("ошибка загрузки: {error}", { error: st.error })}</span> : null}
      </p>
      <div className="flex flex-col gap-3" data-testid="catalog-filters">
        <div className="flex flex-wrap gap-1.5" data-testid="catalog-official-filter">
          {(
            [
              { v: "true", label: t("Официальные") },
              { v: "false", label: t("Неофициальные") },
              { v: "", label: t("Все") },
            ] as const
          ).map((o) => (
            <button key={o.v || "all"} type="button" aria-pressed={official === o.v} data-value={o.v || "all"} onClick={() => setOfficial(o.v)} className={chip(official === o.v)}>
              {o.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5" data-testid="catalog-categories">
          <button type="button" aria-pressed={!category} data-value="all" onClick={() => setCategory("")} className={chip(!category)}>
            {t("Все категории")}
          </button>
          {CATEGORIES.filter((c) => (res?.facets[c.key] ?? 0) > 0 || category === c.key).map((c) => (
            <button key={c.key} type="button" aria-pressed={category === c.key} data-value={c.key} onClick={() => setCategory(category === c.key ? "" : c.key)} className={chip(category === c.key)}>
              {t(c.label)} <span className="opacity-60">{(res?.facets[c.key] ?? 0).toLocaleString(locale)}</span>
            </button>
          ))}
        </div>
      </div>
      {error !== null ? <Notice tone="bad">{error || t("Каталог не загрузился")}</Notice> : null}
      {st && st.entries === 0 && !refreshing ? <Notice testId="catalog-empty">{t("Каталог пуст. Нажмите «Загрузить каталог» — cortex загрузит удалённые MCP-серверы из официального реестра (несколько минут).")}</Notice> : null}
      {res && res.data.length ? (
        <div className="overflow-hidden rounded-2xl border border-border bg-card" data-testid="catalog-list">
          {res.data.map((e, i) => (
            <button
              key={e.id}
              type="button"
              onClick={() => onPick(e)}
              className={cn("flex w-full items-start gap-4 px-5 py-4 text-left transition-colors duration-500 hover:bg-white/[0.03]", i < res.data.length - 1 && "border-b border-border", selected?.id === e.id && "bg-white/[0.05]")}
              data-testid="catalog-entry"
              data-name={e.name}
            >
              <ServerIcon entry={e} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[18px] font-medium">{titleOf(e)}</span>
                  {e.official ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/40 px-2 py-0.5 text-[12px] text-emerald-300" data-testid="catalog-official">
                      <BadgeCheck className="h-3 w-3" /> {t("официальный")}
                    </span>
                  ) : null}
                  {e.headers.some((h) => /^authorization$/i.test(h.name)) ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-input px-2 py-0.5 text-[12px] text-muted-foreground">
                      <KeyRound className="h-3 w-3" /> {t("ключ")}
                    </span>
                  ) : null}
                </span>
                <span className="line-clamp-2 text-sm text-muted-foreground">{e.description || e.name}</span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground/70">{host(e.url)}</span>
              </span>
              <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      ) : res && st && st.entries > 0 ? (
        <Notice>{official === "true" ? t("Официальных серверов не найдено — посмотрите «Все» или подключите сервер вручную.") : t("Ничего не найдено. Попробуйте другое слово, другую категорию или подключите сервер вручную.")}</Notice>
      ) : null}
      {res && res.total > res.data.length ? <p className="text-xs text-muted-foreground">{t("Показаны первые {n} из {total} — уточните поиск.", { n: res.data.length, total: res.total.toLocaleString(locale) })}</p> : null}
    </div>
  );
}
