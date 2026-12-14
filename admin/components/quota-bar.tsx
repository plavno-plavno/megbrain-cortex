"use client";

import { useState } from "react";
import { ApiError } from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge, Field, Pills } from "@/components/ui/fields";

export interface QuotaWindowStateView {
  window: "session" | "weekly";
  limit: number | null;
  bonus: number;
  effectiveLimit: number | null;
  used: number;
  remaining: number | null;
  percent: number | null;
  windowStart: string | null;
  resetsAt: string | null;
  exhausted: boolean;
}

export interface DepartmentQuotaSummaryView {
  departmentId: number;
  departmentName: string;
  session: QuotaWindowStateView;
  weekly: QuotaWindowStateView;
}

export interface QuotaExceededDetailView {
  scope: "user" | "department" | "tenant";
  window: "session" | "weekly";
  limit: number;
  used: number;
  remaining: number;
  resetsAt: string;
  departmentName?: string;
}

export interface UserQuotaSnapshotView {
  sessionWindowHours: number;
  timezone: string;
  session: QuotaWindowStateView;
  weekly: QuotaWindowStateView;
  department: DepartmentQuotaSummaryView | null;
  tenant: { session: QuotaWindowStateView; weekly: QuotaWindowStateView } | null;
  blocked: boolean;
  blockedBy: QuotaExceededDetailView | null;
}

/** Parses an optional non-negative integer input (`""` -> `null`, invalid -> `NaN`). */
export function parseOptionalUnits(raw: string): number | null {
  const s = raw.trim().replace(/\s+/g, "");
  if (!s) return null;
  if (!/^\d+$/.test(s)) return Number.NaN;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= 0 ? n : Number.NaN;
}

export function formatUnits(n: number | null, locale: string): string {
  if (n === null) return "—";
  return n.toLocaleString(locale);
}

export function formatResetTime(iso: string | null, locale: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function QuotaProgressRow({
  label,
  state,
  testId,
}: {
  label: string;
  state: QuotaWindowStateView;
  testId?: string;
}) {
  const { t, locale } = useI18n();
  const pct = state.percent ?? 0;
  const resetStr = formatResetTime(state.resetsAt, locale);
  const tone = state.exhausted ? "bad" : pct >= 80 ? "warn" : "ok";

  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {state.effectiveLimit !== null ? (
            <>
              <span className="font-mono text-foreground">
                {formatUnits(state.used, locale)} / {formatUnits(state.effectiveLimit, locale)}
              </span>
              {state.bonus > 0 ? (
                <Badge tone="ok">{t("бонус +{n}", { n: formatUnits(state.bonus, locale) })}</Badge>
              ) : null}
              {state.exhausted ? <Badge tone="bad">{t("Исчерпана")}</Badge> : null}
            </>
          ) : (
            <span>
              {t("Без ограничений")}
              {state.used > 0 ? ` (${formatUnits(state.used, locale)})` : ""}
            </span>
          )}
        </span>
      </div>
      {state.effectiveLimit !== null ? (
        <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className={cn(
              "h-full rounded-full transition-all duration-300",
              tone === "bad" && "bg-destructive",
              tone === "warn" && "bg-amber-400",
              tone === "ok" && "bg-emerald-400",
            )}
            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
          />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {resetStr
          ? t("Сброс: {time}", { time: resetStr })
          : state.window === "session"
            ? t("Сессия начнётся с первого запроса")
            : null}
      </p>
    </div>
  );
}

/** Modal dialog for granting one-off bonus weighted token units to a user or department window. */
export function BonusDialog({
  title,
  object,
  onConfirm,
  onClose,
}: {
  title: string;
  object: string;
  onConfirm: (window: "session" | "weekly", units: number, reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [windowKind, setWindowKind] = useState<"session" | "weekly">("session");
  const [unitsStr, setUnitsStr] = useState("1000000");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const units = parseOptionalUnits(unitsStr);
  const valid = units !== null && !Number.isNaN(units) && units > 0 && reason.trim().length > 0;

  const submit = async () => {
    if (!valid || units === null) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(windowKind, units, reason.trim());
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось выполнить действие"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="anim-fade fixed inset-0 z-50 grid place-items-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-testid="bonus-dialog"
        onClick={(e) => e.stopPropagation()}
        className="anim-scale w-full max-w-md space-y-5 rounded-3xl border border-input bg-card p-6"
      >
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-1 text-sm font-medium">{object}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("Бонус действует только до конца выбранного окна и не переносится.")}</p>
        </div>
        <div className="space-y-3">
          <div>
            <p className="mb-1.5 text-xs text-muted-foreground">{t("Окно квоты")}</p>
            <Pills
              value={windowKind}
              onChange={(v) => v && setWindowKind(v)}
              testId="bonus-window"
              options={[
                { value: "session", label: t("Сессионное окно") },
                { value: "weekly", label: t("Недельный лимит") },
              ]}
            />
          </div>
          <Field
            label={t("Количество взвешенных единиц")}
            value={unitsStr}
            onChange={setUnitsStr}
            testId="bonus-units"
            invalid={unitsStr !== "" && (units === null || Number.isNaN(units) || units <= 0) ? t("Введите целое число больше 0") : null}
          />
          <Field label={t("Основание (попадёт в журнал)")} value={reason} onChange={setReason} testId="bonus-reason" autoFocus />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive" data-testid="bonus-error">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("Отмена")}
          </Button>
          <Button disabled={!valid || busy} onClick={() => void submit()} data-testid="bonus-ok">
            {t("Выдать бонус")}
          </Button>
        </div>
      </div>
    </div>
  );
}
