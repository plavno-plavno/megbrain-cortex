"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, PlugZap, RefreshCw } from "lucide-react";
import { api, ApiError, fmt } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Area, Badge, Card, Field, List, Notice, Pills, Row, Toggle } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { useT, type T } from "@/lib/i18n";

type RunStatus = "running" | "ok" | "partial" | "aborted" | "failed";
interface Run {
  id: number;
  /** `schedule` or manual trigger actor (`user:{id}`). */
  trigger: string;
  status: RunStatus;
  reason: string | null;
  confirmed: boolean;
  counts: Partial<
    Record<"found" | "created" | "linked" | "updated" | "moved" | "disabled" | "enabled" | "withoutDepartment" | "departmentsCreated" | "departmentsUpdated" | "departmentsArchived" | "departmentsRestored" | "pendingDisable", number>
  >;
  errors: { dn: string; displayDn?: string; code: string; message: string }[];
  startedAt: string;
  finishedAt: string | null;
}
interface Settings {
  enabled: boolean;
  url: string;
  startTls: boolean;
  tlsCaPem: string | null;
  bindDn: string;
  baseDn: string;
  userFilter: string;
  departmentSource: "ou" | "attribute";
  departmentAttribute: string;
  intervalMinutes: number;
  loginEnabled: boolean;
  disableThreshold: number;
  hasPassword: boolean;
  lastRun: Run | null;
}
interface Probe {
  users: number;
  departments: number;
  withoutDepartment: number;
  samples: { name: string; email: string | null; department: string | null }[];
}

const STATUS: Record<RunStatus, { label: string; tone: "ok" | "bad" | "warn" | "muted" }> = {
  running: { label: "идёт", tone: "muted" },
  ok: { label: "успешно", tone: "ok" },
  partial: { label: "с ошибками", tone: "warn" },
  aborted: { label: "остановлена", tone: "warn" },
  failed: { label: "сбой", tone: "bad" },
};
const REASONS: Record<string, string> = {
  directory_empty: "Каталог не вернул ни одного пользователя — проверьте корень поиска и фильтр. Ничего не изменено.",
  directory_mass_disable: "Синхронизация отключила бы слишком многих. Ничего не изменено.",
};
const ROW_ERRORS: Record<string, string> = {
  no_email: "нет e-mail",
  duplicate_email: "e-mail повторяется в каталоге",
  email_taken: "e-mail занят другим пользователем каталога",
};

/** Run summary line: non-zero counts only. */
function summary(t: T, c: Run["counts"]) {
  const parts: [number | undefined, string][] = [
    [c.found, "найдено: {n}"],
    [c.created, "создано: {n}"],
    [c.linked, "привязано: {n}"],
    [c.updated, "обновлено: {n}"],
    [c.moved, "переведено: {n}"],
    [c.disabled, "отключено: {n}"],
    [c.enabled, "включено: {n}"],
    [c.withoutDepartment, "без департамента: {n}"],
    [c.departmentsCreated, "новых департаментов: {n}"],
    [c.departmentsArchived, "департаментов в архив: {n}"],
  ];
  return parts
    .filter(([n]) => n)
    .map(([n, s]) => t(s, { n: n! }))
    .join(" · ");
}

