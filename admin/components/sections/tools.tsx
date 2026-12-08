"use client";

import { useState } from "react";
import { ArrowLeft, Cable, ChevronRight, Plus, RefreshCw, Wrench } from "lucide-react";
import { api, ApiError, fmt } from "@/lib/api";
import { useList, useOne } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Pills, Row, Toggle } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import type { RoleRow } from "./roles";
import { DbIcon, ENGINE_GROUPS, ENGINES } from "@/components/db-icon";
import { DatabaseParams } from "@/components/database-params";
import { cn } from "@/lib/utils";

type Risk = "read" | "write" | "external" | "irreversible";
const RISK: { value: Risk; label: string }[] = [
  { value: "read", label: "чтение" },
  { value: "write", label: "запись" },
  { value: "external", label: "внешнее" },
  { value: "irreversible", label: "необратимое" },
];
const riskLabel = (r: Risk | null) => RISK.find((x) => x.value === r)?.label ?? "без класса";

interface BuiltinTool {
  key: string;
  name: string;
  version: number;
  queue: string;
  description: string;
  riskClass: Risk | null;
}
interface ConnRow {
  id: string;
  title: string | null;
  url: string;
  transport: string;
  auth: { mode: "none" | "user_account" } | { mode: "service_account"; secretRef: string };
  status: "open" | "closed";
  kind?: "mcp" | "database";
  engine?: string | null;
  tools: number;
  pendingTools: number;
  toolsRefreshedAt: string | null;
  lastError: string | null;
}
interface ConnTool {
  name: string;
  description: string | null;
  riskClass: Risk | null;
  missing: boolean;
}
type Msg = { tone: "ok" | "bad"; text: string } | null;
const errText = (e: unknown, d: string) => (e instanceof ApiError ? e.message : d);

/** Права ролей на один инструмент: включение роли добавляет грант, выключение — снимает. */
function RolesFor({ grant, roles, can, onChanged }: { grant: string; roles: RoleRow[]; can: Can; onChanged: () => Promise<void> }) {
  const [msg, setMsg] = useState<string | null>(null);
  const toggle = async (r: RoleRow, on: boolean) => {
    const next = on ? [...new Set([...r.grants, grant])] : r.grants.filter((g) => g !== grant);
    try {
      await api(`/roles/${r.id}/grants`, { method: "PUT", body: { permissions: next } });
      await onChanged();
      setMsg(null);
    } catch (e) {
      setMsg(errText(e, "Права не изменены"));
    }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 px-3 py-2" data-testid="tool-roles">
      {roles
        .filter((r) => r.name !== "superuser")
        .map((r) => (
          <label key={r.id} className="flex items-center gap-2 text-xs">
            <Toggle checked={r.grants.includes(grant)} disabled={!can("admin:roles:write")} onChange={(v) => void toggle(r, v)} testId={`grant-${r.name}`} />
            {r.description ?? r.name}
          </label>
        ))}
      {msg ? <span className="text-xs text-destructive">{msg}</span> : null}
    </div>
  );
}

