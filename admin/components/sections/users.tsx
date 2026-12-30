"use client";

import { GoogleRequests } from "./google-requests";
import { useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, RotateCcw, UserRound } from "lucide-react";
import { api, ApiError, fmt, type Page as PageOf } from "@/lib/api";
import { useList, useOne } from "@/lib/use-list";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import {
  formatBytes,
  formatDuration,
  formatTokens,
  runStatusMeta,
  type AgentRunView,
  type AgentWatchView,
  type SpaceSummaryView,
  type UserUsageResponse,
} from "@/lib/observability";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Confirm } from "@/components/confirm";
import { BonusDialog, formatResetTime, parseOptionalUnits, QuotaProgressRow, type DepartmentQuotaSummaryView, type UserQuotaSnapshotView } from "@/components/quota-bar";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Pills, Row, Toggle } from "@/components/ui/fields";
import { Choice } from "@/components/builder/controls";
import { useDepartments, type DepartmentLine } from "@/lib/departments";
import type { Can } from "@/components/console";
import { useI18n, useT } from "@/lib/i18n";
import { DeviceRows, type DeviceView } from "./devices";
import { RunTraceView } from "./run-trace";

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
  department: { id: number; name: string } | null;
  directorySource: string | null;
}
interface EffectiveRole extends RoleRef {
  sources: { source: "direct" | "department"; departmentId: number | null; department: string | null }[];
}
type Provisioning = { state: "not_started" | "in_progress" | "done" | "unavailable"; workflowId: string } | { state: "error"; step: string; message: string; workflowId: string };
interface UserCard extends UserRow {
  departmentPath: { id: number; name: string }[];
  effectiveRoles: EffectiveRole[];
  disabledByDirectory: boolean;
  devices: DeviceView[];
  provisioning: Provisioning;
}
interface AdminUserQuotasView {
  userId: number;
  snapshot: UserQuotaSnapshotView;
  effective: {
    user: {
      sessionLimit: number | null;
      weeklyLimit: number | null;
      roleMaxSession: number | null;
      roleMaxWeekly: number | null;
      override: {
        sessionQuotaUnits: number | null;
        weeklyQuotaUnits: number | null;
        expiresAt: string | null;
        note: string | null;
        active: boolean;
      } | null;
    };
  };
  departments: DepartmentQuotaSummaryView[];
}

function isoToLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "active" | "disabled">("");
  const [role, setRole] = useState("");
  const [dept, setDept] = useState(ANY);
  const [nested, setNested] = useState(true);
  const [p, setP] = useState(1);
  const debouncedQ = useDebouncedValue(q, 250);
  const roles = useList<RoleRef>("/admin/roles", { limit: 200 });
  const depts = useDepartments(can("admin:departments:read"));
  const list = useList<UserRow>("/admin/users", { q: debouncedQ, status, role, department: dept === ANY ? undefined : dept, nested: dept !== ANY && dept !== NONE && !nested ? "false" : undefined, page: p, limit: 25 });
  if (open !== null) return <UserCardView id={open} can={can} roles={roles.page?.data ?? []} lines={depts.lines} onBack={() => (setOpen(null), void list.reload())} />;
  return (
    <Page testId="users" title={t("Пользователи")} lead={t("Сотрудники клиента, их роли и состояние.")}>
      {can("admin:users:update") && <GoogleRequests />}
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Field label={t("Поиск по имени или почте")} value={q} onChange={(v) => (setQ(v), setP(1))} testId="users-search" />
        <Pills
          value={status}
          onChange={(v) => (setStatus(v), setP(1))}
          testId="users-status"
          options={[
            { value: "", label: t("все") },
            { value: "active", label: t("активные") },
            { value: "disabled", label: t("отключённые") },
          ]}
        />
      </div>
      <Pills value={role} onChange={(v) => (setRole(v), setP(1))} testId="users-role" options={[{ value: "", label: t("любая роль") }, ...(roles.page?.data ?? []).map((r) => ({ value: r.name, label: r.description ?? r.name }))]} />
      {depts.lines?.length ? (
        <div className="flex flex-wrap items-center gap-4">
          <Choice
            value={dept}
            onChange={(v) => (setDept(v), setP(1))}
            testId="users-department"
            className="h-9 min-w-56 text-sm"
            options={[{ value: ANY, label: t("любой департамент") }, { value: NONE, label: t("без департамента") }, ...depts.lines.map((l) => ({ value: String(l.id), label: l.path }))]}
          />
          {dept !== ANY && dept !== NONE ? (
            <div className="flex items-center gap-3 text-sm">
              <Toggle checked={nested} onChange={(v) => (setNested(v), setP(1))} testId="users-nested" />
              {t("с вложенными департаментами")}
            </div>
          ) : null}
        </div>
      ) : null}
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      <List testId="users-list" empty={t("Никого не нашлось.")}>
        {(list.page?.data ?? []).map((u) => (
          <Row key={u.id} testId="user-row" onClick={can("admin:users:read-one") ? () => setOpen(u.id) : undefined}>
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
              <UserRound className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{u.name ?? u.email}</p>
              <p className="truncate text-xs text-muted-foreground">
                {u.email}
                {u.department ? ` · ${u.department.name}` : ""} · {u.roles.map((r) => r.name).join(", ") || t("без ролей")}
              </p>
            </div>
            <Badge tone={u.status === "active" ? "ok" : "bad"}>{t(STATUS[u.status])}</Badge>
            {can("admin:users:read-one") ? <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" /> : null}
          </Row>
        ))}
      </List>
      <Pager page={list.page as PageOf<unknown> | null} onPage={setP} />
    </Page>
  );
}

