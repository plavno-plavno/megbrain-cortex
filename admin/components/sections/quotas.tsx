"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Choice } from "@/components/builder/controls";
import { Button } from "@/components/ui/button";
import { Card, Field, Notice } from "@/components/ui/fields";
import { parseOptionalUnits } from "@/components/quota-bar";
import type { Can } from "@/components/console";
import { useT } from "@/lib/i18n";

export interface QuotaPolicyView {
  sessionWindowHours: number;
  weeklyResetDay: number;
  weeklyResetHour: number;
  timezone: string;
  inputWeight: number;
  cachedInputWeight: number;
  outputWeight: number;
  defaultSessionQuotaUnits: number | null;
  defaultWeeklyQuotaUnits: number | null;
  tenantSessionQuotaUnits: number | null;
  tenantWeeklyQuotaUnits: number | null;
  updatedAt: string;
}

export interface QuotaPolicyFormState {
  sessionWindowHours: string;
  weeklyResetDay: string;
  weeklyResetHour: string;
  timezone: string;
  inputWeight: string;
  cachedInputWeight: string;
  outputWeight: string;
  defaultSessionQuotaUnits: string;
  defaultWeeklyQuotaUnits: string;
  tenantSessionQuotaUnits: string;
  tenantWeeklyQuotaUnits: string;
}

const WEEKDAYS = [
  { value: "1", label: "Понедельник" },
  { value: "2", label: "Вторник" },
  { value: "3", label: "Среда" },
  { value: "4", label: "Четверг" },
  { value: "5", label: "Пятница" },
  { value: "6", label: "Суббота" },
  { value: "7", label: "Воскресенье" },
] as const;

export function toPolicyForm(p: QuotaPolicyView): QuotaPolicyFormState {
  return {
    sessionWindowHours: String(p.sessionWindowHours),
    weeklyResetDay: String(p.weeklyResetDay),
    weeklyResetHour: String(p.weeklyResetHour),
    timezone: p.timezone,
    inputWeight: String(p.inputWeight),
    cachedInputWeight: String(p.cachedInputWeight),
    outputWeight: String(p.outputWeight),
    defaultSessionQuotaUnits: p.defaultSessionQuotaUnits === null ? "" : String(p.defaultSessionQuotaUnits),
    defaultWeeklyQuotaUnits: p.defaultWeeklyQuotaUnits === null ? "" : String(p.defaultWeeklyQuotaUnits),
    tenantSessionQuotaUnits: p.tenantSessionQuotaUnits === null ? "" : String(p.tenantSessionQuotaUnits),
    tenantWeeklyQuotaUnits: p.tenantWeeklyQuotaUnits === null ? "" : String(p.tenantWeeklyQuotaUnits),
  };
}

export function validatePolicyForm(f: QuotaPolicyFormState): {
  ok: boolean;
  errors: Record<string, string>;
  payload?: Omit<QuotaPolicyView, "updatedAt">;
} {
  const errors: Record<string, string> = {};
  const sessionWindowHours = Number(f.sessionWindowHours.trim());
  if (!Number.isInteger(sessionWindowHours) || sessionWindowHours < 1 || sessionWindowHours > 72) {
    errors.sessionWindowHours = "От 1 до 72";
  }
  const weeklyResetDay = Number(f.weeklyResetDay.trim());
  if (!Number.isInteger(weeklyResetDay) || weeklyResetDay < 1 || weeklyResetDay > 7) {
    errors.weeklyResetDay = "От 1 до 7";
  }
  const weeklyResetHour = Number(f.weeklyResetHour.trim());
  if (!Number.isInteger(weeklyResetHour) || weeklyResetHour < 0 || weeklyResetHour > 23) {
    errors.weeklyResetHour = "От 0 до 23";
  }
  const timezone = f.timezone.trim();
  if (!timezone) {
    errors.timezone = "Укажите таймзону IANA";
  } else {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    } catch {
      errors.timezone = "Неизвестная таймзона IANA";
    }
  }
  const parseWeight = (raw: string, key: string): number => {
    const n = Number(raw.trim().replace(",", "."));
    if (!Number.isFinite(n) || n < 0 || n > 10) errors[key] = "От 0 до 10";
    return n;
  };
  const inputWeight = parseWeight(f.inputWeight, "inputWeight");
  const cachedInputWeight = parseWeight(f.cachedInputWeight, "cachedInputWeight");
  const outputWeight = parseWeight(f.outputWeight, "outputWeight");

  const defaultSessionQuotaUnits = parseOptionalUnits(f.defaultSessionQuotaUnits);
  if (Number.isNaN(defaultSessionQuotaUnits)) errors.defaultSessionQuotaUnits = "Целое число >= 0 или пусто";
  const defaultWeeklyQuotaUnits = parseOptionalUnits(f.defaultWeeklyQuotaUnits);
  if (Number.isNaN(defaultWeeklyQuotaUnits)) errors.defaultWeeklyQuotaUnits = "Целое число >= 0 или пусто";
  const tenantSessionQuotaUnits = parseOptionalUnits(f.tenantSessionQuotaUnits);
  if (Number.isNaN(tenantSessionQuotaUnits)) errors.tenantSessionQuotaUnits = "Целое число >= 0 или пусто";
  const tenantWeeklyQuotaUnits = parseOptionalUnits(f.tenantWeeklyQuotaUnits);
  if (Number.isNaN(tenantWeeklyQuotaUnits)) errors.tenantWeeklyQuotaUnits = "Целое число >= 0 или пусто";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: {},
    payload: {
      sessionWindowHours,
      weeklyResetDay,
      weeklyResetHour,
      timezone,
      inputWeight,
      cachedInputWeight,
      outputWeight,
      defaultSessionQuotaUnits,
      defaultWeeklyQuotaUnits,
      tenantSessionQuotaUnits,
      tenantWeeklyQuotaUnits,
    },
  };
}

