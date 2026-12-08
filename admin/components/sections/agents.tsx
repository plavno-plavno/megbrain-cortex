"use client";

import { useState } from "react";
import { ArrowLeft, Bot, ChevronRight, LayoutTemplate, PencilLine, Plus, Upload } from "lucide-react";
import { navigate } from "@/lib/nav";
import { api, ApiError, fmt, type Page as PageOf } from "@/lib/api";
import { useList, useOne } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Area, Badge, Card, Field, List, Notice, Pills, Row } from "@/components/ui/fields";
import type { Can } from "@/components/console";

interface AgentRow {
  id: string;
  title: string | null;
  description: string | null;
  owner: string;
  status: "active" | "stopped";
  currentVersion: number | null;
  versions: number;
}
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

export function AgentsSection({ can }: { can: Can }) {
  const [open, setOpen] = useState<string | null>(null);
  const [upload, setUpload] = useState(false);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "active" | "stopped">("");
  const [p, setP] = useState(1);
  const list = useList<AgentRow>("/admin/agents", { q, status, page: p, limit: 25 });
  if (creating) return <CreateView onBack={() => setCreating(false)} />;
  if (upload) return <UploadView onBack={() => (setUpload(false), void list.reload())} onOpen={(id) => (setUpload(false), setOpen(id), void list.reload())} />;
  const agent = list.page?.data.find((a) => a.id === open);
  if (agent) return <AgentCard agent={agent} can={can} onBack={() => setOpen(null)} onChanged={list.reload} />;
  return (
    <Page
      testId="agents"
      title="Агенты"
      lead="Каталог агентов клиента и их версии."
      actions={
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => navigate("/agents/_mock")} data-testid="builder-mock-open">
            <LayoutTemplate className="h-4 w-4" /> Макет конструктора
          </Button>
          {can("admin:agents:edit") ? (
            <Button onClick={() => setCreating(true)} data-testid="agent-create-open">
              <Plus className="h-4 w-4" /> Создать агента
            </Button>
          ) : null}
          {can("admin:agents:upload") ? (
            <Button variant="outline" onClick={() => setUpload(true)} data-testid="agent-upload-open">
              <Upload className="h-4 w-4" /> Загрузить версию
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Field label="Поиск по идентификатору или названию" value={q} onChange={(v) => (setQ(v), setP(1))} testId="agents-search" />
        <Pills
          value={status}
          onChange={(v) => (setStatus(v), setP(1))}
          testId="agents-status"
          options={[
            { value: "", label: "все" },
            { value: "active", label: "работают" },
            { value: "stopped", label: "остановлены" },
          ]}
        />
      </div>
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      <List testId="agents-list" empty="Агентов пока нет.">
        {(list.page?.data ?? []).map((a) => (
          <Row key={a.id} testId="agent-row" onClick={() => setOpen(a.id)}>
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
              <Bot className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{a.title ?? a.id}</p>
              <p className="truncate text-xs text-muted-foreground">
                <span className="font-mono">{a.id}</span> · {a.owner} · версий {a.versions}
                {a.currentVersion ? `, опубликована v${a.currentVersion}` : ", не опубликован"}
              </p>
            </div>
            <Badge tone={a.status === "active" ? "ok" : "bad"}>{a.status === "active" ? "работает" : "остановлен"}</Badge>
            <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" />
          </Row>
        ))}
      </List>
      <Pager page={list.page as PageOf<unknown> | null} onPage={setP} />
    </Page>
  );
}

function AgentCard({ agent, can, onBack, onChanged }: { agent: AgentRow; can: Can; onBack: () => void; onChanged: () => Promise<void> }) {
  const versions = useOne<Version[]>(`/admin/agents/${encodeURIComponent(agent.id)}/versions`);
  const [shown, setShown] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const id = encodeURIComponent(agent.id);
  const publish = async (v: number) => {
    setMsg(null);
    try {
      const r = await api<{ currentVersion: number }>(`/agents/${id}/versions/${v}/publish`, { method: "POST", body: {} });
      await onChanged();
      setMsg({ tone: "ok", text: `Опубликована версия ${r.currentVersion ?? v}.` });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Не опубликовано" });
    }
  };
  const resume = async () => {
    setMsg(null);
    try {
      const r = await api<{ status: string }>(`/agents/${id}/resume`, { method: "POST", body: {} });
      await onChanged();
      setMsg({ tone: "ok", text: r.status === "active" ? "Агент снова работает." : `Состояние: ${r.status}` });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Не удалось включить" });
    }
  };
  return (
    <Page
      testId="agent-card"
      title={agent.title ?? agent.id}
      lead={`${agent.id} · владелец ${agent.owner}`}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> К списку
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={agent.status === "active" ? "ok" : "bad"} testId="agent-status">
          {agent.status === "active" ? "работает" : "остановлен"}
        </Badge>
        <span className="text-xs text-muted-foreground" data-testid="agent-current">
          {agent.currentVersion ? `опубликована v${agent.currentVersion}` : "не опубликован"}
        </span>
        <div className="flex-1" />
        <Button variant="outline" onClick={() => navigate(`/agents/${encodeURIComponent(agent.id)}/edit`)} data-testid="agent-edit">
          <PencilLine className="h-4 w-4" /> {can("admin:agents:edit") ? "Редактировать" : "Открыть в конструкторе"}
        </Button>
        {can("admin:agents:stop") && agent.status === "active" ? (
          <Button variant="destructive" onClick={() => setConfirm(true)} data-testid="agent-stop">
            Остановить
          </Button>
        ) : null}
        {can("admin:agents:stop") && agent.status === "stopped" ? (
          <Button variant="outline" onClick={() => void resume()} data-testid="agent-resume">
            Включить
          </Button>
        ) : null}
      </div>
      {agent.description ? <p className="text-sm text-muted-foreground">{agent.description}</p> : null}
      {msg ? (
        <Notice tone={msg.tone} testId="agent-msg">
          {msg.text}
        </Notice>
      ) : null}
      <List testId="versions" empty="Версий нет.">
        {(versions.data ?? []).map((v) => (
          <li key={v.version} className="border-b border-border px-5 py-3 last:border-b-0" data-testid="version-row">
            <div className="flex items-center gap-3">
              <p className="flex-1 text-sm">
                <span className="font-medium">v{v.version}</span>{" "}
                <span className="text-xs text-muted-foreground">
                  {fmt(v.createdAt)} · {v.uploadedBy}
                </span>
              </p>
              <Badge tone="ok">прошла проверку</Badge>
              {agent.currentVersion === v.version ? <Badge tone="ok">текущая</Badge> : null}
              <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => setShown(shown === v.version ? null : v.version)} data-testid="version-show">
                {shown === v.version ? "Скрыть" : "Спецификация"}
              </Button>
              {can("admin:agents:publish") && agent.currentVersion !== v.version ? (
                <Button variant="outline" className="px-3 py-1 text-xs" onClick={() => void publish(v.version)} data-testid="version-publish">
                  Опубликовать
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
      {confirm ? (
        <Confirm
          title="Остановить агента?"
          object={`${agent.title ?? agent.id} (${agent.id})`}
          consequences="Идущие запуски агента будут отменены, новые — запрещены. Версии и опубликованная версия не меняются; включить агента можно позже."
          action="Остановить"
          onClose={() => setConfirm(false)}
          onConfirm={async (reason) => {
            const r = await api<{ status: string }>(`/agents/${id}/stop`, { method: "POST", body: { reason } });
            await onChanged();
            setMsg({ tone: "ok", text: r.status === "stopped" ? "Агент остановлен." : `Состояние: ${r.status}` });
          }}
        />
      ) : null}
    </Page>
  );
}

/** Загрузка версии: проверка без сохранения, ошибки с полями; при ошибках загрузка недоступна. */
function UploadView({ onBack, onOpen }: { onBack: () => void; onOpen: (id: string) => void }) {
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<Violation[] | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const parse = (): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      setErrors([{ path: "", message: "Это не JSON" }]);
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
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Проверка не удалась" });
    }
  };
  const upload = async () => {
    const spec = parse();
    if (spec === undefined) return;
    try {
      const r = await api<{ agentId: string; version: number }>("/agents/versions", { method: "POST", body: { spec } });
      setMsg({ tone: "ok", text: `Загружена версия ${r.version} агента ${r.agentId}.` });
      setTimeout(() => onOpen(r.agentId), 600);
    } catch (e) {
      if (e instanceof ApiError && e.errors.length) setErrors(e.errors);
      else setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Не загружено" });
    }
  };
  return (
    <Page
      testId="agent-upload"
      title="Новая версия агента"
      lead="Вставьте спецификацию (JSON). Номер версии cortex назначит сам."
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> К каталогу
        </Button>
      }
    >
      <Area value={text} onChange={(v) => (setText(v), setErrors(null))} testId="spec-input" rows={18} mono invalid={!!errors?.length} placeholder='{"id": "supplier-monitor", …}' />
      {errors && errors.length > 0 ? (
        <Card title="Спецификация не прошла проверку" testId="spec-errors">
          <ul className="space-y-1 text-sm">
            {errors.map((e, i) => (
              <li key={i} data-testid="spec-error">
                <span className="font-mono text-xs text-destructive">{e.path || "(весь документ)"}</span> — {e.message}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {errors && errors.length === 0 ? (
        <Notice tone="ok" testId="spec-valid">
          Спецификация корректна.
        </Notice>
      ) : null}
      {msg ? (
        <Notice tone={msg.tone} testId="upload-msg">
          {msg.text}
        </Notice>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => void check()} disabled={!text.trim()} data-testid="spec-check">
          Проверить
        </Button>
        <Button onClick={() => void upload()} disabled={!text.trim() || !!errors?.length} data-testid="spec-upload">
          Загрузить
        </Button>
      </div>
    </Page>
  );
}

/** Новый агент: название и идентификатор (предложен из названия); дальше — экран конструктора. */
function CreateView({ onBack }: { onBack: () => void }) {
  const [title, setTitle] = useState("");
  const [id, setId] = useState("");
  const [suggested, setSuggested] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggest = async (t: string) => {
    setTitle(t);
    if (!t.trim()) return setSuggested("");
    try {
      const r = await api<{ id: string }>(`/admin/agents/builder/suggest-id?title=${encodeURIComponent(t)}`);
      setSuggested(r.id);
    } catch {
      /* подсказка не обязательна */
    }
  };
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ agent: { id: string } }>("/admin/agents", { method: "POST", body: { title: title.trim(), id: (id || suggested).trim() || undefined } });
      navigate(`/agents/${encodeURIComponent(r.agent.id)}/edit`);
    } catch (e) {
      setError(e instanceof ApiError ? (e.code === "agent_exists" ? "Агент с таким идентификатором уже есть" : e.message) : "Не удалось создать агента");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page
      testId="agent-create"
      title="Новый агент"
      lead="Название видят сотрудники. Идентификатор нужен агентам и журналам и после создания не меняется."
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> К списку
        </Button>
      }
    >
      <Card>
        <div className="grid gap-6 sm:grid-cols-2">
          <Field label="Название" value={title} onChange={(v) => void suggest(v)} testId="create-title" autoFocus />
          <Field label="Идентификатор" value={id} onChange={(v) => setId(v.toLowerCase())} testId="create-id" hint={suggested && !id ? `Будет ${suggested}` : "Латиница, цифры, «-», «.», «_»"} />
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
            Создать и открыть конструктор
          </Button>
        </div>
      </Card>
    </Page>
  );
}
