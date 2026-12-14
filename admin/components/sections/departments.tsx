"use client";

import { useState } from "react";
import { ArrowLeft, ChevronRight, FolderTree, Plus, UserRound } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useList, useOne } from "@/lib/use-list";
import { useDepartments, type DepartmentLine, type DepartmentNode } from "@/lib/departments";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Confirm } from "@/components/confirm";
import { BonusDialog, parseOptionalUnits, QuotaProgressRow, type DepartmentQuotaSummaryView, type QuotaWindowStateView } from "@/components/quota-bar";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Row, Toggle } from "@/components/ui/fields";
import { Choice } from "@/components/builder/controls";
import type { Can } from "@/components/console";
import { useT, type T } from "@/lib/i18n";

interface RoleRef {
  id: number;
  name: string;
  description: string | null;
}
interface DepartmentCard extends Omit<DepartmentNode, "users"> {
  externalId: string | null;
  path: { id: number; name: string }[];
  users: { id: number; ref: string; email: string; name: string | null; departmentId: number; direct: boolean }[];
  usersDirect: number;
}
interface AdminDepartmentQuotasView {
  departmentId: number;
  departmentName: string;
  sessionQuotaUnits: number | null;
  weeklyQuotaUnits: number | null;
  session: QuotaWindowStateView;
  weekly: QuotaWindowStateView;
  ancestors: DepartmentQuotaSummaryView[];
}

const ROOT = "root";

/** Parent selection: "top level" and all departments except itself and its subtree. */
function parentOptions(t: T, lines: DepartmentLine[], self?: number) {
  const hidden = new Set<number>();
  if (self !== undefined) for (const l of lines) if (l.id === self || (l.parentId !== null && hidden.has(l.parentId))) hidden.add(l.id);
  return [{ value: ROOT, label: t("Верхний уровень") }, ...lines.filter((l) => !hidden.has(l.id)).map((l) => ({ value: String(l.id), label: l.path }))];
}

const sourceLabel = (t: T, s: DepartmentNode["source"]) => (s === "directory" ? t("из Active Directory") : t("создан вручную"));

/** "Departments" section (org-structure): tree with employee counts, detail card with roles and employees. */
export function DepartmentsSection({ can }: { can: Can }) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const tree = useDepartments();
  const roles = useList<RoleRef>("/admin/roles", { limit: 200 });
  const back = () => (setOpen(null), void tree.reload());
  if (open !== null) return <DepartmentCardView id={open} can={can} lines={tree.lines ?? []} roles={roles.page?.data ?? []} onBack={back} onOpen={setOpen} />;
  const lines = tree.lines ?? [];
  return (
    <Page
      testId="departments"
      title={t("Департаменты")}
      lead={t("Сотрудники разложены по департаментам. Роли департамента действуют для всех его сотрудников и вложенных департаментов.")}
      actions={
        can("admin:departments:create") && !creating ? (
          <Button onClick={() => setCreating(true)} data-testid="department-new">
            <Plus className="h-4 w-4" /> {t("Новый департамент")}
          </Button>
        ) : null
      }
    >
      {creating ? <CreateForm lines={lines} onDone={(id) => (setCreating(false), id ? setOpen(id) : void tree.reload())} /> : null}
      {tree.error ? <Notice tone="bad">{tree.error}</Notice> : null}
      <List testId="departments-tree" empty={t("Департаментов пока нет. Создайте вручную или подключите Active Directory.")}>
        {lines.map((d) => (
          <Row key={d.id} testId="department-row" onClick={() => setOpen(d.id)}>
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent" style={{ marginInlineStart: `${d.depth * 1.5}rem` }}>
              <FolderTree className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1" data-name={d.name}>
              <p className="truncate text-sm font-medium">{d.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {t("сотрудников: {n}", { n: d.usersTotal })}
                {d.usersTotal !== d.users ? ` · ${t("напрямую: {n}", { n: d.users })}` : ""}
                {d.roles.length ? ` · ${d.roles.map((r) => r.name).join(", ")}` : ""}
              </p>
            </div>
            {d.source === "directory" ? <Badge>AD</Badge> : null}
            <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" />
          </Row>
        ))}
      </List>
    </Page>
  );
}