/** System settings -> Quotas & Limits (`/settings/quotas`). */
export function QuotasSection({ can }: { can: Can }) {
  const t = useT();
  const canEdit = can("admin:policy:write");
  const loaded = useOne<QuotaPolicyView>("/admin/quotas/policy");
  const [form, setForm] = useState<QuotaPolicyFormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  useEffect(() => {
    if (loaded.data && !form) {
      setForm(toPolicyForm(loaded.data));
    }
  }, [loaded.data, form]);

  const check = form ? validatePolicyForm(form) : null;

  const save = async () => {
    if (!form || !canEdit) return;
    const v = validatePolicyForm(form);
    if (!v.ok || !v.payload) return;
    setBusy(true);
    setMsg(null);
    try {
      const updated = await api<QuotaPolicyView>("/admin/quotas/policy", {
        method: "PUT",
        body: v.payload,
      });
      setForm(toPolicyForm(updated));
      await loaded.reload();
      setMsg({ tone: "ok", text: t("Настройки квот сохранены.") });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось сохранить настройки квот") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      testId="quotas-settings"
      title={t("Квоты и лимиты")}
      lead={t("Возобновляемые взвешенные квоты токенов: сессионное N-часовое окно, календарная неделя и общие потолки организации.")}
    >
      {loaded.error ? <Notice tone="bad">{loaded.error}</Notice> : null}
      {!canEdit ? (
        <Notice testId="quotas-readonly">{t("Режим только для чтения: для изменения квот нужно право управления политиками.")}</Notice>
      ) : null}
      {msg ? (
        <Notice tone={msg.tone} testId="quota-policy-msg">
          {msg.text}
        </Notice>
      ) : null}
      {form ? (
        <div className="space-y-5">
          <Card title={t("Окна сброса")} testId="quotas-windows-card">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field
                label={t("Длина сессионного окна (ч)")}
                hint={t("От 1 до 72 ч; запускается с первого запроса.")}
                value={form.sessionWindowHours}
                onChange={(v) => canEdit && setForm({ ...form, sessionWindowHours: v })}
                invalid={check?.errors.sessionWindowHours ? t(check.errors.sessionWindowHours) : null}
                testId="quota-session-hours"
              />
              <div>
                <p className="mb-1.5 text-xs text-muted-foreground">{t("День недельного сброса")}</p>
                <Choice
                  value={form.weeklyResetDay}
                  disabled={!canEdit}
                  onChange={(v) => setForm({ ...form, weeklyResetDay: v })}
                  options={WEEKDAYS.map((w) => ({ value: w.value, label: t(w.label) }))}
                  testId="quota-weekly-day"
                  className="h-9 w-full text-sm"
                />
              </div>
              <Field
                label={t("Час недельного сброса (0–23)")}
                value={form.weeklyResetHour}
                onChange={(v) => canEdit && setForm({ ...form, weeklyResetHour: v })}
                invalid={check?.errors.weeklyResetHour ? t(check.errors.weeklyResetHour) : null}
                testId="quota-weekly-hour"
              />
              <Field
                label={t("Таймзона (IANA)")}
                hint={t("Например: UTC, Europe/Moscow, Europe/Berlin")}
                value={form.timezone}
                onChange={(v) => canEdit && setForm({ ...form, timezone: v })}
                invalid={check?.errors.timezone ? t(check.errors.timezone) : null}
                testId="quota-timezone"
              />
            </div>
          </Card>

          <Card title={t("Веса токенов")} testId="quotas-weights-card">
            <p className="mb-3 text-xs text-muted-foreground">
              {t("Взвешенные единицы = ceil((входные без кэша × вес входа + кэш × вес кэша + выходные × вес выхода) × множитель модели).")}
            </p>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field
                label={t("Вес входных токенов")}
                value={form.inputWeight}
                onChange={(v) => canEdit && setForm({ ...form, inputWeight: v })}
                invalid={check?.errors.inputWeight ? t(check.errors.inputWeight) : null}
                testId="quota-weight-input"
              />
              <Field
                label={t("Вес кэшированных входных")}
                value={form.cachedInputWeight}
                onChange={(v) => canEdit && setForm({ ...form, cachedInputWeight: v })}
                invalid={check?.errors.cachedInputWeight ? t(check.errors.cachedInputWeight) : null}
                testId="quota-weight-cached"
              />
              <Field
                label={t("Вес выходных токенов")}
                value={form.outputWeight}
                onChange={(v) => canEdit && setForm({ ...form, outputWeight: v })}
                invalid={check?.errors.outputWeight ? t(check.errors.outputWeight) : null}
                testId="quota-weight-output"
              />
            </div>
          </Card>

          <Card title={t("Базовые квоты пользователей (по умолчанию)")} testId="quotas-defaults-card">
            <p className="mb-3 text-xs text-muted-foreground">
              {t("Применяются, если у ролей сотрудника и в персональном override не заданы собственные квоты. Пусто — без ограничений.")}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t("Сессионная квота (взвешенные ед.)")}
                value={form.defaultSessionQuotaUnits}
                onChange={(v) => canEdit && setForm({ ...form, defaultSessionQuotaUnits: v })}
                invalid={check?.errors.defaultSessionQuotaUnits ? t(check.errors.defaultSessionQuotaUnits) : null}
                testId="quota-default-session"
              />
              <Field
                label={t("Недельная квота (взвешенные ед.)")}
                value={form.defaultWeeklyQuotaUnits}
                onChange={(v) => canEdit && setForm({ ...form, defaultWeeklyQuotaUnits: v })}
                invalid={check?.errors.defaultWeeklyQuotaUnits ? t(check.errors.defaultWeeklyQuotaUnits) : null}
                testId="quota-default-weekly"
              />
            </div>
          </Card>

          <Card title={t("Общий потолок организации")} testId="quotas-tenant-card">
            <p className="mb-3 text-xs text-muted-foreground">
              {t("Суммарный лимит всех сотрудников организации за окно. При исчерпании новые запуски блокируются до сброса. Пусто — без ограничений.")}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t("Сессионный потолок организации")}
                value={form.tenantSessionQuotaUnits}
                onChange={(v) => canEdit && setForm({ ...form, tenantSessionQuotaUnits: v })}
                invalid={check?.errors.tenantSessionQuotaUnits ? t(check.errors.tenantSessionQuotaUnits) : null}
                testId="quota-tenant-session"
              />
              <Field
                label={t("Недельный потолок организации")}
                value={form.tenantWeeklyQuotaUnits}
                onChange={(v) => canEdit && setForm({ ...form, tenantWeeklyQuotaUnits: v })}
                invalid={check?.errors.tenantWeeklyQuotaUnits ? t(check.errors.tenantWeeklyQuotaUnits) : null}
                testId="quota-tenant-weekly"
              />
            </div>
          </Card>

          {canEdit ? (
            <div className="flex justify-end">
              <Button disabled={busy || !check?.ok} onClick={() => void save()} data-testid="quota-policy-save">
                {t("Сохранить настройки")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </Page>
  );
}
