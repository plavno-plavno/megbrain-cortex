"use client";

import { useState } from "react";
import { ArrowLeft, Cable, ChevronRight, Lock, Plus, RefreshCw, Trash2, Wrench } from "lucide-react";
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
import { McpWizard } from "@/components/mcp-wizard";
import { cn } from "@/lib/utils";
import { useT, type T } from "@/lib/i18n";

type Risk = "read" | "write" | "external" | "irreversible";
const RISK: { value: Risk; label: string }[] = [
  { value: "read", label: "чтение" },
  { value: "write", label: "запись" },
  { value: "external", label: "внешнее" },
  { value: "irreversible", label: "необратимое" },
];
const riskLabel = (t: T, r: Risk | null) => t(RISK.find((x) => x.value === r)?.label ?? "без класса");
const riskOptions = (t: T) => RISK.map((r) => ({ ...r, label: t(r.label) }));

interface BuiltinTool {
  key: string;
  name: string;
  version: number;
  queue: string;
  description: string;
  riskClass: Risk | null;
  systemOnly?: boolean;
  autoAttach?: "none" | "client-facing";
  managedByPlatform?: boolean;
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

function DeleteConnectionConfirm({
  conn,
  onClose,
  onDeleted,
}: {
  conn: { id: string; title: string | null };
  onClose: () => void;
  onDeleted: (revokedGrants: number) => Promise<void> | void;
}) {
  const t = useT();
  return (
    <Confirm
      title={t("Удалить подключение?")}
      object={`${conn.title ?? conn.id} (mcp:${conn.id})`}
      consequences={t(
        "Подключение, его инструменты и права всех ролей на них будут удалены; идущие запуски потеряют инструменты подключения. Секрет в vault не затрагивается. Подключение, которое использует опубликованный агент, удалить нельзя.",
      )}
      action={t("Удалить")}
      onClose={onClose}
      onConfirm={async (reason) => {
        const r = await api<{ revokedGrants: number }>(`/connections/${encodeURIComponent(conn.id)}`, {
          method: "DELETE",
          body: { reason },
        }).catch((e: unknown) => {
          if (e instanceof ApiError && e.code === "connection_in_use") {
            throw new ApiError(
              e.status,
              e.code,
              t("Подключение использует опубликованный агент ({agent}). Сначала уберите его из спеки агента или закройте подключение.", {
                agent: e.message.replace(/^.*?:\s*/, ""),
              }),
            );
          }
          throw e;
        });
        await onDeleted(r.revokedGrants);
      }}
    />
  );
}

/** Role permissions for a single tool: enabling a role adds a grant, disabling removes it. */
function RolesFor({ grant, roles, can, onChanged }: { grant: string; roles: RoleRow[]; can: Can; onChanged: () => Promise<void> }) {
  const t = useT();
  const [msg, setMsg] = useState<string | null>(null);
  const toggle = async (r: RoleRow, on: boolean) => {
    const next = on ? [...new Set([...r.grants, grant])] : r.grants.filter((g) => g !== grant);
    try {
      await api(`/roles/${r.id}/grants`, { method: "PUT", body: { permissions: next } });
      await onChanged();
      setMsg(null);
    } catch (e) {
      setMsg(errText(e, t("Права не изменены")));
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

/** "MCP Connections" or "Tools" (built-in) section — two menu items. */
export function ToolsSection({ can, kind }: { can: Can; kind: "connections" | "builtin" }) {
  const t = useT();
  const tab = kind;
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const roles = useList<RoleRow>("/admin/roles", { limit: 200 });
  // Databases are in their own section; only MCP servers are here.
  const conns = useList<ConnRow>("/admin/connections", { limit: 200, kind: "mcp" });
  const builtin = useList<BuiltinTool>("/admin/tools", { limit: 200 });
  const [msg, setMsg] = useState<Msg>(null);
  const [roleOf, setRoleOf] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ConnRow | null>(null);

  if (creating)
    return (
      <McpWizard
        onBack={() => (setCreating(false), void conns.reload())}
        onDone={(id) => {
          setCreating(false);
          void conns.reload();
          setOpen(id);
        }}
      />
    );
  if (open) return <ConnectionCard id={open} can={can} roles={roles.page?.data ?? []} reloadRoles={roles.reload} onBack={() => (setOpen(null), void conns.reload())} />;

  const setBuiltinRisk = async (tool: BuiltinTool, riskClass: Risk) => {
    setMsg(null);
    try {
      await api(`/tools/${encodeURIComponent(tool.name)}/${tool.version}/risk-class`, { method: "PUT", body: { riskClass } });
      await builtin.reload();
    } catch (e) {
      setMsg({ tone: "bad", text: errText(e, t("Класс не назначен")) });
    }
  };
  return (
    <Page
      testId={tab === "connections" ? "connections" : "tools"}
      title={tab === "connections" ? t("MCP подключения") : t("Инструменты")}
      lead={
        tab === "connections"
          ? t("MCP-подключения к внешним системам. Инструмент подключения доступен агентам, когда у него есть класс риска и право роли.")
          : t("Встроенные инструменты runtime. Инструмент доступен агентам, когда у него есть класс риска и право роли.")
      }
      actions={
        tab === "connections" && can("admin:connections:create") ? (
          <Button onClick={() => setCreating(true)} data-testid="connection-create-open">
            <Plus className="h-4 w-4" /> {t("Подключение")}
          </Button>
        ) : null
      }
    >
      {msg ? (
        <Notice tone={msg.tone} testId={tab === "connections" ? "connections-msg" : undefined}>
          {msg.text}
        </Notice>
      ) : null}
      {tab === "connections" ? (
        <List testId="connections-list" empty={t("Подключений пока нет.")}>
          {(conns.page?.data ?? []).map((c) => (
            <Row key={c.id} testId="connection-row" className="group" onClick={() => setOpen(c.id)}>
              <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                <Cable className="h-4 w-4 text-muted-foreground" />
              </span>
              <div className="row-title min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{c.title ?? c.id}</p>
                <p className="truncate text-xs text-muted-foreground">
                  <span className="font-mono">mcp:{c.id}</span> · {t("инструментов {n}", { n: c.tools })}
                  {c.pendingTools ? t(", без класса {n}", { n: c.pendingTools }) : ""}
                </p>
              </div>
              <Badge tone={c.status === "open" ? "ok" : "bad"}>{c.status === "open" ? t("открыто") : t("закрыто")}</Badge>
              {can("admin:connections:delete") ? (
                <button
                  type="button"
                  title={t("Удалить подключение")}
                  aria-label={t("Удалить {name}", { name: c.title ?? c.id })}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRemoving(c);
                  }}
                  className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground opacity-60 transition-[opacity,color,background-color] duration-500 hover:bg-red-500/10 hover:text-red-300 group-hover:opacity-100"
                  data-testid="connection-delete"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              ) : null}
              <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" />
            </Row>
          ))}
        </List>
      ) : (
        <List testId="builtin-list" empty={t("Встроенные инструменты ещё не зарегистрированы.")}>
          {(builtin.page?.data ?? []).map((b) => {
            const locked = Boolean(b.managedByPlatform);
            return (
              <li key={b.key} className="border-b border-border px-5 py-3 last:border-b-0" data-testid="builtin-row" data-tool={b.key}>
                <div className="flex flex-wrap items-center gap-3">
                  <Wrench className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {b.name}{" "}
                      <span className="text-xs text-muted-foreground">
                        v{b.version} · {b.queue}
                      </span>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{b.description}</p>
                  </div>
                  {b.autoAttach === "client-facing" ? (
                    <Badge testId="tool-platform-badge">
                      <Lock className="mr-1 inline h-3 w-3" />
                      {t("Предоставлен платформой")}
                    </Badge>
                  ) : null}
                  {b.systemOnly ? (
                    <Badge testId="tool-system-only-badge">
                      <Lock className="mr-1 inline h-3 w-3" />
                      {t("Только системный агент")}
                    </Badge>
                  ) : null}
                  {!b.riskClass ? <Badge tone="warn">{t("недоступен агентам")}</Badge> : null}
                  {!locked ? (
                    <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => setRoleOf(roleOf === b.key ? null : b.key)} data-testid="builtin-roles">
                      {t("Роли")}
                    </Button>
                  ) : null}
                </div>
                <div className="mt-2">
                  <Pills
                    value={b.riskClass ?? ""}
                    disabled={locked || !can("admin:tools:risk")}
                    onChange={(v) => !locked && v && void setBuiltinRisk(b, v)}
                    testId="builtin-risk"
                    options={riskOptions(t)}
                  />
                </div>
                {!locked && roleOf === b.key ? <RolesFor grant={`tool:use:${b.name}`} roles={roles.page?.data ?? []} can={can} onChanged={roles.reload} /> : null}
              </li>
            );
          })}
        </List>
      )}
      {removing ? (
        <DeleteConnectionConfirm
          conn={removing}
          onClose={() => setRemoving(null)}
          onDeleted={async (revokedGrants) => {
            await conns.reload();
            setMsg({
              tone: "ok",
              text: t("Подключение {name} удалено; снято прав ролей: {n}.", {
                name: removing.title ?? removing.id,
                n: revokedGrants,
              }),
            });
          }}
        />
      ) : null}
    </Page>
  );
}

export function ConnectionCard({ id, can, roles, reloadRoles, onBack }: { id: string; can: Can; roles: RoleRow[]; reloadRoles: () => Promise<void>; onBack: () => void }) {
  const t = useT();
  const c = useOne<Omit<ConnRow, "tools" | "pendingTools"> & { tools: ConnTool[] }>(`/connections/${encodeURIComponent(id)}`);
  const [confirm, setConfirm] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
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
      setMsg({ tone: "bad", text: errText(e, t("Не удалось выполнить действие")) });
    }
  };
  const d = c.data;
  if (!d)
    return (
      <Page testId="connection-card" title={id} lead={c.error ?? t("Загрузка…")}>
        {null}
      </Page>
    );
  const tools = d.tools.filter((x) => !x.missing);
  return (
    <Page
      testId="connection-card"
      title={d.title ?? d.id}
      lead={`mcp:${d.id} · ${d.url}`}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К списку")}
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={d.status === "open" ? "ok" : "bad"} testId="connection-status">
          {d.status === "open" ? t("открыто") : t("закрыто")}
        </Badge>
        <div className="flex-1" />
        {can("admin:connections:update") ? (
          <Button variant="outline" data-testid="tools-refresh" onClick={() => void act(async () => (await api(`${path}/tools/refresh`, { method: "POST", body: {} }), t("Список инструментов обновлён.")))}>
            <RefreshCw className="h-4 w-4" /> {t("Обновить инструменты")}
          </Button>
        ) : null}
        {can("admin:connections:close") && d.status === "open" ? (
          <Button variant="destructive" onClick={() => setConfirm(true)} data-testid="connection-close">
            {t("Закрыть")}
          </Button>
        ) : null}
        {can("admin:connections:close") && d.status === "closed" ? (
          <Button
            variant="outline"
            data-testid="connection-open"
            onClick={() => void act(async () => ((await api<{ status: string }>(`${path}/open`, { method: "POST", body: {} })).status === "open" ? t("Подключение снова открыто.") : t("Состояние не изменилось.")))}
          >
            {t("Открыть")}
          </Button>
        ) : null}
        {can("admin:connections:delete") ? (
          <Button variant="outline" onClick={() => setConfirmDelete(true)} data-testid="connection-card-delete">
            <Trash2 className="h-4 w-4" /> {t("Удалить")}
          </Button>
        ) : null}
      </div>
      {msg ? (
        <Notice tone={msg.tone} testId="connection-msg">
          {msg.text}
        </Notice>
      ) : null}
      {d.kind === "database" ? (
        <DatabaseParams id={d.id} canEdit={can("admin:connections:update")} onSaved={c.reload} />
      ) : (
        <Card title={t("Учётная запись")} testId="connection-auth">
          {d.auth.mode === "service_account" ? (
            <p className="text-sm">
              {t("Сервисная учётная запись, секрет в vault:")}{" "}
              <span className="font-mono text-xs" data-testid="secret-ref">
                {d.auth.secretRef}
              </span>
              <span className="block text-xs text-muted-foreground">{t("Значение секрета консоль не показывает и не принимает.")}</span>
            </p>
          ) : (
            <p className="text-sm">{d.auth.mode === "user_account" ? t("Авторизуется сотрудник, запускающий агента") : t("Без авторизации")}</p>
          )}
          {d.lastError ? <p className="mt-2 text-xs text-destructive">{t("Последняя ошибка: {error}", { error: d.lastError })}</p> : null}
          <p className="mt-1 text-xs text-muted-foreground">{t("Инструменты обновлены {date}", { date: fmt(d.toolsRefreshedAt) })}</p>
        </Card>
      )}
      {can("admin:connections:update") && d.tools.some((x) => !x.missing) ? (
        <Card title={d.kind === "database" ? t("Класс риска для всех таблиц и запросов") : t("Класс риска для всех инструментов")} testId="risk-all">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2" data-testid="risk-all-buttons">
              {RISK.map((r) => {
                const live = d.tools.filter((x) => !x.missing);
                const on = live.length > 0 && live.every((x) => x.riskClass === r.value);
                return (
                  <Button key={r.value} variant={on ? "default" : "outline"} aria-pressed={on} data-value={r.value} onClick={() => setBulkRisk(r.value)}>
                    {t(r.label)}
                  </Button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              {d.kind === "database"
                ? t("Меняет класс сразу у всех инструментов базы; по одному — ниже. «Запись», «внешнее» и «необратимое» идут через согласование сотрудника.")
                : t("Меняет класс сразу у всех инструментов подключения; по одному — ниже. «Запись», «внешнее» и «необратимое» идут через согласование сотрудника.")}
            </p>
          </div>
        </Card>
      ) : null}
      {bulkRisk ? (
        <Confirm
          title={t("Класс «{risk}» для всех инструментов?", { risk: riskLabel(t, bulkRisk) })}
          object={t("{name} (mcp:{id}): {n} инстр.", { name: d.title ?? d.id, id: d.id, n: d.tools.filter((x) => !x.missing).length })}
          consequences={
            bulkRisk === "read"
              ? t("Все инструменты станут «чтением» и будут выполняться без согласования — в том числе изменяющие данные. Выбирайте, только если учётка базы может лишь читать.")
              : t("Классы отдельных инструментов будут заменены. Действия этих классов помощник выполняет только после согласования сотрудника.")
          }
          action={t("Применить")}
          onClose={() => setBulkRisk(null)}
          onConfirm={async () => {
            const r = await api<{ changed: string[] }>(`${path}/risk-class`, { method: "PUT", body: { riskClass: bulkRisk } });
            await c.reload();
            setMsg({ tone: "ok", text: r.changed.length ? t("Класс «{risk}» назначен: {n} инстр.", { risk: riskLabel(t, bulkRisk), n: r.changed.length }) : t("Все инструменты уже в этом классе.") });
          }}
        />
      ) : null}
      <List testId="connection-tools" empty={d.auth.mode === "user_account" ? t("Инструменты появятся после первого входа сотрудника в сервис.") : t("Инструменты ещё не получены.")}>
        {tools.map((tool) => (
          <li key={tool.name} className="border-b border-border px-5 py-3 last:border-b-0" data-testid="connection-tool" data-tool={tool.name}>
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm">{tool.name}</p>
                {tool.description ? <p className="truncate text-xs text-muted-foreground">{tool.description}</p> : null}
              </div>
              {tool.riskClass ? (
                <Badge testId="tool-risk">{riskLabel(t, tool.riskClass)}</Badge>
              ) : (
                <>
                  <Badge tone="warn" testId="tool-unavailable">
                    {t("недоступен агентам")}
                  </Badge>
                  {can("admin:connections:update") ? (
                    <Button variant="outline" className="px-3 py-1 text-xs" onClick={() => setAssigning(tool.name)} data-testid="tool-assign">
                      {t("Назначить класс")}
                    </Button>
                  ) : null}
                </>
              )}
              <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => setRoleOf(roleOf === tool.name ? null : tool.name)}>
                {t("Роли")}
              </Button>
            </div>
            {(tool.riskClass || assigning === tool.name) && can("admin:connections:update") ? (
              <div className="mt-2">
                <Pills
                  value={tool.riskClass ?? ""}
                  testId="tool-risk-pills"
                  options={riskOptions(t)}
                  onChange={(v) =>
                    v &&
                    void act(async () => {
                      await api(`${path}/tools/${encodeURIComponent(tool.name)}/risk-class`, { method: "PUT", body: { riskClass: v } });
                      setAssigning(null);
                      return t("Инструменту {name} назначен класс «{risk}».", { name: tool.name, risk: riskLabel(t, v) });
                    })
                  }
                />
              </div>
            ) : null}
            {roleOf === tool.name ? <RolesFor grant={`connection:use:${d.id}:${tool.name}`} roles={roles} can={can} onChanged={reloadRoles} /> : null}
          </li>
        ))}
      </List>
      {confirm ? (
        <Confirm
          title={t("Закрыть подключение?")}
          object={`${d.title ?? d.id} (mcp:${d.id})`}
          consequences={t("Инструменты подключения станут недоступны всем агентам, в том числе в идущих запусках. Настройки, классы риска и права ролей сохранятся — подключение можно открыть снова.")}
          action={t("Закрыть")}
          onClose={() => setConfirm(false)}
          onConfirm={async (reason) => {
            const r = await api<{ status: string }>(`${path}/close`, { method: "POST", body: { reason } });
            await c.reload();
            setMsg({ tone: "ok", text: r.status === "closed" ? t("Подключение закрыто.") : t("Состояние: {status}", { status: r.status }) });
          }}
        />
      ) : null}
      {confirmDelete ? (
        <DeleteConnectionConfirm
          conn={{ id: d.id, title: d.title }}
          onClose={() => setConfirmDelete(false)}
          onDeleted={() => {
            onBack();
          }}
        />
      ) : null}
    </Page>
  );
}

/** Connection registration: for a service account, only a reference to the vault secret is needed. */
export function CreateConnection({ onBack, kind = "mcp" }: { onBack: () => void; kind?: "mcp" | "database" }) {
  const [f, setF] = useState({ id: "", title: "", url: "", mode: "none" as "none" | "service_account" | "user_account", secretRef: "", kind: kind as "mcp" | "database", engine: "postgres" });
  const t = useT();
  const [msg, setMsg] = useState<Msg>(null);
  const save = async () => {
    setMsg(null);
    const auth = f.mode === "service_account" ? { mode: f.mode, secretRef: f.secretRef.trim() } : { mode: f.mode };
    try {
      await api("/connections", { method: "POST", body: { id: f.id.trim(), title: f.title.trim() || undefined, url: f.url.trim(), transport: "streamable-http", kind: f.kind, ...(f.kind === "database" ? { engine: f.engine } : {}), auth } });
      onBack();
    } catch (e) {
      setMsg({ tone: "bad", text: errText(e, t("Подключение не создано")) });
    }
  };
  return (
    <Page
      testId="connection-create"
      title={t("Новое подключение")}
      lead={t("MCP-сервер по Streamable HTTP. После создания получите список инструментов и назначьте им классы риска.")}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("Назад")}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label={t("Идентификатор (латиница, например erp)")} value={f.id} onChange={(id) => setF({ ...f, id })} testId="conn-id" />
        <Field label={t("Название")} value={f.title} onChange={(title) => setF({ ...f, title })} testId="conn-title" />
        <Field label={t("Адрес сервера (https://…)")} value={f.url} onChange={(url) => setF({ ...f, url })} testId="conn-url" />
        {f.kind === "database" ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">{t("Движок")}</p>
            <div className="flex flex-col gap-4" data-testid="conn-engine">
              {ENGINE_GROUPS.map((g) => (
                <div key={g} className="flex flex-col gap-2">
                  <p className="text-[13px] uppercase tracking-wider text-muted-foreground/70">{t(g)}</p>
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
                          <span className="truncate">{t(e.label)}</span>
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
            { value: "none", label: t("без авторизации") },
            { value: "service_account", label: t("сервисная учётная запись") },
            { value: "user_account", label: t("учётная запись пользователя") },
          ]}
        />
        {f.mode === "service_account" ? (
          <Field
            label={t("Ссылка на секрет в vault")}
            hint={t("Вид путь#поле, например megabrain/erp#token. Значение секрета сюда не вводится.")}
            value={f.secretRef}
            onChange={(secretRef) => setF({ ...f, secretRef })}
            testId="conn-secret-ref"
          />
        ) : null}
      </div>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <div className="flex justify-end">
        <Button onClick={() => void save()} disabled={!f.id || !f.url} data-testid="conn-save">
          {t("Создать")}
        </Button>
      </div>
    </Page>
  );
}
