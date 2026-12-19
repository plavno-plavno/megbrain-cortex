"use client";

import { useState } from "react";
import { ArrowLeft, Bot, ChevronRight, Eye, Lock, PencilLine, Plus, Trash2, Upload } from "lucide-react";
import { navigate } from "@/lib/nav";
import { api, ApiError, fmt, type Page as PageOf } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useList, useOne } from "@/lib/use-list";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Area, Badge, Card, Field, List, Notice, Pills, Row } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { useT } from "@/lib/i18n";
import { AgentTelemetryTab } from "./agent-telemetry";
import { RunTraceView } from "./run-trace";

interface AgentRow {
  id: string;
  title: string | null;
  description: string | null;
  owner: string;
  origin?: "tenant" | "platform";
  kind?: "custom" | "system";
  source?: "ci" | "builder" | "platform";
  status: "active" | "stopped";
  currentVersion: number | null;
  versions: number;
}
const isSystemAgent = (a: Pick<AgentRow, "kind" | "origin">) => a.kind === "system" || a.origin === "platform";
interface Version {
  version: number;
  uploadedBy: string;
  createdAt: string;
  spec: unknown;
}
interface Violation {
  path: string;
  message: string;
}

function parseAgentSub(sub?: string): {
  agentId: string | null;
  tab: "versions" | "telemetry";
  runId: string | null;
} {
  if (!sub) return { agentId: null, tab: "versions", runId: null };
  const parts = sub.split("/").filter(Boolean);
  const agentId = parts[0] ?? null;
  if (parts[1] === "telemetry") {
    return {
      agentId,
      tab: "telemetry",
      runId: parts.length > 2 ? parts.slice(2).join("/") : null,
    };
  }
  return { agentId, tab: "versions", runId: null };
}