/** Раздел «MCP подключения» или «Инструменты» (встроенные) — два пункта меню. */
export function ToolsSection({ can, kind }: { can: Can; kind: "connections" | "builtin" }) {
  const tab = kind;
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const roles = useList<RoleRow>("/admin/roles", { limit: 200 });
  // Базы данных — в своём разделе; здесь только MCP-серверы.
  const conns = useList<ConnRow>("/admin/connections", { limit: 200, kind: "mcp" });
  const builtin = useList<BuiltinTool>("/admin/tools", { limit: 200 });
  const [msg, setMsg] = useState<Msg>(null);
  const [roleOf, setRoleOf] = useState<string | null>(null);

  if (creating) return <CreateConnection onBack={() => (setCreating(false), void conns.reload())} />;
  if (open) return <ConnectionCard id={open} can={can} roles={roles.page?.data ?? []} reloadRoles={roles.reload} onBack={() => (setOpen(null), void conns.reload())} />;

  const setBuiltinRisk = async (t: BuiltinTool, riskClass: Risk) => {
    setMsg(null);
    try {
      await api(`/tools/${encodeURIComponent(t.name)}/${t.version}/risk-class`, { method: "PUT", body: { riskClass } });
      await builtin.reload();
    } catch (e) {
      setMsg({ tone: "bad", text: errText(e, "Класс не назначен") });
    }
  };
  return (
    <Page
      testId={tab === "connections" ? "connections" : "tools"}
      title={tab === "connections" ? "MCP подключения" : "Инструменты"}
      lead={
        tab === "connections"
          ? "MCP-подключения к внешним системам. Инструмент подключения доступен агентам, когда у него есть класс риска и право роли."
          : "Встроенные инструменты runtime. Инструмент доступен агентам, когда у него есть класс риска и право роли."
      }
      actions={
        tab === "connections" && can("admin:connections:create") ? (
          <Button onClick={() => setCreating(true)} data-testid="connection-create-open">
            <Plus className="h-4 w-4" /> Подключение
          </Button>
        ) : null
      }
    >
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      {tab === "connections" ? (
        <List testId="connections-list" empty="Подключений пока нет.">
          {(conns.page?.data ?? []).map((c) => (
            <Row key={c.id} testId="connection-row" onClick={() => setOpen(c.id)}>
              <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                <Cable className="h-4 w-4 text-muted-foreground" />
              </span>
              <div className="row-title min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{c.title ?? c.id}</p>
                <p className="truncate text-xs text-muted-foreground">
                  <span className="font-mono">mcp:{c.id}</span> · инструментов {c.tools}
                  {c.pendingTools ? `, без класса ${c.pendingTools}` : ""}
                </p>
              </div>
              <Badge tone={c.status === "open" ? "ok" : "bad"}>{c.status === "open" ? "открыто" : "закрыто"}</Badge>
              <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" />
            </Row>
          ))}
        </List>
      ) : (
        <List testId="builtin-list" empty="Встроенные инструменты ещё не зарегистрированы.">
          {(builtin.page?.data ?? []).map((t) => (
            <li key={t.key} className="border-b border-border px-5 py-3 last:border-b-0" data-testid="builtin-row">
              <div className="flex items-center gap-3">
                <Wrench className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {t.name} <span className="text-xs text-muted-foreground">v{t.version} · {t.queue}</span>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{t.description}</p>
                </div>
                {!t.riskClass ? <Badge tone="warn">недоступен агентам</Badge> : null}
                <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => setRoleOf(roleOf === t.key ? null : t.key)}>
                  Роли
                </Button>
              </div>
              <div className="mt-2">
                <Pills value={t.riskClass ?? ""} disabled={!can("admin:tools:risk")} onChange={(v) => v && void setBuiltinRisk(t, v)} testId="builtin-risk" options={RISK} />
              </div>
              {roleOf === t.key ? <RolesFor grant={`tool:use:${t.name}`} roles={roles.page?.data ?? []} can={can} onChanged={roles.reload} /> : null}
            </li>
          ))}
        </List>
      )}
    </Page>
  );
}

