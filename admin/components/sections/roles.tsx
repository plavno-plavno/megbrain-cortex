"use client";

import { useState } from "react";
import { ArrowLeft, ChevronRight, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { RoleAccessEditor } from "@/components/role-access";
import { api, ApiError } from "@/lib/api";
import { useList } from "@/lib/use-list";
import { Confirm } from "@/components/confirm";
import { Page } from "@/components/page";
import { parseOptionalUnits } from "@/components/quota-bar";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Row, Toggle } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { translate, useI18n, useT, type T } from "@/lib/i18n";

export interface RoleRow {
  id: number;
  name: string;
  description: string | null;
  allowRoots: boolean;
  allowWrite: boolean;
  uploadFileTypes: string[];
  limits: {
    maxSteps: number;
    maxTokens: number;
    maxRunSeconds: number;
    sessionQuotaUnits?: number | null;
    weeklyQuotaUnits?: number | null;
  };
  grants: string[];
  console: string[];
  users: number;
}

/** Permission format `resource:action[:qualifier]` — the same one checked by cortex (authz/permission.ts). */
const PART = /^[a-z][a-z0-9_-]*$/;
const QUALIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/;
export function grantError(g: string, t: T = (s, v) => translate({}, s, v)): string | null {
  const [resource, action, ...rest] = g.split(":");
  if (!resource || !action || !PART.test(resource) || !PART.test(action)) return t("«{grant}»: нужно «ресурс:действие»", { grant: g });
  if (rest.length && !QUALIFIER.test(rest.join(":"))) return t("«{grant}»: недопустимое уточнение", { grant: g });
  return null;
}

function DeleteRoleConfirm({
  role,
  onClose,
  onDeleted,
}: {
  role: Pick<RoleRow, "id" | "name" | "description" | "users">;
  onClose: () => void;
  onDeleted: () => Promise<void> | void;
}) {
  const t = useT();
  return (
    <Confirm
      title={t("Удалить роль?")}
      object={`${role.description ?? role.name} (${role.name})`}
      consequences={t(
        "Роль, её права консоли, гранты инструментов и политика устройства будут удалены. Роль, назначенную сотрудникам или департаментам, удалить нельзя.",
      )}
      action={t("Удалить")}
      onClose={onClose}
      onConfirm={async (reason) => {
        await api(`/roles/${role.id}`, { method: "DELETE", body: { reason } }).catch((e: unknown) => {
          if (e instanceof ApiError && e.code === "role_in_use") {
            throw new ApiError(
              e.status,
              e.code,
              t("Роль назначена сотрудникам или департаментам. Сначала снимите её со всех пользователей и подразделений."),
            );
          }
          throw e;
        });
        await onDeleted();
      }}
    />
  );
}

export function RolesSection({ can }: { can: Can }) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<RoleRow | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const list = useList<RoleRow>("/admin/roles", { limit: 200 });
  const role = list.page?.data.find((r) => r.id === open);
  if (creating)
    return (
      <CreateRole
        onBack={() => setCreating(false)}
        onCreated={async (id) => {
          await list.reload();
          setCreating(false);
          setOpen(id);
        }}
      />
    );
  if (role) {
    return (
      <RoleCard
        role={role}
        can={can}
        onBack={() => setOpen(null)}
        onSaved={list.reload}
        onDeleted={async (name) => {
          setOpen(null);
          await list.reload();
          setMsg({ tone: "ok", text: t("Роль {name} удалена.", { name }) });
        }}
      />
    );
  }
  return (
    <Page
      testId="roles"
      title={t("Роли")}
      lead={t("Права ролей и политика устройств их сотрудников.")}
      actions={
        can("admin:roles:create") ? (
          <Button onClick={() => setCreating(true)} data-testid="role-create-open">
            <Plus className="h-4 w-4" /> {t("Роль")}
          </Button>
        ) : null
      }
    >
      {msg ? (
        <Notice tone={msg.tone} testId="roles-msg">
          {msg.text}
        </Notice>
      ) : null}
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      <List testId="roles-list">
        {(list.page?.data ?? []).map((r) => (
          <Row key={r.id} testId="role-row" className="group" onClick={() => setOpen(r.id)}>
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
              <ShieldCheck className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1">
              <p className="text-sm font-medium">{r.description ?? r.name}</p>
              <p className="font-mono text-xs text-muted-foreground">{r.name}</p>
            </div>
            <Badge>{t("{n} польз.", { n: r.users })}</Badge>
            {can("admin:roles:delete") && r.name !== "superuser" ? (
              <button
                type="button"
                title={t("Удалить роль")}
                aria-label={t("Удалить {name}", { name: r.description ?? r.name })}
                onClick={(e) => {
                  e.stopPropagation();
                  setRemoving(r);
                }}
                className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground opacity-60 transition-[opacity,color,background-color] duration-500 hover:bg-red-500/10 hover:text-red-300 group-hover:opacity-100"
                data-testid="role-delete"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            ) : null}
            <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" />
          </Row>
        ))}
      </List>
      {removing ? (
        <DeleteRoleConfirm
          role={removing}
          onClose={() => setRemoving(null)}
          onDeleted={async () => {
            await list.reload();
            setMsg({ tone: "ok", text: t("Роль {name} удалена.", { name: removing.description ?? removing.name }) });
          }}
        />
      ) : null}
    </Page>
  );
}

