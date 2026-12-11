"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Loader2, Lock, PencilLine, ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { DbIcon, ENGINE_GROUPS, ENGINES } from "@/components/db-icon";
import { Button } from "@/components/ui/button";
import { Card, Field, Notice } from "@/components/ui/fields";
import { useT } from "@/lib/i18n";

type FieldKey = "host" | "port" | "database" | "user" | "password" | "path" | "connectionString" | "catalog" | "schema";
type Spec = { fields: FieldKey[]; required: FieldKey[]; port: number | null };
type Access = "read" | "full";

const STEPS = ["Движок", "Подключение", "Название и доступ", "Проверка"] as const;

const FIELD: Record<FieldKey, { label: string; hint?: string; type?: string }> = {
  host: { label: "Адрес сервера", hint: "Как его видит MCP Toolbox: db.company.local, 10.0.0.5; база на этой машине — host.docker.internal." },
  port: { label: "Порт" },
  database: { label: "Имя базы" },
  user: { label: "Пользователь", hint: "Лучше отдельная учётка для помощника с минимальными правами." },
  password: { label: "Пароль", type: "password", hint: "Хранится в vault; в cortex и журнале его нет." },
  path: { label: "Путь к файлу базы", hint: "Путь внутри контейнера MCP Toolbox, например /data/sales/sales.db." },
  connectionString: { label: "Строка подключения", hint: "host:port/service_name, например db.company.local:1521/ORCLPDB1." },
  catalog: { label: "Каталог" },
  schema: { label: "Схема" },
};

/** Where write restriction is enforced by toolbox itself vs. only by database account privileges. */
const ENFORCED_READ_ONLY = new Set(["postgres", "cockroachdb"]);

const TRANSLIT: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "c",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ы: "y",
  э: "e",
  ю: "yu",
  я: "ya",
};
const slugOf = (title: string) => {
  const s = [...title.toLowerCase()]
    .map((c) => TRANSLIT[c] ?? c)
    .join("")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^[^a-z]+/, "");
  return s.slice(0, 40);
};
const ID = /^[a-z][a-z0-9_]{1,40}$/;