/** System Settings → Active Directory (directory-sync): connection, verification, synchronization, history. */
export function DirectorySection({ can }: { can: Can }) {
  const t = useT();
  const s = useOne<Settings>("/admin/directory");
  const runs = useOne<{ data: Run[] }>("/admin/directory/runs");
  const edit = can("admin:settings:edit");
  const [form, setForm] = useState<Omit<Settings, "hasPassword" | "lastRun"> | null>(null);
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | "sync" | null>(null);
  const [probe, setProbe] = useState<Probe | { error: string } | null>(null);
  const [report, setReport] = useState<Run | null>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  useEffect(() => {
    if (s.data && !form) {
      const { enabled, url, startTls, tlsCaPem, bindDn, baseDn, userFilter, departmentSource, departmentAttribute, intervalMinutes, loginEnabled, disableThreshold, lastRun } = s.data;
      setForm({ enabled, url, startTls, tlsCaPem, bindDn, baseDn, userFilter, departmentSource, departmentAttribute, intervalMinutes, loginEnabled, disableThreshold });
      setReport((r) => r ?? lastRun);
    }
  }, [s.data, form]);

  const fail = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : t(fallback));
  const set = <K extends keyof NonNullable<typeof form>>(k: K, v: NonNullable<typeof form>[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = async () => {
    if (!form) return;
    setBusy("save");
    setMsg(null);
    try {
      await api("/admin/directory", { method: "PUT", body: { ...form, ...(password ? { password } : {}) } });
      setPassword("");
      await s.reload();
      setMsg({ tone: "ok", text: t("Настройки сохранены.") });
    } catch (e) {
      setMsg({ tone: "bad", text: fail(e, "Не удалось сохранить") });
    } finally {
      setBusy(null);
    }
  };
  const test = async () => {
    setBusy("test");
    setProbe(null);
    try {
      setProbe(await api<Probe>("/admin/directory/test", { method: "POST", body: {} }));
    } catch (e) {
      setProbe({ error: fail(e, "Не удалось подключиться") });
    } finally {
      setBusy(null);
    }
  };
  /** Background launch (202) and polling the report by ID while in progress. */
  const sync = async (confirm = false) => {
    setBusy("sync");
    setMsg(null);
    try {
      let run = await api<Run>("/admin/directory/sync", { method: "POST", body: { confirm } });
      setReport(run);
      while (run.status === "running" && alive.current) {
        await new Promise((r) => setTimeout(r, 1000));
        run = await api<Run>(`/admin/directory/runs/${run.id}`);
        setReport(run);
      }
      await Promise.all([runs.reload(), s.reload()]);
    } catch (e) {
      setMsg({ tone: "bad", text: fail(e, "Не удалось запустить синхронизацию") });
    } finally {
      setBusy(null);
    }
  };

  const d = s.data;
  return (
    <Page testId="directory" title={t("Active Directory")} lead={t("Сотрудники и департаменты из каталога организации. Пароль учётной записи хранится в vault и в консоль не возвращается.")}>
      {msg ? (
        <Notice tone={msg.tone} testId="directory-msg">
          {msg.text}
        </Notice>
      ) : null}
      {s.error ? <Notice tone="bad">{s.error}</Notice> : null}
      {d && form ? (
        <>
          <Card>
            <div className="flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t("Синхронизация с Active Directory")}</p>
                <p className="text-xs text-muted-foreground">{form.enabled ? t("Включена: сотрудники и департаменты обновляются по расписанию и по кнопке.") : t("Выключена: каталог не читается.")}</p>
              </div>
              <Toggle checked={form.enabled} onChange={(v) => set("enabled", v)} testId="directory-enabled" disabled={!edit} />
            </div>
          </Card>

          <Card title={t("Подключение")} testId="directory-connection">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("Адрес контроллера домена")} value={form.url} onChange={(v) => set("url", v)} testId="directory-url" hint={t("ldaps://dc.corp.local или ldap:// со StartTLS")} />
              <div className="flex items-center gap-3 pt-4">
                <Toggle checked={form.startTls} onChange={(v) => set("startTls", v)} testId="directory-starttls" disabled={!edit} />
                <span className="text-sm">{t("StartTLS для ldap://")}</span>
              </div>
              <Field label={t("Учётная запись для чтения (DN)")} value={form.bindDn} onChange={(v) => set("bindDn", v)} testId="directory-bind-dn" hint={t("Например, CN=svc-meridian0,OU=Service,DC=corp,DC=local")} />
              <Field
                label={d.hasPassword ? t("Новый пароль") : t("Пароль")}
                type="password"
                value={password}
                onChange={setPassword}
                testId="directory-password"
                hint={d.hasPassword ? t("Пароль сохранён в vault. Оставьте пустым, чтобы не менять.") : t("Хранится в vault, в консоль не возвращается")}
              />
              <Field label={t("Корень поиска (base DN)")} value={form.baseDn} onChange={(v) => set("baseDn", v)} testId="directory-base-dn" hint={t("Например, DC=corp,DC=local")} />
              <Field label={t("Фильтр пользователей")} value={form.userFilter} onChange={(v) => set("userFilter", v)} testId="directory-filter" />
            </div>
            <div className="mt-4">
              <p className="mb-1.5 text-xs text-muted-foreground">{t("Сертификат УЦ контроллера домена (PEM)")}</p>
              <Area value={form.tlsCaPem ?? ""} onChange={(v) => set("tlsCaPem", v.trim() ? v : null)} testId="directory-ca" rows={4} mono placeholder="-----BEGIN CERTIFICATE-----" />
              <p className="mt-1 text-xs text-muted-foreground">{t("Нужен, если сертификат выпущен внутренним УЦ организации. Пусто — системные корневые сертификаты.")}</p>
            </div>
          </Card>

          <Card title={t("Департаменты и вход")} testId="directory-mapping">
            <div className="space-y-5">
              <div>
                <p className="mb-2 text-xs text-muted-foreground">{t("Откуда брать департамент сотрудника")}</p>
                <Pills
                  value={form.departmentSource}
                  onChange={(v) => v && set("departmentSource", v)}
                  testId="directory-source"
                  disabled={!edit}
                  options={[
                    { value: "ou", label: t("подразделения (OU) — дерево") },
                    { value: "attribute", label: t("атрибут — плоский список") },
                  ]}
                />
              </div>
              {form.departmentSource === "attribute" ? (
                <Field label={t("Атрибут департамента")} value={form.departmentAttribute} onChange={(v) => set("departmentAttribute", v)} testId="directory-attribute" hint={t("Обычно department")} />
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t("Интервал синхронизации, минут")}
                  value={String(form.intervalMinutes)}
                  onChange={(v) => set("intervalMinutes", Number(v.replace(/\D/g, "")) || 0)}
                  testId="directory-interval"
                  hint={t("0 — только по кнопке")}
                />
                <Field
                  label={t("Порог массового отключения, %")}
                  value={String(Math.round(form.disableThreshold * 100))}
                  onChange={(v) => set("disableThreshold", Math.min(100, Number(v.replace(/\D/g, "")) || 0) / 100)}
                  testId="directory-threshold"
                  hint={t("Если отключить нужно больше — запуск останавливается и ждёт подтверждения")}
                />
              </div>
              <div className="flex items-center gap-4">
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{t("Вход паролем Active Directory")}</p>
                  <p className="text-xs text-muted-foreground">{t("Сотрудники входят по e-mail или логину домена и паролю AD. Пароли не сохраняются.")}</p>
                </div>
                <Toggle checked={form.loginEnabled} onChange={(v) => set("loginEnabled", v)} testId="directory-login" disabled={!edit} />
              </div>
            </div>
          </Card>

          <div className="flex flex-wrap items-center gap-3">
            {edit ? (
              <Button onClick={() => void save()} disabled={busy !== null} data-testid="directory-save">
                {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {t("Сохранить")}
              </Button>
            ) : null}
            {edit ? (
              <Button variant="outline" onClick={() => void test()} disabled={busy !== null || !d.url} data-testid="directory-test">
                {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} {t("Проверить подключение")}
              </Button>
            ) : null}
            {edit ? (
              <Button variant="outline" onClick={() => void sync()} disabled={busy !== null || !d.enabled} data-testid="directory-sync">
                {busy === "sync" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} {t("Синхронизировать сейчас")}
              </Button>
            ) : null}
            {edit && !d.enabled ? <span className="text-xs text-muted-foreground">{t("Синхронизация запускается после включения и сохранения.")}</span> : null}
          </div>

          {probe ? <ProbeCard probe={probe} /> : null}
          {report ? <ReportCard run={report} canConfirm={edit && busy === null} onConfirm={() => void sync(true)} /> : null}

          <section className="flex flex-col gap-3">
            <p className="text-sm font-medium">{t("История запусков")}</p>
            <List testId="directory-runs" empty={t("Запусков ещё не было.")}>
              {(runs.data?.data ?? []).map((r) => (
                <Row key={r.id} testId="directory-run" onClick={() => setReport(r)}>
                  <div className="row-title min-w-0 flex-1">
                    <p className="truncate text-sm">
                      {fmt(r.startedAt)} · {r.trigger === "schedule" ? t("по расписанию") : t("вручную")}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{summary(t, r.counts) || "—"}</p>
                  </div>
                  <Badge tone={STATUS[r.status].tone}>{t(STATUS[r.status].label)}</Badge>
                </Row>
              ))}
            </List>
          </section>
        </>
      ) : null}
    </Page>
  );
}

function ProbeCard({ probe }: { probe: Probe | { error: string } }) {
  const t = useT();
  if ("error" in probe)
    return (
      <Notice tone="bad" testId="directory-probe">
        {probe.error}
      </Notice>
    );
  return (
    <Card title={t("Подключение работает")} testId="directory-probe">
      <p className="mb-3 text-sm" data-testid="directory-probe-counts">
        {t("Пользователей: {users}, департаментов: {departments}, без департамента: {none}.", { users: probe.users, departments: probe.departments, none: probe.withoutDepartment })}
      </p>
      {probe.samples.length ? (
        <List testId="directory-samples">
          {probe.samples.map((x, i) => (
            <Row key={i} testId="directory-sample">
              <div className="row-title min-w-0 flex-1">
                <p className="truncate text-sm">{x.name || x.email || "—"}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {x.email ?? t("нет e-mail")} · {x.department ?? t("без департамента")}
                </p>
              </div>
            </Row>
          ))}
        </List>
      ) : null}
      <p className="mt-3 text-xs text-muted-foreground">{t("Это проверка: в cortex ничего не изменено.")}</p>
    </Card>
  );
}

function ReportCard({ run, canConfirm, onConfirm }: { run: Run; canConfirm: boolean; onConfirm: () => void }) {
  const t = useT();
  const st = STATUS[run.status];
  const mass = run.status === "aborted" && run.reason === "directory_mass_disable";
  return (
    <Card
      title={t("Отчёт синхронизации")}
      testId="directory-report"
      actions={
        <Badge tone={st.tone} testId="directory-report-status">
          {run.status === "running" ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
          {t(st.label)}
        </Badge>
      }
    >
      <p className="text-xs text-muted-foreground">
        {fmt(run.startedAt)} · {run.trigger === "schedule" ? t("по расписанию") : t("вручную")}
        {run.confirmed ? ` · ${t("отключение подтверждено")}` : ""}
      </p>
      <p className="mt-2 text-sm" data-testid="directory-report-counts">
        {summary(t, run.counts) || (run.status === "running" ? t("Читаем каталог…") : t("Изменений нет."))}
      </p>
      {run.reason ? (
        <p className={cn("mt-2 text-sm", run.status === "failed" ? "text-destructive" : "text-amber-200")} data-testid="directory-report-reason">
          {REASONS[run.reason] ? t(REASONS[run.reason]) : run.reason}
        </p>
      ) : null}
      {mass ? (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-amber-300/30 px-4 py-3" data-testid="directory-mass">
          <p className="flex-1 text-sm">{t("Будут отключены сотрудников: {n}. Их сессии и устройства перестанут работать. Продолжить?", { n: run.counts.pendingDisable ?? 0 })}</p>
          <Button variant="destructive" disabled={!canConfirm} onClick={onConfirm} data-testid="directory-confirm">
            {t("Подтвердить и отключить")}
          </Button>
        </div>
      ) : null}
      {run.errors.length ? (
        <div className="mt-3">
          <p className="mb-2 text-xs text-muted-foreground">{t("Не обработано записей: {n}", { n: run.errors.length })}</p>
          <List testId="directory-report-errors">
            {run.errors.slice(0, 50).map((e, i) => (
              <Row key={i}>
                <div className="row-title min-w-0 flex-1">
                  <p className="truncate font-mono text-xs" title={e.dn}>{e.displayDn ?? e.dn}</p>
                  <p className="truncate text-xs text-muted-foreground">{ROW_ERRORS[e.code] ? t(ROW_ERRORS[e.code]) : e.message}</p>
                </div>
              </Row>
            ))}
          </List>
        </div>
      ) : null}
    </Card>
  );
}