const ANY = "any";
const NONE = "none";

function UserCardView({ id, can, roles, lines, onBack }: { id: number; can: Can; roles: RoleRef[]; lines: DepartmentLine[] | null; onBack: () => void }) {
  const t = useT();
  const { data: u, error, reload, setData } = useOne<UserCard>(`/admin/users/${id}`);
  const [confirm, setConfirm] = useState<"disable" | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [tab, setTab] = useState<"profile" | "activity">("profile");
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: (r: never) => string) => {
    setMsg(null);
    try {
      const r = await fn();
      await reload();
      setMsg({ tone: "ok", text: ok(r as never) });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось выполнить действие") });
    }
  };
  if (selectedRun) {
    return (
      <RunTraceView
        runId={selectedRun}
        can={can}
        onBack={() => setSelectedRun(null)}
        onSelectRun={setSelectedRun}
      />
    );
  }
  if (!u)
    return (
      <Page testId="user-card" title={t("Пользователь")} lead={error ?? t("Загрузка…")}>
        {null}
      </Page>
    );
  const setRoles = async (roleId: number, on: boolean) => {
    const ids = on ? [...u.roles.map((r) => r.id), roleId] : u.roles.map((r) => r.id).filter((x) => x !== roleId);
    setMsg(null);
    try {
      // Card displays the role set from the server response, not the expected one.
      setData(await api<UserCard>(`/admin/users/${id}/roles`, { method: "PUT", body: { roleIds: ids } }));
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Роли не изменены") });
    }
  };
  const moveTo = async (v: string) => {
    setMsg(null);
    try {
      setData(await api<UserCard>(`/admin/users/${id}/department`, { method: "PUT", body: { departmentId: v === NONE ? null : Number(v) } }));
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось выполнить действие") });
    }
  };
  // Department-inherited roles: can only be removed in the department, shown here without a toggle.
  const fromDept = (roleId: number) => u.effectiveRoles.find((r) => r.id === roleId)?.sources.filter((x) => x.source === "department") ?? [];
  const fromAd = !!u.directorySource;
  const p = u.provisioning;
  return (
    <Page
      testId="user-card"
      title={u.name ?? u.email}
      lead={`${u.email} · ${u.ref}`}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К списку")}
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={u.status === "active" ? "ok" : "bad"} testId="user-status">
          {t(STATUS[u.status])}
        </Badge>
        {fromAd ? <Badge testId="user-directory">Active Directory</Badge> : null}
        {u.disabledByDirectory ? <Badge tone="warn">{t("отключён в Active Directory")}</Badge> : null}
        <div className="flex-1" />
        {can("admin:users:disable") && u.status === "active" ? (
          <Button variant="destructive" onClick={() => setConfirm("disable")} data-testid="user-disable">
            {t("Отключить")}
          </Button>
        ) : null}
        {can("admin:users:disable") && u.status === "disabled" ? (
          <Button
            variant="outline"
            data-testid="user-enable"
            onClick={() =>
              void run(
                () => api(`/users/${id}/enable`, { method: "POST", body: {} }),
                (r: { status: string }) => (r.status === "active" ? t("Пользователь включён.") : t("Пользователь {status}.", { status: r.status })),
              )
            }
          >
            {t("Включить")}
          </Button>
        ) : null}
      </div>
      {msg ? (
        <Notice tone={msg.tone} testId="user-msg">
          {msg.text}
        </Notice>
      ) : null}

      <div className="flex flex-wrap gap-1.5" data-testid="user-tabs">
        <button
          type="button"
          data-testid="user-tab-profile"
          aria-pressed={tab === "profile"}
          onClick={() => setTab("profile")}
          className={cn(
            "rounded-full border px-3 py-1 text-xs transition-colors duration-500",
            tab === "profile" ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:border-white/60 hover:text-foreground",
          )}
        >
          {t("Профиль и устройства")}
        </button>
        <button
          type="button"
          data-testid="user-tab-activity"
          aria-pressed={tab === "activity"}
          onClick={() => setTab("activity")}
          className={cn(
            "rounded-full border px-3 py-1 text-xs transition-colors duration-500",
            tab === "activity" ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:border-white/60 hover:text-foreground",
          )}
        >
          {t("Активность и расход")}
        </button>
      </div>

      {tab === "activity" ? (
        <UserActivityTab userId={id} onSelectRun={setSelectedRun} />
      ) : (
        <>
          <Card title={t("Департамент")} testId="user-department">
        <div className="flex flex-wrap items-center gap-4">
          <p className="min-w-0 flex-1 text-sm" data-testid="user-department-path">
            {u.departmentPath.length ? u.departmentPath.map((x) => x.name).join(" / ") : <span className="text-muted-foreground">{t("без департамента")}</span>}
          </p>
          {lines && can("admin:users:update") && !fromAd ? (
            <Choice
              value={u.department ? String(u.department.id) : NONE}
              onChange={(v) => void moveTo(v)}
              testId="user-department-move"
              className="h-9 min-w-56 text-sm"
              options={[{ value: NONE, label: t("без департамента") }, ...lines.map((l) => ({ value: String(l.id), label: l.path }))]}
            />
          ) : null}
        </div>
        {fromAd ? <p className="mt-2 text-xs text-muted-foreground">{t("Департамент задаёт Active Directory и обновляет синхронизация.")}</p> : null}
      </Card>

      <Card title={t("Роли")} testId="user-roles">
        <p className="mb-3 text-xs text-muted-foreground">{t("Переключатель — роль, назначенная напрямую. Роли департамента снимаются в карточке департамента.")}</p>
        <ul className="space-y-1">
          {roles.map((r) => {
            const has = u.roles.some((x) => x.id === r.id);
            const via = fromDept(r.id);
            return (
              <li key={r.id} className="flex items-center gap-3 py-1 text-sm" data-testid="user-role" data-role={r.name} data-on={String(has)} data-via-department={String(via.length > 0)}>
                <span className="flex-1">
                  {r.description ?? r.name} <span className="font-mono text-xs text-muted-foreground">{r.name}</span>
                  {via.length ? (
                    <span className="mt-0.5 block text-xs text-muted-foreground" data-testid="user-role-source">
                      {t("от департамента «{name}»", { name: via.map((x) => x.department).join("», «") })}
                    </span>
                  ) : null}
                </span>
                <Toggle checked={has} disabled={!can("admin:users:update")} onChange={(v) => void setRoles(r.id, v)} testId={`role-${r.name}`} />
              </li>
            );
          })}
        </ul>
      </Card>

      <UserQuotasCard key={u.id} id={u.id} label={`${u.name ?? u.email} (${u.email})`} can={can} />

      <Card
        title={t("Подготовка рабочего места")}
        testId="user-provisioning"
        actions={
          p.state === "error" && can("admin:users:provisioning") ? (
            <Button
              variant="outline"
              data-testid="provisioning-retry"
              onClick={() =>
                void run(
                  () => api(`/users/${id}/provisioning`, { method: "POST", body: {} }),
                  () => t("Подготовка запущена заново."),
                )
              }
            >
              <RotateCcw className="h-4 w-4" /> {t("Повторить")}
            </Button>
          ) : null
        }
      >
        <p className="text-sm">
          <Badge tone={p.state === "done" ? "ok" : p.state === "error" ? "bad" : "muted"} testId="provisioning-state">
            {t(PROV[p.state])}
          </Badge>
        </p>
        {p.state === "error" ? (
          <p className="mt-2 text-sm text-destructive" data-testid="provisioning-reason">
            {t("Шаг «{step}»: {message}", { step: p.step, message: p.message })}
          </p>
        ) : null}
      </Card>

          <Card title={t("Устройства")} testId="user-devices">
            <DeviceRows devices={u.devices} can={can} onChanged={reload} compact />
          </Card>
        </>
      )}

      {confirm === "disable" ? (
        <Confirm
          title={t("Отключить пользователя?")}
          object={`${u.name ?? u.email} (${u.email})`}
          consequences={t("Вход станет невозможен: его сессии и все устройства будут отозваны, идущие запуски агентов остановлены. Включить можно позже, устройства придётся восстановить отдельно.")}
          action={t("Отключить")}
          onClose={() => setConfirm(null)}
          onConfirm={async (reason) => {
            const r = await api<{ status: string; devicesRevoked: number }>(`/users/${id}/disable`, { method: "POST", body: { reason } });
            await reload();
            setMsg({ tone: "ok", text: t("Пользователь отключён, отозвано устройств: {n}.", { n: r.devicesRevoked }) });
          }}
        />
      ) : null}
    </Page>
  );
}