export function ConnectionCard({ id, can, roles, reloadRoles, onBack }: { id: string; can: Can; roles: RoleRow[]; reloadRoles: () => Promise<void>; onBack: () => void }) {
  const c = useOne<Omit<ConnRow, "tools" | "pendingTools"> & { tools: ConnTool[] }>(`/connections/${encodeURIComponent(id)}`);
  const [confirm, setConfirm] = useState(false);
  const [bulkRisk, setBulkRisk] = useState<Risk | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [roleOf, setRoleOf] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  const path = `/connections/${encodeURIComponent(id)}`;
  const act = async (fn: () => Promise<string>) => {
    setMsg(null);
    try {
      const text = await fn();
      await c.reload();
      setMsg({ tone: "ok", text });
    } catch (e) {
      setMsg({ tone: "bad", text: errText(e, "Не удалось выполнить действие") });
    }
  };
  const d = c.data;
  if (!d) return <Page testId="connection-card" title={id} lead={c.error ?? "Загрузка…"}>{null}</Page>;
  const tools = d.tools.filter((t) => !t.missing);
  return (
    <Page
      testId="connection-card"
      title={d.title ?? d.id}
      lead={`mcp:${d.id} · ${d.url}`}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> К списку
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={d.status === "open" ? "ok" : "bad"} testId="connection-status">
          {d.status === "open" ? "открыто" : "закрыто"}
        </Badge>
        <div className="flex-1" />
        {can("admin:connections:update") ? (
          <Button variant="outline" data-testid="tools-refresh" onClick={() => void act(async () => ((await api(`${path}/tools/refresh`, { method: "POST", body: {} })), "Список инструментов обновлён."))}>
            <RefreshCw className="h-4 w-4" /> Обновить инструменты
          </Button>
        ) : null}
        {can("admin:connections:close") && d.status === "open" ? (
          <Button variant="destructive" onClick={() => setConfirm(true)} data-testid="connection-close">
            Закрыть
          </Button>
        ) : null}
        {can("admin:connections:close") && d.status === "closed" ? (
          <Button
            variant="outline"
            data-testid="connection-open"
            onClick={() => void act(async () => ((await api<{ status: string }>(`${path}/open`, { method: "POST", body: {} })).status === "open" ? "Подключение снова открыто." : "Состояние не изменилось."))}
          >
            Открыть
          </Button>
        ) : null}
      </div>
      {msg ? <Notice tone={msg.tone} testId="connection-msg">{msg.text}</Notice> : null}
      {d.kind === "database" ? (
        <DatabaseParams id={d.id} canEdit={can("admin:connections:update")} onSaved={c.reload} />
      ) : (
      <Card title="Учётная запись" testId="connection-auth">
        {d.auth.mode === "service_account" ? (
          <p className="text-sm">
            Сервисная учётная запись, секрет в vault: <span className="font-mono text-xs" data-testid="secret-ref">{d.auth.secretRef}</span>
            <span className="block text-xs text-muted-foreground">Значение секрета консоль не показывает и не принимает.</span>
          </p>
        ) : (
          <p className="text-sm">{d.auth.mode === "user_account" ? "Учётная запись каждого пользователя" : "Без авторизации"}</p>
        )}
        {d.lastError ? <p className="mt-2 text-xs text-destructive">Последняя ошибка: {d.lastError}</p> : null}
        <p className="mt-1 text-xs text-muted-foreground">Инструменты обновлены {fmt(d.toolsRefreshedAt)}</p>
      </Card>
      )}
      {can("admin:connections:update") && d.tools.some((t) => !t.missing) ? (
        <Card title={d.kind === "database" ? "Класс риска для всех таблиц и запросов" : "Класс риска для всех инструментов"} testId="risk-all">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2" data-testid="risk-all-buttons">
              {RISK.map((r) => {
                const live = d.tools.filter((t) => !t.missing);
                const on = live.length > 0 && live.every((t) => t.riskClass === r.value);
                return (
                  <Button key={r.value} variant={on ? "default" : "outline"} aria-pressed={on} data-value={r.value} onClick={() => setBulkRisk(r.value)}>
                    {r.label}
                  </Button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              Меняет класс сразу у всех инструментов {d.kind === "database" ? "базы" : "подключения"}; по одному — ниже. «Запись», «внешнее» и «необратимое» идут через согласование сотрудника.
            </p>
          </div>
        </Card>
      ) : null}
      {bulkRisk ? (
        <Confirm
          title={`Класс «${riskLabel(bulkRisk)}» для всех инструментов?`}
          object={`${d.title ?? d.id} (mcp:${d.id}): ${d.tools.filter((t) => !t.missing).length} инстр.`}
          consequences={
            bulkRisk === "read"
              ? "Все инструменты станут «чтением» и будут выполняться без согласования — в том числе изменяющие данные. Выбирайте, только если учётка базы может лишь читать."
              : "Классы отдельных инструментов будут заменены. Действия этих классов помощник выполняет только после согласования сотрудника."
          }
          action="Применить"
          onClose={() => setBulkRisk(null)}
          onConfirm={async () => {
            const r = await api<{ changed: string[] }>(`${path}/risk-class`, { method: "PUT", body: { riskClass: bulkRisk } });
            await c.reload();
            setMsg({ tone: "ok", text: r.changed.length ? `Класс «${riskLabel(bulkRisk)}» назначен: ${r.changed.length} инстр.` : "Все инструменты уже в этом классе." });
          }}
        />
      ) : null}
      <List testId="connection-tools" empty="Инструменты ещё не получены.">
        {tools.map((t) => (
          <li key={t.name} className="border-b border-border px-5 py-3 last:border-b-0" data-testid="connection-tool" data-tool={t.name}>
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm">{t.name}</p>
                {t.description ? <p className="truncate text-xs text-muted-foreground">{t.description}</p> : null}
              </div>
              {t.riskClass ? (
                <Badge testId="tool-risk">{riskLabel(t.riskClass)}</Badge>
              ) : (
                <>
                  <Badge tone="warn" testId="tool-unavailable">
                    недоступен агентам
                  </Badge>
                  {can("admin:connections:update") ? (
                    <Button variant="outline" className="px-3 py-1 text-xs" onClick={() => setAssigning(t.name)} data-testid="tool-assign">
                      Назначить класс
                    </Button>
                  ) : null}
                </>
              )}
              <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => setRoleOf(roleOf === t.name ? null : t.name)}>
                Роли
              </Button>
            </div>
            {(t.riskClass || assigning === t.name) && can("admin:connections:update") ? (
              <div className="mt-2">
                <Pills
                  value={t.riskClass ?? ""}
                  testId="tool-risk-pills"
                  options={RISK}
                  onChange={(v) =>
                    v &&
                    void act(async () => {
                      await api(`${path}/tools/${encodeURIComponent(t.name)}/risk-class`, { method: "PUT", body: { riskClass: v } });
                      setAssigning(null);
                      return `Инструменту ${t.name} назначен класс «${riskLabel(v)}».`;
                    })
                  }
                />
              </div>
            ) : null}
            {roleOf === t.name ? <RolesFor grant={`connection:use:${d.id}:${t.name}`} roles={roles} can={can} onChanged={reloadRoles} /> : null}
          </li>
        ))}
      </List>
      {confirm ? (
        <Confirm
          title="Закрыть подключение?"
          object={`${d.title ?? d.id} (mcp:${d.id})`}
          consequences="Инструменты подключения станут недоступны всем агентам, в том числе в идущих запусках. Настройки, классы риска и права ролей сохранятся — подключение можно открыть снова."
          action="Закрыть"
          onClose={() => setConfirm(false)}
          onConfirm={async (reason) => {
            const r = await api<{ status: string }>(`${path}/close`, { method: "POST", body: { reason } });
            await c.reload();
            setMsg({ tone: "ok", text: r.status === "closed" ? "Подключение закрыто." : `Состояние: ${r.status}` });
          }}
        />
      ) : null}
    </Page>
  );
}

/** Регистрация подключения: для сервисной учётной записи — только ссылка на секрет в vault. */
export function CreateConnection({ onBack, kind = "mcp" }: { onBack: () => void; kind?: "mcp" | "database" }) {
  const [f, setF] = useState({ id: "", title: "", url: "", mode: "none" as "none" | "service_account" | "user_account", secretRef: "", kind: kind as "mcp" | "database", engine: "postgres" });
  const [msg, setMsg] = useState<Msg>(null);
  const save = async () => {
    setMsg(null);
    const auth = f.mode === "service_account" ? { mode: f.mode, secretRef: f.secretRef.trim() } : { mode: f.mode };
    try {
      await api("/connections", { method: "POST", body: { id: f.id.trim(), title: f.title.trim() || undefined, url: f.url.trim(), transport: "streamable-http", kind: f.kind, ...(f.kind === "database" ? { engine: f.engine } : {}), auth } });
      onBack();
    } catch (e) {
      setMsg({ tone: "bad", text: errText(e, "Подключение не создано") });
    }
  };
  return (
    <Page
      testId="connection-create"
      title="Новое подключение"
      lead="MCP-сервер по Streamable HTTP. После создания получите список инструментов и назначьте им классы риска."
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> Назад
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Идентификатор (латиница, например erp)" value={f.id} onChange={(id) => setF({ ...f, id })} testId="conn-id" />
        <Field label="Название" value={f.title} onChange={(title) => setF({ ...f, title })} testId="conn-title" />
        <Field label="Адрес сервера (https://…)" value={f.url} onChange={(url) => setF({ ...f, url })} testId="conn-url" />
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">Вид</p>
          <Pills
            value={f.kind}
            testId="conn-kind"
            options={[
              { value: "mcp", label: "MCP-сервер" },
              { value: "database", label: "база данных (MCP Toolbox)" },
            ]}
            onChange={(kind) => kind && setF({ ...f, kind })}
          />
        </div>
        {f.kind === "database" ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">Движок</p>
            <div className="flex flex-col gap-4" data-testid="conn-engine">
              {ENGINE_GROUPS.map((g) => (
                <div key={g} className="flex flex-col gap-2">
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground/70">{g}</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                    {Object.entries(ENGINES)
                      .filter(([, e]) => e.group === g)
                      .map(([engine, e]) => (
                        <button
                          key={engine}
                          type="button"
                          aria-pressed={f.engine === engine}
                          data-value={engine}
                          onClick={() => setF({ ...f, engine })}
                          className={cn(
                            "flex items-center gap-3 rounded-xl border px-2.5 py-2 text-left text-sm transition-colors duration-500",
                            f.engine === engine ? "border-white bg-white/10 text-foreground" : "border-input text-foreground/70 hover:border-white/50 hover:text-foreground",
                          )}
                        >
                          <DbIcon engine={engine} className="h-8 w-8 rounded-lg" />
                          <span className="truncate">{e.label}</span>
                        </button>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <Pills
          value={f.mode}
          onChange={(mode) => mode && setF({ ...f, mode })}
          testId="conn-auth"
          options={[
            { value: "none", label: "без авторизации" },
            { value: "service_account", label: "сервисная учётная запись" },
            { value: "user_account", label: "учётная запись пользователя" },
          ]}
        />
        {f.mode === "service_account" ? (
          <Field label="Ссылка на секрет в vault" hint="Вид путь#поле, например megabrain/erp#token. Значение секрета сюда не вводится." value={f.secretRef} onChange={(secretRef) => setF({ ...f, secretRef })} testId="conn-secret-ref" />
        ) : null}
      </div>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <div className="flex justify-end">
        <Button onClick={() => void save()} disabled={!f.id || !f.url} data-testid="conn-save">
          Создать
        </Button>
      </div>
    </Page>
  );
}
