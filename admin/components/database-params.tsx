"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { api, ApiError } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { Button } from "@/components/ui/button";
import { Card, Field, Notice } from "@/components/ui/fields";
import { useT } from "@/lib/i18n";

type Key = "host" | "port" | "database" | "user" | "connectionString" | "catalog" | "schema";
interface Source {
  name: string;
  type: string;
  values: Partial<Record<Key, string | number>>;
  password: "env" | "set" | "none";
  passwordEnv: string | null;
  readOnly: boolean;
}
interface Info {
  editable: boolean;
  reason?: string;
  file: string | null;
  managed?: boolean;
  sources: Source[];
}

const LABEL: Record<Key, string> = {
  host: "Адрес сервера",
  port: "Порт",
  database: "Имя базы",
  user: "Пользователь",
  connectionString: "Строка подключения",
  catalog: "Каталог",
  schema: "Схема",
};
const ORDER: Key[] = ["host", "port", "database", "user", "connectionString", "catalog", "schema"];

/** Database connection settings (MCP Toolbox sources): validated edits, password stored in vault. */
export function DatabaseParams({ id, canEdit, onSaved }: { id: string; canEdit: boolean; onSaved: () => Promise<void> | void }) {
  const t = useT();
  const info = useOne<Info>(`/connections/${encodeURIComponent(id)}/database`);
  const [form, setForm] = useState<Record<string, Record<string, string>>>({});
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "ok" | "bad"; text: string }>({ kind: "idle" });

  const reset = (d: Info | null) => {
    if (!d) return;
    setForm(Object.fromEntries(d.sources.map((s) => [s.name, { ...Object.fromEntries(Object.entries(s.values).map(([k, v]) => [k, String(v)])), password: "" }])));
  };
  useEffect(() => reset(info.data), [info.data]);

  if (info.error) return <Notice tone="bad">{info.error}</Notice>;
  const d = info.data;
  if (!d) return null;
  if (!d.editable)
    return (
      <Card title={t("Параметры подключения")} testId="database-params">
        <p className="text-sm text-muted-foreground">{t("Эта база не настроена в папке MCP Toolbox — параметры задаются на стороне её MCP-сервера.")}</p>
      </Card>
    );

  const isSqlite = (s: Source) => s.type === "sqlite";
  const dirty = d.sources.some((s) => {
    const f = form[s.name] ?? {};
    return f.password !== "" || ORDER.some((k) => s.values[k] !== undefined && String(s.values[k]) !== (f[k] ?? ""));
  });
  const invalid = d.sources.some((s) => {
    const f = form[s.name] ?? {};
    return ORDER.some((k) => s.values[k] !== undefined && !(f[k] ?? "").trim()) || (f.port !== undefined && !/^\d{1,5}$/.test(f.port));
  });

  const save = async () => {
    setState({ kind: "busy" });
    const sources = d.sources
      .map((s) => {
        const f = form[s.name] ?? {};
        const out: Record<string, string | number> = { name: s.name };
        for (const k of ORDER) if (s.values[k] !== undefined && String(s.values[k]) !== f[k]) out[k] = k === "port" ? Number(f[k]) : f[k].trim();
        if (f.password) out.password = f.password;
        return out;
      })
      .filter((o) => Object.keys(o).length > 1);
    try {
      await api(`/connections/${encodeURIComponent(id)}/database`, { method: "PUT", body: { sources } });
      await info.reload();
      await onSaved();
      setState({ kind: "ok", text: t("Параметры проверены и сохранены. MCP Toolbox уже работает с новыми.") });
    } catch (e) {
      setState({ kind: "bad", text: e instanceof ApiError ? e.message : t("Параметры не сохранены") });
    }
  };

  // Variable name is rendered in monospace, so the sentence is split at the placeholder.
  const envNote = t("Пароль задан переменной окружения стенда {env} и меняется в infra/stand/.env.").split("{env}");

  const summary = d.sources
    .map((s) => {
      const v = s.values;
      const where = isSqlite(s) ? String(v.database ?? "") : v.connectionString ? String(v.connectionString) : `${v.host ?? ""}${v.port ? `:${v.port}` : ""}${v.database ? `/${v.database}` : ""}`;
      return v.user ? `${where} · ${v.user}` : where;
    })
    .join("; ");

  return (
    <section className="rounded-2xl border border-border bg-card px-5 py-4" data-testid="database-params" data-open={open}>
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 text-left" aria-expanded={open} data-testid="database-params-toggle">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{t("Параметры подключения")}</span>
          {open ? null : (
            <span className="block truncate text-xs text-muted-foreground" data-testid="database-params-summary">
              {summary}
            </span>
          )}
        </span>
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform duration-500", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="mt-4 flex flex-col gap-6">
          {d.sources.map((s) => (
            <div key={s.name} className="flex flex-col gap-4" data-testid="database-source" data-source={s.name}>
              {d.sources.length > 1 ? (
                <p className="text-xs text-muted-foreground">
                  {t("Учётка")} <span className="font-mono">{s.name}</span>
                  {s.readOnly ? ` · ${t("только чтение")}` : ""}
                </p>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                {ORDER.filter((k) => s.values[k] !== undefined).map((k) => (
                  <div key={k} className={k === "host" || k === "connectionString" || (k === "database" && isSqlite(s)) ? "sm:col-span-2" : ""}>
                    <Field
                      label={k === "database" && isSqlite(s) ? t("Путь к файлу базы") : t(LABEL[k])}
                      value={form[s.name]?.[k] ?? ""}
                      onChange={(v) => setForm({ ...form, [s.name]: { ...form[s.name], [k]: v } })}
                      testId={`param-${s.name}-${k}`}
                      invalid={k === "port" && form[s.name]?.port !== undefined && !/^\d{1,5}$/.test(form[s.name].port) ? t("Число от 1 до 65535") : null}
                    />
                  </div>
                ))}
                {s.password === "env" && !d.managed ? (
                  <div className="sm:col-span-2">
                    <p className="text-xs text-muted-foreground">
                      {envNote[0]}
                      <span className="font-mono">{s.passwordEnv}</span>
                      {envNote[1]}
                    </p>
                  </div>
                ) : isSqlite(s) ? null : (
                  <Field
                    label={s.password === "none" ? t("Пароль") : t("Новый пароль")}
                    type="password"
                    value={form[s.name]?.password ?? ""}
                    onChange={(v) => setForm({ ...form, [s.name]: { ...form[s.name], password: v } })}
                    testId={`param-${s.name}-password`}
                    hint={s.password === "none" ? t("Сейчас без пароля.") : t("Пусто — оставить прежний. Хранится в vault.")}
                  />
                )}
              </div>
            </div>
          ))}
          {state.kind === "busy" ? (
            <Notice testId="params-busy">
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> {t("MCP Toolbox проверяет подключение с новыми параметрами…")}
              </span>
            </Notice>
          ) : state.kind !== "idle" ? (
            <Notice tone={state.kind} testId="params-msg">
              {state.text}
            </Notice>
          ) : null}
          {canEdit ? (
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={!dirty || state.kind === "busy"} onClick={() => (reset(d), setState({ kind: "idle" }))} data-testid="params-reset">
                {t("Отменить")}
              </Button>
              <Button disabled={!dirty || invalid || state.kind === "busy"} onClick={() => void save()} data-testid="params-save">
                {t("Проверить и сохранить")}
              </Button>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">{t("Конфигурация: toolbox/conf.d/{file}. Новые параметры сначала проверяются — если toolbox не подключится к базе, ничего не меняется.", { file: d.file ?? "" })}</p>
        </div>
      ) : null}
    </section>
  );
}