function UserQuotasCard({ id, label, can }: { id: number; label: string; can: Can }) {
  const { t, locale } = useI18n();
  const q = useOne<AdminUserQuotasView>(`/admin/users/${id}/quotas`);
  const [sessionDraft, setSessionDraft] = useState<string | null>(null);
  const [weeklyDraft, setWeeklyDraft] = useState<string | null>(null);
  const [expiresDraft, setExpiresDraft] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [resetWin, setResetWin] = useState<"session" | "weekly" | null>(null);
  const [bonusOpen, setBonusOpen] = useState(false);
  const canEdit = can("admin:policy:write");

  const data = q.data;
  const ov = data?.effective.user.override ?? null;
  const sessionStr = sessionDraft ?? (ov?.sessionQuotaUnits != null ? String(ov.sessionQuotaUnits) : "");
  const weeklyStr = weeklyDraft ?? (ov?.weeklyQuotaUnits != null ? String(ov.weeklyQuotaUnits) : "");
  const expiresStr = expiresDraft ?? isoToLocalInput(ov?.expiresAt ?? null);
  const noteStr = noteDraft ?? (ov?.note ?? "");

  const parsedSession = parseOptionalUnits(sessionStr);
  const parsedWeekly = parseOptionalUnits(weeklyStr);
  const sessionErr = Number.isNaN(parsedSession) ? t("Введите неотрицательное целое число или оставьте пустым") : null;
  const weeklyErr = Number.isNaN(parsedWeekly) ? t("Введите неотрицательное целое число или оставьте пустым") : null;
  const parsedExpires = expiresStr.trim() ? new Date(expiresStr) : null;
  const expiresErr = parsedExpires && Number.isNaN(parsedExpires.getTime()) ? t("Укажите корректную дату и время") : null;
  const invalid = Boolean(sessionErr || weeklyErr || expiresErr);

  const clearDrafts = () => {
    setSessionDraft(null);
    setWeeklyDraft(null);
    setExpiresDraft(null);
    setNoteDraft(null);
  };

  const saveOverride = async () => {
    if (invalid) return;
    setBusy(true);
    setMsg(null);
    try {
      const updated = await api<AdminUserQuotasView>(`/admin/users/${id}/quotas/override`, {
        method: "PUT",
        body: {
          sessionQuotaUnits: parsedSession,
          weeklyQuotaUnits: parsedWeekly,
          expiresAt: parsedExpires ? parsedExpires.toISOString() : null,
          note: noteStr.trim() || null,
        },
      });
      q.setData(updated);
      clearDrafts();
      setMsg({ tone: "ok", text: t("Персональное исключение сохранено.") });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось сохранить") });
    } finally {
      setBusy(false);
    }
  };

  const deleteOverride = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const updated = await api<AdminUserQuotasView>(`/admin/users/${id}/quotas/override`, {
        method: "DELETE",
        body: {},
      });
      q.setData(updated);
      clearDrafts();
      setMsg({ tone: "ok", text: t("Персональное исключение снято.") });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось выполнить действие") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={t("Квоты и расход")}
      testId="user-quotas"
      actions={
        data?.snapshot.blocked ? (
          <Badge tone="bad" testId="user-quota-blocked">
            {t("Заблокирован по квоте")}
          </Badge>
        ) : ov?.active ? (
          <Badge tone="ok" testId="user-quota-override-badge">
            {t("Персональный лимит")}
          </Badge>
        ) : null
      }
    >
      {q.error ? <Notice tone="bad">{q.error}</Notice> : null}
      {msg ? (
        <div className="mb-3">
          <Notice tone={msg.tone} testId="user-quotas-msg">
            {msg.text}
          </Notice>
        </div>
      ) : null}
      {!data ? (
        <p className="text-sm text-muted-foreground">{t("Загрузка…")}</p>
      ) : (
        <div className="space-y-4">
          {data.snapshot.blockedBy ? (
            <Notice tone="bad" testId="user-quota-blocked-reason">
              {data.snapshot.blockedBy.scope === "department"
                ? t("Исчерпан бюджет подразделения «{dept}». Сброс: {time}.", {
                    dept: data.snapshot.blockedBy.departmentName ?? "",
                    time: formatResetTime(data.snapshot.blockedBy.resetsAt, locale) ?? data.snapshot.blockedBy.resetsAt,
                  })
                : data.snapshot.blockedBy.scope === "tenant"
                  ? t("Исчерпан общий лимит организации. Сброс: {time}.", {
                      time: formatResetTime(data.snapshot.blockedBy.resetsAt, locale) ?? data.snapshot.blockedBy.resetsAt,
                    })
                  : t("Исчерпана личная квота пользователя. Сброс: {time}.", {
                      time: formatResetTime(data.snapshot.blockedBy.resetsAt, locale) ?? data.snapshot.blockedBy.resetsAt,
                    })}
            </Notice>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <QuotaProgressRow
              label={t("Сессионное окно ({h} ч)", { h: data.snapshot.sessionWindowHours })}
              state={data.snapshot.session}
              testId="user-quota-session-bar"
            />
            <QuotaProgressRow
              label={t("Недельный лимит")}
              state={data.snapshot.weekly}
              testId="user-quota-weekly-bar"
            />
          </div>

          {data.snapshot.department ? (
            <div className="space-y-2 border-t border-border pt-3" data-testid="user-quota-dept">
              <p className="text-xs font-medium text-muted-foreground">
                {t("Бюджет подразделения «{name}»", { name: data.snapshot.department.departmentName })}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <QuotaProgressRow label={t("Сессионный бюджет")} state={data.snapshot.department.session} />
                <QuotaProgressRow label={t("Недельный бюджет")} state={data.snapshot.department.weekly} />
              </div>
            </div>
          ) : null}

          {canEdit ? (
            <div className="space-y-4 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted-foreground">
                  {t("Персональное исключение (переопределяет лимиты ролей и политики)")}
                </p>
                {ov && !ov.active ? <Badge tone="warn">{t("Срок истёк")}</Badge> : null}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t("Персональный сессионный лимит (ед.)")}
                  value={sessionStr}
                  onChange={setSessionDraft}
                  testId="user-override-session"
                  invalid={sessionErr}
                  hint={t("Пусто — по ролям и политике")}
                />
                <Field
                  label={t("Персональный недельный лимит (ед.)")}
                  value={weeklyStr}
                  onChange={setWeeklyDraft}
                  testId="user-override-weekly"
                  invalid={weeklyErr}
                  hint={t("Пусто — по ролям и политике")}
                />
                <Field
                  label={t("Действует до")}
                  type="datetime-local"
                  value={expiresStr}
                  onChange={setExpiresDraft}
                  testId="user-override-expires"
                  invalid={expiresErr}
                  hint={t("Пусто — бессрочно")}
                />
                <Field
                  label={t("Комментарий")}
                  value={noteStr}
                  onChange={setNoteDraft}
                  testId="user-override-note"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button disabled={busy || invalid} onClick={() => void saveOverride()} data-testid="user-override-save">
                  {t("Сохранить исключение")}
                </Button>
                {ov ? (
                  <Button variant="outline" disabled={busy} onClick={() => void deleteOverride()} data-testid="user-override-delete">
                    {t("Снять исключение")}
                  </Button>
                ) : null}
                <Button variant="outline" disabled={busy} onClick={() => setResetWin("session")} data-testid="user-quota-reset">
                  {t("Сбросить сессионное окно")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setResetWin("weekly")} data-testid="user-quota-reset-weekly">
                  {t("Сбросить недельное окно")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setBonusOpen(true)} data-testid="user-quota-bonus">
                  {t("Выдать бонус")}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {resetWin ? (
        <Confirm
          title={resetWin === "session" ? t("Сбросить сессионное окно пользователя?") : t("Сбросить недельное окно пользователя?")}
          object={label}
          consequences={t("Текущий счётчик расхода и временный бонус этого окна будут обнулены. Действие запишется в журнал аудита.")}
          action={t("Сбросить")}
          onClose={() => setResetWin(null)}
          onConfirm={async (reason) => {
            const updated = await api<AdminUserQuotasView>(`/admin/users/${id}/quotas/reset`, {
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
          title={t("Выдать бонус пользователю")}
          object={label}
          onClose={() => setBonusOpen(false)}
          onConfirm={async (window, units, reason) => {
            const updated = await api<AdminUserQuotasView>(`/admin/users/${id}/quotas/bonus`, {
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

function UserActivityTab({ userId, onSelectRun }: { userId: number; onSelectRun: (runId: string) => void }) {
  const { t, locale } = useI18n();
  const [period, setPeriod] = useState<"" | "7d" | "30d">("30d");
  const [status, setStatus] = useState<"" | "running" | "completed" | "failed" | "cancelled">("");
  const [agentFilter, setAgentFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<"" | "harness" | "farm" | "space_thread">("");
  const [page, setPage] = useState(1);

  const fromDate = useMemo(() => {
    if (!period) return undefined;
    const days = period === "7d" ? 7 : 30;
    return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  }, [period]);

  const usageQuery = fromDate ? `?from=${encodeURIComponent(fromDate)}` : "";
  const usage = useOne<UserUsageResponse>(`/admin/users/${userId}/usage${usageQuery}`);
  const space = useOne<SpaceSummaryView>(`/admin/users/${userId}/space-summary`);
  const watches = useList<AgentWatchView>(`/admin/users/${userId}/watches`, { limit: 10 });
  const debouncedAgentFilter = useDebouncedValue(agentFilter, 250);
  const runs = useList<AgentRunView>(`/admin/users/${userId}/runs`, {
    status: status || undefined,
    agentId: debouncedAgentFilter.trim() || undefined,
    kind: kindFilter || undefined,
    from: fromDate,
    page,
    limit: 10,
  });

  return (
    <div className="space-y-6" data-testid="user-activity-tab">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs text-muted-foreground">{t("Период")}</span>
        <Pills
          value={period}
          onChange={(v) => (setPeriod(v), setPage(1))}
          testId="user-usage-period"
          options={[
            { value: "7d", label: t("7 дней") },
            { value: "30d", label: t("30 дней") },
            { value: "", label: t("всё время") },
          ]}
        />
      </div>

      <Card title={t("Расход токенов")} testId="user-usage-summary">
        {usage.error ? (
          <Notice tone="bad">{usage.error}</Notice>
        ) : !usage.data ? (
          <p className="text-sm text-muted-foreground">{t("Загрузка…")}</p>
        ) : (
          <div className="space-y-4">
            <dl className="grid gap-4 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">{t("Всего токенов")}</dt>
                <dd className="font-mono text-base font-semibold" data-testid="user-total-tokens">
                  {formatTokens(usage.data.summary.totalTokens, locale)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("Запусков")}</dt>
                <dd className="font-mono">{usage.data.summary.runsCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("Вызовов инструментов")}</dt>
                <dd className="font-mono">{usage.data.summary.toolCallsCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("Отказов политики")}</dt>
                <dd className="font-mono">{usage.data.summary.deniedCount}</dd>
              </div>
            </dl>
            <List testId="user-usage-models" empty={t("Расход по моделям за период отсутствует.")}>
              {usage.data.byModel.map((m, idx) => (
                <Row key={`${m.agentId}-${m.modelId ?? "none"}-${idx}`} testId="user-usage-model-row">
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {m.agentId} ·{" "}
                    <span className="font-mono text-xs text-muted-foreground">
                      {m.modelId ? `${m.modelProvider ?? ""}/${m.modelId}`.replace(/^\//, "") : t("модель не указана")}
                    </span>
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {t("шагов {n}", { n: m.turnsCount })}
                  </span>
                  <span className="font-mono text-xs">{formatTokens(m.totalTokens, locale)} tok</span>
                </Row>
              ))}
            </List>
          </div>
        )}
      </Card>

      <Card title={t("Личное пространство (сводка)")} testId="user-space-summary">
        {!space.data ? (
          <p className="text-sm text-muted-foreground">{t("Загрузка…")}</p>
        ) : space.data.status === "unavailable" ? (
          <p className="text-sm text-muted-foreground" data-testid="user-space-unavailable">
            {t("Сводка личного пространства недоступна.")}
          </p>
        ) : (
          <dl className="grid gap-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">{t("Объём")}</dt>
              <dd className="font-mono">
                {formatBytes(space.data.usedBytes)} / {formatBytes(space.data.maxBytes)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Файлов")}</dt>
              <dd className="font-mono">{space.data.fileCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Артефактов")}</dt>
              <dd className="font-mono">{space.data.artifactCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Активных грантов")}</dt>
              <dd className="font-mono">{space.data.activeGrantCount}</dd>
            </div>
          </dl>
        )}
      </Card>

      <Card title={t("Наблюдения (watches)")} testId="user-watches">
        <List empty={t("Наблюдений нет.")}>
          {(watches.page?.data ?? []).map((w) => (
            <Row key={w.watchId} testId="user-watch-row">
              <span className="min-w-0 flex-1 truncate text-sm">
                {w.agentId} <span className="font-mono text-xs text-muted-foreground">v{w.agentVersion} · {w.watchId}</span>
              </span>
              <span className="text-xs text-muted-foreground">{t("проверок: {n}", { n: w.checks })}</span>
              <Badge tone={w.status === "active" ? "ok" : "muted"}>{w.status}</Badge>
            </Row>
          ))}
        </List>
      </Card>

      <Card title={t("Запуски пользователя")} testId="user-runs">
        <div className="mb-4 space-y-3">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("Агент")}
              value={agentFilter}
              onChange={(v) => (setAgentFilter(v), setPage(1))}
              testId="user-runs-agent"
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <Pills
              value={status}
              onChange={(v) => (setStatus(v), setPage(1))}
              testId="user-runs-status"
              options={[
                { value: "", label: t("все") },
                { value: "running", label: t("идёт") },
                { value: "completed", label: t("завершён") },
                { value: "failed", label: t("ошибка") },
                { value: "cancelled", label: t("остановлен") },
              ]}
            />
            <Pills
              value={kindFilter}
              onChange={(v) => (setKindFilter(v), setPage(1))}
              testId="user-runs-kind"
              options={[
                { value: "", label: t("любой контур") },
                { value: "harness", label: "harness" },
                { value: "farm", label: "farm" },
                { value: "space_thread", label: "space_thread" },
              ]}
            />
          </div>
        </div>
        {runs.error ? <Notice tone="bad">{runs.error}</Notice> : null}
        <List testId="user-runs-list" empty={t("Запусков пока нет.")}>
          {(runs.page?.data ?? []).map((r) => {
            const st = runStatusMeta(r.status);
            return (
              <Row key={r.runId} testId="user-run-row" onClick={() => onSelectRun(r.runId)}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {r.agentId} <span className="font-mono text-xs text-muted-foreground">v{r.agentVersion} · {r.runId}</span>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.kind ?? "—"} · {r.startedAt ? fmt(r.startedAt) : "—"} · {formatDuration(r.durationMs, locale)}
                  </p>
                </div>
                <span className="font-mono text-xs text-muted-foreground">{formatTokens(r.totalTokens, locale)} tok</span>
                <Badge tone={st.tone}>{t(st.label)}</Badge>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </Row>
            );
          })}
        </List>
        <div className="mt-3">
          <Pager page={runs.page as PageOf<unknown> | null} onPage={setPage} />
        </div>
      </Card>
    </div>
  );
}

export { fmt };
