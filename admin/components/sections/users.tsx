"use client";

import { useState } from "react";
import { ArrowLeft, ChevronRight, RotateCcw, UserRound } from "lucide-react";
import { api, ApiError, fmt, type Page as PageOf } from "@/lib/api";
import { useList, useOne } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Pills, Row, Toggle } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { DeviceRows, type DeviceView } from "./devices";

interface RoleRef {
  id: number;
  name: string;
  description: string | null;
}
interface UserRow {
  id: number;
  ref: string;
  email: string;
  name: string | null;
  status: "active" | "disabled";
  roles: RoleRef[];
}
type Provisioning =
  | { state: "not_started" | "in_progress" | "done" | "unavailable"; workflowId: string }
  | { state: "error"; step: string; message: string; workflowId: string };
interface UserCard extends UserRow {
  devices: DeviceView[];
  provisioning: Provisioning;
}

export const STATUS = { active: "активен", disabled: "отключён" } as const;
const PROV: Record<Provisioning["state"], string> = {
  not_started: "не начата",
  in_progress: "идёт",
  done: "готово",
  error: "ошибка",
  unavailable: "нет связи с runtime",
};

export function UsersSection({ can }: { can: Can }) {
  const [open, setOpen] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "active" | "disabled">("");
  const [role, setRole] = useState("");
  const [p, setP] = useState(1);
  const roles = useList<RoleRef>("/admin/roles", { limit: 200 });
  const list = useList<UserRow>("/admin/users", { q, status, role, page: p, limit: 25 });
  if (open !== null) return <UserCardView id={open} can={can} roles={roles.page?.data ?? []} onBack={() => (setOpen(null), void list.reload())} />;
  return (
    <Page testId="users" title="Пользователи" lead="Сотрудники клиента, их роли и состояние.">
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Field label="Поиск по имени или почте" value={q} onChange={(v) => (setQ(v), setP(1))} testId="users-search" />
        <Pills
          value={status}
          onChange={(v) => (setStatus(v), setP(1))}
          testId="users-status"
          options={[
            { value: "", label: "все" },
            { value: "active", label: "активные" },
            { value: "disabled", label: "отключённые" },
          ]}
        />
      </div>
      <Pills value={role} onChange={(v) => (setRole(v), setP(1))} testId="users-role" options={[{ value: "", label: "любая роль" }, ...(roles.page?.data ?? []).map((r) => ({ value: r.name, label: r.description ?? r.name }))]} />
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      <List testId="users-list" empty="Никого не нашлось.">
        {(list.page?.data ?? []).map((u) => (
          <Row key={u.id} testId="user-row" onClick={can("admin:users:read-one") ? () => setOpen(u.id) : undefined}>
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
              <UserRound className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{u.name ?? u.email}</p>
              <p className="truncate text-xs text-muted-foreground">
                {u.email} · {u.roles.map((r) => r.name).join(", ") || "без ролей"}
              </p>
            </div>
            <Badge tone={u.status === "active" ? "ok" : "bad"}>{STATUS[u.status]}</Badge>
            {can("admin:users:read-one") ? <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" /> : null}
          </Row>
        ))}
      </List>
      <Pager page={list.page as PageOf<unknown> | null} onPage={setP} />
    </Page>
  );
}

function UserCardView({ id, can, roles, onBack }: { id: number; can: Can; roles: RoleRef[]; onBack: () => void }) {
  const { data: u, error, reload, setData } = useOne<UserCard>(`/admin/users/${id}`);
  const [confirm, setConfirm] = useState<"disable" | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: (r: never) => string) => {
    setMsg(null);
    try {
      const r = await fn();
      await reload();
      setMsg({ tone: "ok", text: ok(r as never) });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Не удалось выполнить действие" });
    }
  };
  if (!u) return <Page testId="user-card" title="Пользователь" lead={error ?? "Загрузка…"}>{null}</Page>;
  const setRoles = async (roleId: number, on: boolean) => {
    const ids = on ? [...u.roles.map((r) => r.id), roleId] : u.roles.map((r) => r.id).filter((x) => x !== roleId);
    setMsg(null);
    try {
      // Карточка показывает набор ролей из ответа сервера, а не ожидаемый.
      setData(await api<UserCard>(`/admin/users/${id}/roles`, { method: "PUT", body: { roleIds: ids } }));
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Роли не изменены" });
    }
  };
  const p = u.provisioning;
  return (
    <Page
      testId="user-card"
      title={u.name ?? u.email}
      lead={`${u.email} · ${u.ref}`}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> К списку
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={u.status === "active" ? "ok" : "bad"} testId="user-status">
          {STATUS[u.status]}
        </Badge>
        <div className="flex-1" />
        {can("admin:users:disable") && u.status === "active" ? (
          <Button variant="destructive" onClick={() => setConfirm("disable")} data-testid="user-disable">
            Отключить
          </Button>
        ) : null}
        {can("admin:users:disable") && u.status === "disabled" ? (
          <Button variant="outline" data-testid="user-enable" onClick={() => void run(() => api(`/users/${id}/enable`, { method: "POST", body: {} }), (r: { status: string }) => `Пользователь ${r.status === "active" ? "включён" : r.status}.`)}>
            Включить
          </Button>
        ) : null}
      </div>
      {msg ? (
        <Notice tone={msg.tone} testId="user-msg">
          {msg.text}
        </Notice>
      ) : null}

      <Card title="Роли" testId="user-roles">
        <ul className="space-y-1">
          {roles.map((r) => {
            const has = u.roles.some((x) => x.id === r.id);
            return (
              <li key={r.id} className="flex items-center gap-3 py-1 text-sm" data-testid="user-role" data-role={r.name} data-on={String(has)}>
                <span className="flex-1">
                  {r.description ?? r.name} <span className="font-mono text-xs text-muted-foreground">{r.name}</span>
                </span>
                <Toggle checked={has} disabled={!can("admin:users:update")} onChange={(v) => void setRoles(r.id, v)} testId={`role-${r.name}`} />
              </li>
            );
          })}
        </ul>
      </Card>

      <Card
        title="Подготовка рабочего места"
        testId="user-provisioning"
        actions={
          p.state === "error" && can("admin:users:provisioning") ? (
            <Button variant="outline" data-testid="provisioning-retry" onClick={() => void run(() => api(`/users/${id}/provisioning`, { method: "POST", body: {} }), () => "Подготовка запущена заново.")}>
              <RotateCcw className="h-4 w-4" /> Повторить
            </Button>
          ) : null
        }
      >
        <p className="text-sm">
          <Badge tone={p.state === "done" ? "ok" : p.state === "error" ? "bad" : "muted"} testId="provisioning-state">
            {PROV[p.state]}
          </Badge>
        </p>
        {p.state === "error" ? (
          <p className="mt-2 text-sm text-destructive" data-testid="provisioning-reason">
            Шаг «{p.step}»: {p.message}
          </p>
        ) : null}
      </Card>

      <Card title="Устройства" testId="user-devices">
        <DeviceRows devices={u.devices} can={can} onChanged={reload} compact />
      </Card>

      {confirm === "disable" ? (
        <Confirm
          title="Отключить пользователя?"
          object={`${u.name ?? u.email} (${u.email})`}
          consequences="Вход станет невозможен: его сессии и все устройства будут отозваны, идущие запуски агентов остановлены. Включить можно позже, устройства придётся восстановить отдельно."
          action="Отключить"
          onClose={() => setConfirm(null)}
          onConfirm={async (reason) => {
            const r = await api<{ status: string; devicesRevoked: number }>(`/users/${id}/disable`, { method: "POST", body: { reason } });
            await reload();
            setMsg({ tone: "ok", text: `Пользователь отключён, отозвано устройств: ${r.devicesRevoked}.` });
          }}
        />
      ) : null}
    </Page>
  );
}

export { fmt };