/** Database connection wizard via MCP Toolbox: engine → connection → name and access → test. */
export function DatabaseWizard({ onBack, onDone, onManual }: { onBack: () => void; onDone: (id: string) => void; onManual: () => void }) {
  const t = useT();
  const [specs, setSpecs] = useState<Record<string, Spec> | null>(null);
  const [step, setStep] = useState(0);
  const [engine, setEngine] = useState<string | null>(null);
  const [values, setValues] = useState<Partial<Record<FieldKey, string>>>({});
  const [title, setTitle] = useState("");
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [access, setAccess] = useState<Access>("read");
  const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "ok"; tools: { name: string; riskClass: string }[] } | { kind: "bad"; text: string }>({ kind: "idle" });
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    api<{ engines: Record<string, Spec> }>("/connections/databases/engines")
      .then((r) => setSpecs(r.engines))
      // Empty string means an error without an API message; a fallback message is used on display.
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : ""));
  }, []);

  const spec = engine && specs ? specs[engine] : null;
  const label = engine ? (ENGINES[engine] ? t(ENGINES[engine].label) : engine) : "";

  const missing = useMemo(() => (spec ? spec.required.filter((f) => !(values[f] ?? "").trim()) : []), [spec, values]);
  const portBad = values.port !== undefined && values.port !== "" && !/^\d{1,5}$/.test(values.port);
  const canNext = [!!spec, !!spec && missing.length === 0 && !portBad, title.trim() !== "" && ID.test(id)][step] ?? false;

  const pick = (e: string) => {
    if (!specs?.[e]) return;
    setEngine(e);
    const s = specs[e];
    setValues(s.port ? { port: String(s.port) } : {});
    setStep(1);
  };

  const submit = async () => {
    if (!engine || !spec) return;
    setState({ kind: "busy" });
    const body: Record<string, unknown> = { id, title: title.trim(), engine, access };
    for (const f of spec.fields) {
      const v = (values[f] ?? "").trim();
      if (v !== "" || f === "password") body[f] = f === "port" ? Number(v) : f === "password" ? (values.password ?? "") : v;
    }
    if (!body.password) delete body.password;
    try {
      const r = await api<{ tools: { name: string; riskClass: string }[] }>("/connections/databases", { method: "POST", body });
      setState({ kind: "ok", tools: r.tools });
    } catch (e) {
      const text =
        e instanceof ApiError
          ? e.code === "connection_exists"
            ? t("Подключение с идентификатором «{id}» уже есть — выберите другой на шаге «Название и доступ».", { id })
            : e.code === "toolbox_not_configured"
              ? t("MCP Toolbox не настроен в cortex (CORTEX_TOOLBOX_URL, CORTEX_TOOLBOX_CONFIG_DIR).")
              : e.message
          : t("Подключение не создано");
      setState({ kind: "bad", text });
    }
  };

  return (
    <Page
      testId="database-wizard"
      title={t("Новая база данных")}
      lead={t("Помощник получит доступ к базе через MCP Toolbox. Пароль уходит в vault, в cortex хранится только подключение и права.")}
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
              onClick={() => setStep(i)}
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

      {loadError !== null ? <Notice tone="bad">{loadError || t("Не удалось загрузить движки")}</Notice> : null}

      {step === 0 ? (
        <Card>
          <div className="flex flex-col gap-5 px-5 py-5" data-testid="wizard-engines">
            {ENGINE_GROUPS.map((g) => {
              const list = Object.entries(ENGINES).filter(([k, e]) => e.group === g && k !== "other");
              if (!list.length) return null;
              return (
                <div key={g} className="flex flex-col gap-2">
                  <p className="text-[13px] uppercase tracking-wider text-muted-foreground/70">{t(g)}</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                    {list.map(([k, e]) => {
                      const ok = !!specs?.[k];
                      return (
                        <button
                          key={k}
                          type="button"
                          disabled={!ok}
                          onClick={() => pick(k)}
                          title={ok ? undefined : t("Мастер пока не настраивает этот движок — подключите готовый MCP-сервер базы")}
                          className={cn(
                            "flex items-center gap-3 rounded-xl border px-2.5 py-2 text-left text-sm transition-colors duration-500",
                            engine === k ? "border-white bg-white/10" : "border-input",
                            ok ? "text-foreground/80 hover:border-white/50 hover:text-foreground" : "cursor-not-allowed opacity-40",
                          )}
                          data-testid="wizard-engine"
                          data-value={k}
                        >
                          <DbIcon engine={k} className="h-8 w-8 rounded-lg" />
                          <span className="min-w-0 flex-1 truncate">{t(e.label)}</span>
                          {ok ? null : <span className="text-[12px] text-muted-foreground">{t("вручную")}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
              <p className="text-xs text-muted-foreground">{t("Неактивные движки мастер пока не настраивает. Для них — готовый MCP-сервер базы.")}</p>
              <Button variant="ghost" onClick={onManual} data-testid="wizard-manual">
                <PencilLine className="h-4 w-4" /> {t("Готовый MCP-сервер")}
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      {step === 1 && spec ? (
        <Card>
          <div className="flex flex-col gap-4 px-5 py-5">
            <div className="flex items-center gap-3">
              <DbIcon engine={engine!} className="h-10 w-10" />
              <div>
                <p className="text-[18px] font-medium">{label}</p>
                <p className="text-xs text-muted-foreground">{t("Данные для входа в базу")}</p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {spec.fields.map((f) => (
                <div key={f} className={cn(f === "host" || f === "connectionString" || f === "path" ? "sm:col-span-2" : "")}>
                  <Field
                    label={spec.required.includes(f) ? t(FIELD[f].label) : t("{label} (необязательно)", { label: t(FIELD[f].label) })}
                    type={FIELD[f].type}
                    value={values[f] ?? ""}
                    onChange={(v) => setValues({ ...values, [f]: v })}
                    testId={`wizard-${f}`}
                    hint={FIELD[f].hint ? t(FIELD[f].hint) : undefined}
                    invalid={f === "port" && portBad ? t("Число от 1 до 65535") : null}
                  />
                </div>
              ))}
            </div>
          </div>
        </Card>
      ) : null}

      {step === 2 && spec ? (
        <Card>
          <div className="flex flex-col gap-5 px-5 py-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t("Название (видят администраторы и помощник)")}
                value={title}
                autoFocus
                onChange={(v) => {
                  setTitle(v);
                  if (!idTouched) setId(slugOf(v));
                }}
                testId="wizard-title"
              />
              <Field
                label={t("Идентификатор")}
                value={id}
                onChange={(v) => {
                  setIdTouched(true);
                  setId(v.toLowerCase());
                }}
                testId="wizard-id"
                invalid={id !== "" && !ID.test(id) ? t("Латиница, цифры и _; начинается с буквы, 2–41 символ") : null}
                hint={id ? t("Подключение mcp:{id}, инструменты {id}_…", { id }) : t("Заполнится из названия")}
              />
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">{t("Что помощнику можно делать с базой")}</p>
              <div className="grid gap-2 sm:grid-cols-2" data-testid="wizard-access">
                {(
                  [
                    {
                      value: "read",
                      icon: Lock,
                      title: t("Только чтение"),
                      text: ENFORCED_READ_ONLY.has(engine!) ? t("Запросы на чтение. Запись запрещена на уровне подключения.") : t("Запросы на чтение. Запись запрещается только правами учётки — дайте ей лишь SELECT."),
                    },
                    { value: "full", icon: ShieldCheck, title: t("Чтение и запись"), text: t("Любые SQL-запросы. Каждый запрос помощника идёт через согласование сотрудника.") },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={access === o.value}
                    data-value={o.value}
                    onClick={() => setAccess(o.value)}
                    className={cn("flex items-start gap-3 rounded-xl border px-4 py-3 text-left transition-colors duration-500", access === o.value ? "border-white bg-white/10" : "border-input hover:border-white/50")}
                  >
                    <o.icon className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      <span className="block text-sm font-medium">{o.title}</span>
                      <span className="block text-xs text-muted-foreground">{o.text}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </Card>
      ) : null}

      {step === 3 && spec ? (
        <Card>
          <div className="flex flex-col gap-4 px-5 py-5" data-testid="wizard-summary">
            <div className="flex items-center gap-3">
              <DbIcon engine={engine!} className="h-10 w-10" />
              <div className="min-w-0">
                <p className="truncate text-[18px] font-medium">{title}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {label} · mcp:{id} · {access === "read" ? t("только чтение") : t("чтение и запись")}
                </p>
              </div>
            </div>
            <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1.5 text-sm">
              {spec.fields
                .filter((f) => (values[f] ?? "") !== "")
                .map((f) => (
                  <div key={f} className="contents">
                    <dt className="text-muted-foreground">{t(FIELD[f].label)}</dt>
                    <dd className="truncate">{f === "password" ? "••••••••" : values[f]}</dd>
                  </div>
                ))}
            </dl>
            {state.kind === "busy" ? (
              <Notice testId="wizard-busy">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> {t("MCP Toolbox подключается к базе…")}
                </span>
              </Notice>
            ) : null}
            {state.kind === "bad" ? (
              <Notice tone="bad" testId="wizard-error">
                {state.text}
              </Notice>
            ) : null}
            {state.kind === "ok" ? (
              <Notice tone="ok" testId="wizard-ok">
                {t("База подключена. Инструменты: {tools}. Доступ ролям выдаётся в карточке роли, категория «Базы данных».", {
                  tools: state.tools.map((x) => `${x.name} (${x.riskClass === "read" ? t("чтение") : t("запись")})`).join(", "),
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
            <Button variant="ghost" disabled={state.kind === "busy"} onClick={() => (setState({ kind: "idle" }), setStep(step - 1))} data-testid="wizard-prev">
              <ArrowLeft className="h-4 w-4" /> {t("Назад")}
            </Button>
          )}
          {step < 3 ? (
            <Button disabled={!canNext} onClick={() => setStep(step + 1)} data-testid="wizard-next">
              {t("Далее")} <ArrowRight className="h-4 w-4" />
            </Button>
          ) : state.kind === "ok" ? (
            <Button onClick={() => onDone(id)} data-testid="wizard-done">
              {t("Готово")}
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