function CreateForm({ lines, onDone }: { lines: DepartmentLine[]; onDone: (id?: number) => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [parent, setParent] = useState(ROOT);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    try {
      const d = await api<{ id: number }>("/admin/departments", { method: "POST", body: { name: name.trim(), parentId: parent === ROOT ? null : Number(parent) } });
      onDone(d.id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    }
  };
  return (
    <Card title={t("Новый департамент")} testId="department-create">
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Field label={t("Название")} value={name} onChange={setName} testId="department-name" autoFocus />
        <div>
          <p className="mb-1.5 text-xs text-muted-foreground">{t("Внутри")}</p>
          <Choice value={parent} onChange={setParent} options={parentOptions(t, lines)} testId="department-parent" className="h-9 min-w-56 text-sm" />
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive" data-testid="department-error">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onDone()}>
          {t("Отмена")}
        </Button>
        <Button onClick={() => void save()} disabled={!name.trim()} data-testid="department-save">
          {t("Создать")}
        </Button>
      </div>
    </Card>
  );
}

function DepartmentCardView({ id, can, lines, roles, onBack, onOpen }: { id: number; can: Can; lines: DepartmentLine[]; roles: RoleRef[]; onBack: () => void; onOpen: (id: number) => void }) {
  const t = useT();
  const { data: d, error, setData } = useOne<DepartmentCard>(`/admin/departments/${id}`);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [p, setP] = useState(1);
  if (!d)
    return (
      <Page testId="department-card" title={t("Департамент")} lead={error ?? t("Загрузка…")}>
        {null}
      </Page>
    );
  const manual = d.source === "manual";
  const call = async (fn: () => Promise<DepartmentCard | void>, ok?: string) => {
    setMsg(null);
    try {
      const r = await fn();
      if (r) setData(r);
      if (ok) setMsg({ tone: "ok", text: ok });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось выполнить действие") });
    }
  };
  const setRole = (roleId: number, on: boolean) =>
    call(() => {
      const ids = on ? [...d.roles.map((r) => r.id), roleId] : d.roles.map((r) => r.id).filter((x) => x !== roleId);
      return api<DepartmentCard>(`/admin/departments/${id}/roles`, { method: "PUT", body: { roleIds: ids } });
    });
  const rename = () => call(() => api<DepartmentCard>(`/admin/departments/${id}`, { method: "PATCH", body: { name: (name ?? d.name).trim() } }).then((r) => (setName(null), r)), t("Сохранено."));
  const move = (v: string) => call(() => api<DepartmentCard>(`/admin/departments/${id}`, { method: "PATCH", body: { parentId: v === ROOT ? null : Number(v) } }), t("Департамент перенесён."));
  const remove = () =>
    call(async () => {
      await api(`/admin/departments/${id}`, { method: "DELETE" });
      onBack();
    });
  const pageSize = 25;
  const shown = d.users.slice((p - 1) * pageSize, p * pageSize);
  const parentId = d.path.length > 1 ? d.path[d.path.length - 2].id : null;
  return (
    <Page
      testId="department-card"
      title={d.name}
      lead={`${d.path.map((x) => x.name).join(" / ")} · ${sourceLabel(t, d.source)}`}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К списку")}
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2" data-testid="department-path">
        {d.path.map((x, i) => (
          <span key={x.id} className="flex items-center gap-2 text-sm">
            {i ? <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" /> : null}
            {x.id === d.id ? (
              <span>{x.name}</span>
            ) : (
              <button type="button" className="text-muted-foreground transition-colors duration-500 hover:text-foreground" onClick={() => onOpen(x.id)}>
                {x.name}
              </button>
            )}
          </span>
        ))}
        <span className="flex-1" />
        <Badge testId="department-source">{sourceLabel(t, d.source)}</Badge>
        {d.archived ? <Badge tone="warn">{t("в архиве")}</Badge> : null}
      </div>
      {msg ? (
        <Notice tone={msg.tone} testId="department-msg">
          {msg.text}
        </Notice>
      ) : null}
      {!manual ? <Notice testId="department-managed">{t("Название и место в дереве задаёт Active Directory — они меняются при синхронизации. Роли департамента назначаются здесь.")}</Notice> : null}

      {manual && can("admin:departments:update") ? (
        <Card title={t("Департамент")} testId="department-edit">
          <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto_auto]">
            <Field label={t("Название")} value={name ?? d.name} onChange={setName} testId="department-rename" />
            <Button variant="outline" disabled={name === null || !name.trim() || name.trim() === d.name} onClick={() => void rename()} data-testid="department-rename-save">
              {t("Сохранить")}
            </Button>
            <div>
              <p className="mb-1.5 text-xs text-muted-foreground">{t("Внутри")}</p>
              <Choice value={parentId === null ? ROOT : String(parentId)} onChange={(v) => void move(v)} options={parentOptions(t, lines, d.id)} testId="department-move" className="h-9 min-w-56 text-sm" />
            </div>
          </div>
        </Card>
      ) : null}

      <Card title={t("Роли департамента")} testId="department-roles">
        <p className="mb-3 text-xs text-muted-foreground">{t("Действуют для всех сотрудников департамента и вложенных департаментов, вместе с их собственными ролями.")}</p>
        <ul className="space-y-1">
          {roles.map((r) => {
            const has = d.roles.some((x) => x.id === r.id);
            return (
              <li key={r.id} className="flex items-center gap-3 py-1 text-sm" data-testid="department-role" data-role={r.name} data-on={String(has)}>
                <span className="flex-1">
                  {r.description ?? r.name} <span className="font-mono text-xs text-muted-foreground">{r.name}</span>
                </span>
                <Toggle checked={has} disabled={!can("admin:roles:write")} onChange={(v) => void setRole(r.id, v)} testId={`department-role-${r.name}`} />
              </li>
            );
          })}
        </ul>
      </Card>

      <DepartmentQuotasCard key={d.id} id={d.id} name={d.name} can={can} />

      <section className="flex flex-col gap-3">
        <p className="text-sm font-medium">{t("Сотрудники: {n}, напрямую: {direct}", { n: d.usersTotal, direct: d.usersDirect })}</p>
        <List testId="department-users" empty={t("В департаменте пока никого нет.")}>
          {shown.map((u) => {
            const sub = u.direct ? null : lines.find((l) => l.id === u.departmentId);
            return (
              <Row key={u.id} testId="department-user">
                <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                  <UserRound className="h-4 w-4 text-muted-foreground" />
                </span>
                <div className="row-title min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{u.name ?? u.email}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {u.email}
                    {sub ? ` · ${sub.name}` : ""}
                  </p>
                </div>
              </Row>
            );
          })}
        </List>
        <Pager page={{ data: [], total: d.users.length, page: p, limit: pageSize }} onPage={setP} />
      </section>

      {manual && can("admin:departments:delete") ? (
        <div className="flex items-center gap-3">
          <p className="flex-1 text-xs text-muted-foreground">{t("Удалить можно только пустой департамент: без сотрудников и вложенных департаментов.")}</p>
          <Button variant="destructive" onClick={() => void remove()} data-testid="department-delete">
            {t("Удалить")}
          </Button>
        </div>
      ) : null}
    </Page>
  );
}

function DepartmentQuotasCard({ id, name, can }: { id: number; name: string; can: Can }) {
  const t = useT();
  const q = useOne<AdminDepartmentQuotasView>(`/admin/departments/${id}/quotas`);
  const [sessionDraft, setSessionDraft] = useState<string | null>(null);
  const [weeklyDraft, setWeeklyDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [resetWin, setResetWin] = useState<"session" | "weekly" | null>(null);
  const [bonusOpen, setBonusOpen] = useState(false);
  const canEdit = can("admin:policy:write");

  const data = q.data;
  const sessionStr = sessionDraft ?? (data?.sessionQuotaUnits != null ? String(data.sessionQuotaUnits) : "");
  const weeklyStr = weeklyDraft ?? (data?.weeklyQuotaUnits != null ? String(data.weeklyQuotaUnits) : "");
  const parsedSession = parseOptionalUnits(sessionStr);
  const parsedWeekly = parseOptionalUnits(weeklyStr);
  const sessionErr = Number.isNaN(parsedSession) ? t("Введите неотрицательное целое число или оставьте пустым") : null;
  const weeklyErr = Number.isNaN(parsedWeekly) ? t("Введите неотрицательное целое число или оставьте пустым") : null;
  const invalid = Boolean(sessionErr || weeklyErr);

  const save = async () => {
    if (invalid) return;
    setBusy(true);
    setMsg(null);
    try {
      const updated = await api<AdminDepartmentQuotasView>(`/admin/departments/${id}/quotas`, {
        method: "PUT",
        body: {
          sessionQuotaUnits: parsedSession,
          weeklyQuotaUnits: parsedWeekly,
        },
      });
      q.setData(updated);
      setSessionDraft(null);
      setWeeklyDraft(null);
      setMsg({ tone: "ok", text: t("Бюджет подразделения сохранён.") });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось сохранить") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t("Бюджет подразделения")} testId="department-quotas">
      <p className="mb-3 text-xs text-muted-foreground">
        {t("Общий бюджет департамента и всех вложенных подразделений во взвешенных единицах. При исчерпании работа сотрудников подразделения приостанавливается до сброса окна.")}
      </p>
      {q.error ? <Notice tone="bad">{q.error}</Notice> : null}
      {msg ? (
        <div className="mb-3">
          <Notice tone={msg.tone} testId="dept-quotas-msg">
            {msg.text}
          </Notice>
        </div>
      ) : null}
      {!data ? (
        <p className="text-sm text-muted-foreground">{t("Загрузка…")}</p>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <QuotaProgressRow label={t("Сессионный бюджет")} state={data.session} testId="dept-quota-session-bar" />
            <QuotaProgressRow label={t("Недельный бюджет")} state={data.weekly} testId="dept-quota-weekly-bar" />
          </div>

          {data.ancestors.length > 0 ? (
            <div className="space-y-2 border-t border-border pt-3" data-testid="dept-quota-ancestors">
              <p className="text-xs font-medium text-muted-foreground">{t("Бюджеты вышестоящих департаментов")}</p>
              {data.ancestors.map((a) => (
                <div key={a.departmentId} className="space-y-2 rounded-xl border border-border/60 p-3">
                  <p className="text-xs font-medium">{a.departmentName}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <QuotaProgressRow label={t("Сессионный бюджет")} state={a.session} />
                    <QuotaProgressRow label={t("Недельный бюджет")} state={a.weekly} />
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {canEdit ? (
            <div className="space-y-4 border-t border-border pt-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t("Сессионный бюджет (ед.)")}
                  value={sessionStr}
                  onChange={setSessionDraft}
                  testId="dept-session-quota"
                  invalid={sessionErr}
                  hint={t("Пусто — без лимита")}
                />
                <Field
                  label={t("Недельный бюджет (ед.)")}
                  value={weeklyStr}
                  onChange={setWeeklyDraft}
                  testId="dept-weekly-quota"
                  invalid={weeklyErr}
                  hint={t("Пусто — без лимита")}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button disabled={busy || invalid} onClick={() => void save()} data-testid="dept-quotas-save">
                  {t("Сохранить")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setResetWin("session")} data-testid="dept-quota-reset">
                  {t("Сбросить сессионное окно")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setResetWin("weekly")} data-testid="dept-quota-reset-weekly">
                  {t("Сбросить недельное окно")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setBonusOpen(true)} data-testid="dept-quota-bonus">
                  {t("Выдать бонус")}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {resetWin ? (
        <Confirm
          title={resetWin === "session" ? t("Сбросить сессионное окно департамента?") : t("Сбросить недельное окно департамента?")}
          object={name}
          consequences={t("Текущий счётчик расхода и временный бонус этого окна будут обнулены. Действие запишется в журнал аудита.")}
          action={t("Сбросить")}
          onClose={() => setResetWin(null)}
          onConfirm={async (reason) => {
            const updated = await api<AdminDepartmentQuotasView>(`/admin/departments/${id}/quotas/reset`, {
              method: "POST",
              body: { window: resetWin, reason },
            });
            q.setData(updated);
            setMsg({ tone: "ok", text: t("Окно квоты сброшено.") });
          }}
        />
      ) : null}

      {bonusOpen ? (
        <BonusDialog
          title={t("Выдать бонус подразделению")}
          object={name}
          onClose={() => setBonusOpen(false)}
          onConfirm={async (window, units, reason) => {
            const updated = await api<AdminDepartmentQuotasView>(`/admin/departments/${id}/quotas/bonus`, {
              method: "POST",
              body: { window, units, reason },
            });
            q.setData(updated);
            setMsg({ tone: "ok", text: t("Бонус выдан.") });
          }}
        />
      ) : null}
    </Card>
  );
}