function RoleCard({
  role,
  can,
  onBack,
  onSaved,
  onDeleted,
}: {
  role: RoleRow;
  can: Can;
  onBack: () => void;
  onSaved: () => Promise<void>;
  onDeleted: (name: string) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const [policy, setPolicy] = useState({ allowRoots: role.allowRoots, allowWrite: role.allowWrite, types: role.uploadFileTypes.join(", ") });
  const [limitsForm, setLimitsForm] = useState({
    maxSteps: String(role.limits.maxSteps),
    maxTokens: String(role.limits.maxTokens),
    maxRunSeconds: String(role.limits.maxRunSeconds),
    sessionQuotaUnits: role.limits.sessionQuotaUnits != null ? String(role.limits.sessionQuotaUnits) : "",
    weeklyQuotaUnits: role.limits.weeklyQuotaUnits != null ? String(role.limits.weeklyQuotaUnits) : "",
  });
  const [savingLimits, setSavingLimits] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const canGrants = can("admin:roles:write");
  const canPolicy = can("admin:roles:update");
  const canLimits = can("admin:roles:update") || can("admin:policy:write");

  const saveLimits = async () => {
    setMsg(null);
    const maxSteps = Number(limitsForm.maxSteps.trim());
    const maxTokens = Number(limitsForm.maxTokens.trim());
    const maxRunSeconds = Number(limitsForm.maxRunSeconds.trim());
    const sessionQuotaUnits = parseOptionalUnits(limitsForm.sessionQuotaUnits);
    const weeklyQuotaUnits = parseOptionalUnits(limitsForm.weeklyQuotaUnits);
    if (
      !Number.isInteger(maxSteps) || maxSteps < 1 ||
      !Number.isInteger(maxTokens) || maxTokens < 1_000 ||
      !Number.isInteger(maxRunSeconds) || maxRunSeconds < 10 ||
      Number.isNaN(sessionQuotaUnits) ||
      Number.isNaN(weeklyQuotaUnits)
    ) {
      setMsg({ tone: "bad", text: t("Проверьте числовые значения лимитов и квот.") });
      return;
    }
    setSavingLimits(true);
    try {
      await api(`/admin/roles/${role.id}/limits`, {
        method: "PUT",
        body: { maxSteps, maxTokens, maxRunSeconds, sessionQuotaUnits, weeklyQuotaUnits },
      });
      await onSaved();
      setMsg({ tone: "ok", text: t("Лимиты и квоты роли сохранены.") });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Лимиты не сохранены") });
    } finally {
      setSavingLimits(false);
    }
  };

  const savePolicy = async () => {
    setMsg(null);
    const uploadFileTypes = policy.types
      .split(/[\s,]+/)
      .map((s) => s.replace(/^\./, "").toLowerCase())
      .filter(Boolean);
    try {
      const r = await api<{ allowRoots: boolean; allowWrite: boolean; uploadFileTypes: string[] }>(`/roles/${role.id}`, {
        method: "PATCH",
        body: { allowRoots: policy.allowRoots, allowWrite: policy.allowWrite, uploadFileTypes },
      });
      setPolicy({ allowRoots: r.allowRoots, allowWrite: r.allowWrite, types: r.uploadFileTypes.join(", ") });
      await onSaved();
      setMsg({ tone: "ok", text: t("Политика сохранена. Она дойдёт до устройств при следующем обновлении токена.") });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Политика не сохранена") });
    }
  };

  return (
    <Page
      testId="role-card"
      title={role.description ?? role.name}
      lead={t("{role} · пользователей: {n}", { role: role.name, n: role.users })}
      actions={
        <div className="flex items-center gap-2">
          {can("admin:roles:delete") && role.name !== "superuser" ? (
            <Button variant="outline" onClick={() => setConfirmDelete(true)} data-testid="role-card-delete">
              <Trash2 className="h-4 w-4" /> {t("Удалить")}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onBack} data-testid="back">
            <ArrowLeft className="h-4 w-4" /> {t("К списку")}
          </Button>
        </div>
      }
    >
      {msg ? (
        <Notice tone={msg.tone} testId="role-msg">
          {msg.text}
        </Notice>
      ) : null}
      <Card title={t("Политика устройства")} testId="role-policy">
        <div className="space-y-3">
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <p className="text-sm">{t("Открывать папки")}</p>
              <p className="text-xs text-muted-foreground">{t("Помощник видит выбранные сотрудником папки на компьютере.")}</p>
            </div>
            <Toggle checked={policy.allowRoots} disabled={!canPolicy} onChange={(v) => setPolicy({ ...policy, allowRoots: v })} testId="policy-roots" />
          </div>
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <p className="text-sm">{t("Изменять файлы")}</p>
              <p className="text-xs text-muted-foreground">{t("Помощник может записывать в открытые папки.")}</p>
            </div>
            <Toggle checked={policy.allowWrite} disabled={!canPolicy} onChange={(v) => setPolicy({ ...policy, allowWrite: v })} testId="policy-write" />
          </div>
          <Field label={t("Типы загружаемых файлов")} hint={t("Расширения через запятую; * — любые.")} value={policy.types} onChange={(v) => setPolicy({ ...policy, types: v })} testId="policy-types" />
          {canPolicy ? (
            <div className="flex justify-end">
              <Button onClick={() => void savePolicy()} data-testid="policy-save">
                {t("Сохранить политику")}
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
      <Card title={t("Права")} testId="role-grants">
        <RoleAccessEditor roleId={role.id} roleName={role.name} initial={{ grants: role.grants, console: role.console }} canEdit={canGrants} onSaved={onSaved} />
      </Card>
      <Card title={t("Лимиты запусков и квоты")} testId="role-limits">
        <p className="mb-3 text-xs text-muted-foreground">
          {t("шагов {steps} · токенов {tokens} · до {min} мин", { steps: role.limits.maxSteps, tokens: role.limits.maxTokens.toLocaleString(locale), min: Math.round(role.limits.maxRunSeconds / 60) })}
        </p>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={t("Макс. шагов за запуск")}
              value={limitsForm.maxSteps}
              onChange={(v) => canLimits && setLimitsForm({ ...limitsForm, maxSteps: v })}
              testId="role-max-steps"
            />
            <Field
              label={t("Макс. токенов за запуск")}
              value={limitsForm.maxTokens}
              onChange={(v) => canLimits && setLimitsForm({ ...limitsForm, maxTokens: v })}
              testId="role-max-tokens"
            />
            <Field
              label={t("Таймаут запуска (сек)")}
              value={limitsForm.maxRunSeconds}
              onChange={(v) => canLimits && setLimitsForm({ ...limitsForm, maxRunSeconds: v })}
              testId="role-max-run-seconds"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("Сессионная квота (взвешенные ед.)")}
              hint={t("Пусто — наследует базовую настройку организации.")}
              value={limitsForm.sessionQuotaUnits}
              onChange={(v) => canLimits && setLimitsForm({ ...limitsForm, sessionQuotaUnits: v })}
              testId="role-session-quota"
            />
            <Field
              label={t("Недельная квота (взвешенные ед.)")}
              hint={t("Пусто — наследует базовую настройку организации.")}
              value={limitsForm.weeklyQuotaUnits}
              onChange={(v) => canLimits && setLimitsForm({ ...limitsForm, weeklyQuotaUnits: v })}
              testId="role-weekly-quota"
            />
          </div>
          {canLimits ? (
            <div className="flex justify-end">
              <Button disabled={savingLimits} onClick={() => void saveLimits()} data-testid="role-limits-save">
                {t("Сохранить лимиты")}
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
      {confirmDelete ? (
        <DeleteRoleConfirm
          role={role}
          onClose={() => setConfirmDelete(false)}
          onDeleted={() => onDeleted(role.description ?? role.name)}
        />
      ) : null}
    </Page>
  );
}

/** New role: name (Latin characters) and description; permissions and policy are set in the role card after creation. */
function CreateRole({ onBack, onCreated }: { onBack: () => void; onCreated: (id: number) => Promise<void> }) {
  const t = useT();
  const [f, setF] = useState({ name: "", description: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const valid = /^[a-z][a-z0-9_-]{1,99}$/.test(f.name.trim());
  const save = async () => {
    setMsg(null);
    try {
      const r = await api<{ id: number }>("/roles", { method: "POST", body: { name: f.name.trim(), description: f.description.trim() || f.name.trim() } });
      await onCreated(r.id);
    } catch (e) {
      setMsg(e instanceof ApiError ? (/taken/i.test(e.message) ? t("Роль с таким именем уже есть.") : e.message) : t("Роль не создана"));
    }
  };
  return (
    <Page
      testId="role-create"
      title={t("Новая роль")}
      lead={t("После создания откроется карточка роли: там права по категориям и политика устройства.")}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> {t("К списку")}
        </Button>
      }
    >
      {msg ? (
        <Notice tone="bad" testId="role-create-msg">
          {msg}
        </Notice>
      ) : null}
      <Card>
        <div className="space-y-4">
          <Field label={t("Имя (латиница, например sales-manager)")} value={f.name} onChange={(name) => setF({ ...f, name })} testId="role-name" invalid={f.name !== "" && !valid ? t("Латиница, цифры, - и _; начинается с буквы") : null} />
          <Field label={t("Описание (например, Менеджер по продажам)")} value={f.description} onChange={(description) => setF({ ...f, description })} testId="role-description" />
          <div className="flex justify-end">
            <Button onClick={() => void save()} disabled={!valid} data-testid="role-create-save">
              {t("Создать роль")}
            </Button>
          </div>
        </div>
      </Card>
    </Page>
  );
}