function DeleteAgentConfirm({
  agent,
  onClose,
  onDeleted,
}: {
  agent: Pick<AgentRow, "id" | "title">;
  onClose: () => void;
  onDeleted: (revokedGrants: number) => Promise<void> | void;
}) {
  const t = useT();
  return (
    <Confirm
      title={t("Удалить агента?")}
      object={`${agent.title ?? agent.id} (${agent.id})`}
      consequences={t(
        "Агент, все его версии, черновик, привязки к пространствам и права ролей на запуск будут удалены безвозвратно; идущие запуски будут остановлены. Исторические логи запусков сохранятся. Агента, которого вызывает другой опубликованный агент, удалить нельзя.",
      )}
      action={t("Удалить")}
      onClose={onClose}
      onConfirm={async (reason) => {
        const r = await api<{ revokedGrants: number }>(`/agents/${encodeURIComponent(agent.id)}`, {
          method: "DELETE",
          body: { reason },
        }).catch((e: unknown) => {
          if (e instanceof ApiError && e.code === "agent_in_use") {
            throw new ApiError(
              e.status,
              e.code,
              t("Агента вызывает другой опубликованный агент ({agent}). Сначала уберите его из спеки вызывающего агента или остановите.", {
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

/** Agent list; `openId` opens the agent card at /agents/{id}[/telemetry[/{runId}]]. */
export function AgentsSection({ can, openId }: { can: Can; openId?: string }) {
  const t = useT();
  const parsed = parseAgentSub(openId);
  const open = parsed.agentId;
  const setOpen = (id: string | null) => navigate(id ? `/agents/${encodeURIComponent(id)}` : "/agents");
  const [upload, setUpload] = useState(false);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<AgentRow | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "active" | "stopped">("");
  const [p, setP] = useState(1);
  const debouncedQ = useDebouncedValue(q, 250);
  const list = useList<AgentRow>("/admin/agents", { q: debouncedQ, status, page: p, limit: 25 });
  // The agent might not be on the first page of the list: fetch the linked card with a separate request.
  const direct = useOne<PageOf<AgentRow>>(open ? `/admin/agents?q=${encodeURIComponent(open)}&limit=25` : null);
  if (creating) return <CreateView onBack={() => setCreating(false)} />;
  if (upload) return <UploadView onBack={() => (setUpload(false), void list.reload())} onOpen={(id) => (setUpload(false), setOpen(id), void list.reload())} />;
  const agent = list.page?.data.find((a) => a.id === open) ?? direct.data?.data.find((a) => a.id === open);
  const reload = async () => {
    await list.reload();
    await direct.reload();
  };
  if (open && !agent && !list.error && !direct.error && (list.page === null || direct.data === null)) {
    return (
      <Page testId="agent-card" title={open} lead={t("Загрузка…")}>
        {null}
      </Page>
    );
  }
  if (agent) {
    return (
      <AgentCard
        agent={agent}
        tab={parsed.tab}
        runId={parsed.runId}
        can={can}
        onBack={() => setOpen(null)}
        onTab={(next) =>
          navigate(
            next === "telemetry"
              ? `/agents/${encodeURIComponent(agent.id)}/telemetry`
              : `/agents/${encodeURIComponent(agent.id)}`,
          )
        }
        onSelectRun={(rid) =>
          navigate(
            rid
              ? `/agents/${encodeURIComponent(agent.id)}/telemetry/${encodeURIComponent(rid)}`
              : `/agents/${encodeURIComponent(agent.id)}/telemetry`,
          )
        }
        onChanged={reload}
        onDeleted={async (name, revokedGrants) => {
          setOpen(null);
          await reload();
          setMsg({ tone: "ok", text: t("Агент {name} удалён; снято прав ролей: {n}.", { name, n: revokedGrants }) });
        }}
      />
    );
  }
  return (
    <Page
      testId="agents"
      title={t("Агенты")}
      lead={t("Каталог агентов клиента и их версии.")}
      actions={
        <div className="flex gap-2">
          {can("admin:agents:edit") ? (
            <Button onClick={() => setCreating(true)} data-testid="agent-create-open">
              <Plus className="h-4 w-4" /> {t("Создать агента")}
            </Button>
          ) : null}
          {can("admin:agents:upload") ? (
            <Button variant="outline" onClick={() => setUpload(true)} data-testid="agent-upload-open">
              <Upload className="h-4 w-4" /> {t("Загрузить версию")}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Field label={t("Поиск по идентификатору или названию")} value={q} onChange={(v) => (setQ(v), setP(1))} testId="agents-search" />
        <Pills
          value={status}
          onChange={(v) => (setStatus(v), setP(1))}
          testId="agents-status"
          options={[
            { value: "", label: t("все") },
            { value: "active", label: t("работают") },
            { value: "stopped", label: t("остановлены") },
          ]}
        />
      </div>
      {msg ? (
        <Notice tone={msg.tone} testId="agents-msg">
          {msg.text}
        </Notice>
      ) : null}
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      <List testId="agents-list" empty={t("Агентов пока нет.")}>
        {(list.page?.data ?? []).map((a) => {
          const system = isSystemAgent(a);
          return (
            <Row key={a.id} testId="agent-row" className="group" onClick={() => setOpen(a.id)}>
              <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                <Bot className="h-4 w-4 text-muted-foreground" />
              </span>
              <div className="row-title min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{a.title ?? a.id}</p>
                <p className="truncate text-xs text-muted-foreground">
                  <span className="font-mono">{a.id}</span> · {a.owner === "platform" ? t("Платформа") : a.owner} · {a.currentVersion ? t("версий {n}, опубликована v{v}", { n: a.versions, v: a.currentVersion }) : t("версий {n}, не опубликован", { n: a.versions })}
                </p>
              </div>
              {system ? (
                <Badge testId="agent-system-badge">
                  <Lock className="mr-1 inline h-3 w-3" />
                  {t("Системный агент платформы")}
                </Badge>
              ) : null}
              <Badge tone={a.status === "active" ? "ok" : "bad"}>{a.status === "active" ? t("работает") : t("остановлен")}</Badge>
              {!system && can("admin:agents:delete") ? (
                <button
                  type="button"
                  title={t("Удалить агента")}
                  aria-label={t("Удалить {name}", { name: a.title ?? a.id })}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRemoving(a);
                  }}
                  className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground opacity-60 transition-[opacity,color,background-color] duration-500 hover:bg-red-500/10 hover:text-red-300 group-hover:opacity-100"
                  data-testid="agent-delete"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              ) : null}
              <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" />
            </Row>
          );
        })}
      </List>
      <Pager page={list.page as PageOf<unknown> | null} onPage={setP} />
      {removing ? (
        <DeleteAgentConfirm
          agent={removing}
          onClose={() => setRemoving(null)}
          onDeleted={async (revokedGrants) => {
            await reload();
            setMsg({
              tone: "ok",
              text: t("Агент {name} удалён; снято прав ролей: {n}.", {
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

function AgentCard({
  agent,
  tab,
  runId,
  can,
  onBack,
  onTab,
  onSelectRun,
  onChanged,
  onDeleted,
}: {
  agent: AgentRow;
  tab: "versions" | "telemetry";
  runId: string | null;
  can: Can;
  onBack: () => void;
  onTab: (tab: "versions" | "telemetry") => void;
  onSelectRun: (runId: string | null) => void;
  onChanged: () => Promise<void>;
  onDeleted: (name: string, revokedGrants: number) => Promise<void>;
}) {
  const t = useT();
  const versions = useOne<Version[]>(`/admin/agents/${encodeURIComponent(agent.id)}/versions`);
  const [shown, setShown] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const id = encodeURIComponent(agent.id);
  const system = isSystemAgent(agent);
  if (tab === "telemetry" && runId) {
    return (
      <RunTraceView
        runId={runId}
        can={can}
        onBack={() => onSelectRun(null)}
        onSelectRun={(next) => onSelectRun(next)}
      />
    );
  }
  const publish = async (v: number) => {
    setMsg(null);
    try {
      const r = await api<{ currentVersion: number }>(`/agents/${id}/versions/${v}/publish`, { method: "POST", body: {} });
      await onChanged();
      setMsg({ tone: "ok", text: t("Опубликована версия {v}.", { v: r.currentVersion ?? v }) });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не опубликовано") });
    }
  };
  const resume = async () => {
    setMsg(null);
    try {
      const r = await api<{ status: string }>(`/agents/${id}/resume`, { method: "POST", body: {} });
      await onChanged();
      setMsg({ tone: "ok", text: r.status === "active" ? t("Агент снова работает.") : t("Состояние: {status}", { status: r.status }) });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось включить") });
    }
  };
  return (
    <Page
      testId="agent-card"
      title={agent.title ?? agent.id}
      lead={t("{id} · владелец {owner}", { id: agent.id, owner: agent.owner === "platform" ? t("Платформа") : agent.owner })}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К списку")}
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={agent.status === "active" ? "ok" : "bad"} testId="agent-status">
          {agent.status === "active" ? t("работает") : t("остановлен")}
        </Badge>
        {system ? (
          <Badge testId="agent-system-badge">
            <Lock className="mr-1 inline h-3 w-3" />
            {t("Системный агент платформы")}
          </Badge>
        ) : null}
        <span className="text-xs text-muted-foreground" data-testid="agent-current">
          {agent.currentVersion ? t("опубликована v{v}", { v: agent.currentVersion }) : t("не опубликован")}
        </span>
        <div className="flex-1" />
        <Button variant="outline" onClick={() => navigate(`/agents/${encodeURIComponent(agent.id)}/edit`)} data-testid="agent-edit">
          {system ? (
            <>
              <Eye className="h-4 w-4" /> {t("Просмотреть в конструкторе")}
            </>
          ) : (
            <>
              <PencilLine className="h-4 w-4" /> {can("admin:agents:edit") ? t("Редактировать") : t("Открыть в конструкторе")}
            </>
          )}
        </Button>
        {can("admin:agents:stop") && agent.status === "active" ? (
          <Button variant="destructive" onClick={() => setConfirm(true)} data-testid="agent-stop">
            {t("Остановить")}
          </Button>
        ) : null}
        {can("admin:agents:stop") && agent.status === "stopped" ? (
          <Button variant="outline" onClick={() => void resume()} data-testid="agent-resume">
            {t("Включить")}
          </Button>
        ) : null}
        {!system && can("admin:agents:delete") ? (
          <Button variant="outline" onClick={() => setConfirmDelete(true)} data-testid="agent-card-delete">
            <Trash2 className="h-4 w-4" /> {t("Удалить")}
          </Button>
        ) : null}
      </div>
      {agent.description ? <p className="text-sm text-muted-foreground">{agent.description}</p> : null}
      {msg ? (
        <Notice tone={msg.tone} testId="agent-msg">
          {msg.text}
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-1.5" data-testid="agent-tabs">
        <button
          type="button"
          data-testid="agent-tab-versions"
          aria-pressed={tab === "versions"}
          onClick={() => onTab("versions")}
          className={cn(
            "rounded-full border px-3 py-1 text-xs transition-colors duration-500",
            tab === "versions" ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:border-white/60 hover:text-foreground",
          )}
        >
          {t("Версии")}
        </button>
        <button
          type="button"
          data-testid="agent-tab-telemetry"
          aria-pressed={tab === "telemetry"}
          onClick={() => onTab("telemetry")}
          className={cn(
            "rounded-full border px-3 py-1 text-xs transition-colors duration-500",
            tab === "telemetry" ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:border-white/60 hover:text-foreground",
          )}
        >
          {t("Сессии и телеметрия")}
        </button>
      </div>
      {tab === "telemetry" ? (
        <AgentTelemetryTab
          agentId={agent.id}
          versions={(versions.data ?? []).map((v) => v.version)}
          can={can}
          onSelectRun={(rid) => onSelectRun(rid)}
        />
      ) : (
        <List testId="versions" empty={t("Версий нет.")}>
          {(versions.data ?? []).map((v) => (
            <li key={v.version} className="border-b border-border px-5 py-3 last:border-b-0" data-testid="version-row">
              <div className="flex items-center gap-3">
                <p className="flex-1 text-sm">
                  <span className="font-medium">v{v.version}</span>{" "}
                  <span className="text-xs text-muted-foreground">
                    {fmt(v.createdAt)} · {v.uploadedBy}
                  </span>
                </p>
                <Badge tone="ok">{t("прошла проверку")}</Badge>
                {agent.currentVersion === v.version ? <Badge tone="ok">{t("текущая")}</Badge> : null}
                <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => setShown(shown === v.version ? null : v.version)} data-testid="version-show">
                  {shown === v.version ? t("Скрыть") : t("Спецификация")}
                </Button>
                {!system && can("admin:agents:publish") && agent.currentVersion !== v.version ? (
                  <Button variant="outline" className="px-3 py-1 text-xs" onClick={() => void publish(v.version)} data-testid="version-publish">
                    {t("Опубликовать")}
                  </Button>
                ) : null}
              </div>
              {shown === v.version ? (
                <pre className="anim-rise mt-3 max-h-96 overflow-auto rounded-xl bg-muted/60 p-4 font-mono text-xs" data-testid="version-spec">
                  {JSON.stringify(v.spec, null, 2)}
                </pre>
              ) : null}
            </li>
          ))}
        </List>
      )}
      {confirm ? (
        <Confirm
          title={t("Остановить агента?")}
          object={`${agent.title ?? agent.id} (${agent.id})`}
          consequences={t("Идущие запуски агента будут отменены, новые — запрещены. Версии и опубликованная версия не меняются; включить агента можно позже.")}
          action={t("Остановить")}
          onClose={() => setConfirm(false)}
          onConfirm={async (reason) => {
            const r = await api<{ status: string }>(`/agents/${id}/stop`, { method: "POST", body: { reason } });
            await onChanged();
            setMsg({ tone: "ok", text: r.status === "stopped" ? t("Агент остановлен.") : t("Состояние: {status}", { status: r.status }) });
          }}
        />
      ) : null}
      {confirmDelete ? (
        <DeleteAgentConfirm
          agent={agent}
          onClose={() => setConfirmDelete(false)}
          onDeleted={(revokedGrants) => onDeleted(agent.title ?? agent.id, revokedGrants)}
        />
      ) : null}
    </Page>
  );
}

/** Version upload: dry-run validation, field-level errors; upload is disabled when errors exist. */
function UploadView({ onBack, onOpen }: { onBack: () => void; onOpen: (id: string) => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<Violation[] | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const parse = (): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      setErrors([{ path: "", message: t("Это не JSON") }]);
      return undefined;
    }
  };
  const check = async () => {
    setMsg(null);
    const spec = parse();
    if (spec === undefined) return;
    try {
      const r = await api<{ valid: boolean; errors: Violation[] }>("/admin/agents/validate", { method: "POST", body: { spec } });
      setErrors(r.errors);
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Проверка не удалась") });
    }
  };
  const upload = async () => {
    const spec = parse();
    if (spec === undefined) return;
    try {
      const r = await api<{ agentId: string; version: number }>("/agents/versions", { method: "POST", body: { spec } });
      setMsg({ tone: "ok", text: t("Загружена версия {v} агента {id}.", { v: r.version, id: r.agentId }) });
      setTimeout(() => onOpen(r.agentId), 600);
    } catch (e) {
      if (e instanceof ApiError && e.errors.length) setErrors(e.errors);
      else setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не загружено") });
    }
  };
  return (
    <Page
      testId="agent-upload"
      title={t("Новая версия агента")}
      lead={t("Вставьте спецификацию (JSON). Номер версии cortex назначит сам.")}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К каталогу")}
        </Button>
      }
    >
      <Area value={text} onChange={(v) => (setText(v), setErrors(null))} testId="spec-input" rows={18} mono invalid={!!errors?.length} placeholder='{"id": "supplier-monitor", …}' />
      {errors && errors.length > 0 ? (
        <Card title={t("Спецификация не прошла проверку")} testId="spec-errors">
          <ul className="space-y-1 text-sm">
            {errors.map((e, i) => (
              <li key={i} data-testid="spec-error">
                <span className="font-mono text-xs text-destructive">{e.path || t("(весь документ)")}</span> — {e.message}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {errors && errors.length === 0 ? (
        <Notice tone="ok" testId="spec-valid">
          {t("Спецификация корректна.")}
        </Notice>
      ) : null}
      {msg ? (
        <Notice tone={msg.tone} testId="upload-msg">
          {msg.text}
        </Notice>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => void check()} disabled={!text.trim()} data-testid="spec-check">
          {t("Проверить")}
        </Button>
        <Button onClick={() => void upload()} disabled={!text.trim() || !!errors?.length} data-testid="spec-upload">
          {t("Загрузить")}
        </Button>
      </div>
    </Page>
  );
}

/** New agent: name and identifier (suggested from the name); proceeds to the builder screen. */
function CreateView({ onBack }: { onBack: () => void }) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [id, setId] = useState("");
  const [suggested, setSuggested] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggest = async (value: string) => {
    setTitle(value);
    if (!value.trim()) return setSuggested("");
    try {
      const r = await api<{ id: string }>(`/admin/agents/builder/suggest-id?title=${encodeURIComponent(value)}`);
      setSuggested(r.id);
    } catch {
      /* hint is optional */
    }
  };
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ agent: { id: string } }>("/admin/agents", { method: "POST", body: { title: title.trim(), id: (id || suggested).trim() || undefined } });
      navigate(`/agents/${encodeURIComponent(r.agent.id)}/edit`);
    } catch (e) {
      setError(e instanceof ApiError ? (e.code === "agent_exists" ? t("Агент с таким идентификатором уже есть") : e.message) : t("Не удалось создать агента"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page
      testId="agent-create"
      title={t("Новый агент")}
      lead={t("Название видят сотрудники. Идентификатор нужен агентам и журналам и после создания не меняется.")}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К списку")}
        </Button>
      }
    >
      <Card>
        <div className="grid gap-6 sm:grid-cols-2">
          <Field label={t("Название")} value={title} onChange={(v) => void suggest(v)} testId="create-title" autoFocus />
          <Field label={t("Идентификатор")} value={id} onChange={(v) => setId(v.toLowerCase())} testId="create-id" hint={suggested && !id ? t("Будет {id}", { id: suggested }) : t("Латиница, цифры, «-», «.», «_»")} />
        </div>
        {error ? (
          <div className="mt-4">
            <Notice tone="bad" testId="create-error">
              {error}
            </Notice>
          </div>
        ) : null}
        <div className="mt-6">
          <Button onClick={() => void create()} disabled={busy || !title.trim()} data-testid="create-submit">
            {t("Создать и открыть конструктор")}
          </Button>
        </div>
      </Card>
    </Page>
  );
}
