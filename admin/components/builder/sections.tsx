"use client";

import { Fragment, useState, type ReactNode } from "react";
import { Controller, useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { ArrowDown, ArrowUp, CalendarClock, ChevronRight, Lock, Mail, Plus, Trash2 } from "lucide-react";
import { Area, Badge, Card, Field, List, Notice, Pills, Row } from "@/components/ui/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Pager } from "@/components/pager";
import { RunTraceView } from "@/components/sections/run-trace";
import { formatDuration, formatTokens, runStatusMeta, type AgentRunView } from "@/lib/observability";
import { useList } from "@/lib/use-list";
import { POLICIES, POLICY_LABEL, RISK_LABEL, RISKS, shortName, type BuilderForm, type Policy, type Risk } from "@/lib/builder/model";
import { fmt, type Page as PageOf } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useI18n, useT, type T } from "@/lib/i18n";
import { Choice, Combo, Label, Later } from "./controls";
import { InstructionsEditor, type MentionTool } from "./instructions-editor";
import { useBuilder } from "./context";
import type { SectionKey } from "@/lib/builder/diff";

const riskTone = (r: Risk | null) => (r === "read" ? "muted" : r === "write" ? "warn" : r ? "bad" : "bad") as "muted" | "warn" | "bad";

export function RiskBadge({ risk }: { risk: Risk | null }) {
  const t = useT();
  return (
    <Badge tone={riskTone(risk)} testId="tool-risk">
      {risk ? t(RISK_LABEL[risk]) : t("без класса")}
    </Badge>
  );
}

/** Field-level error (builder concept 4: error shown next to the field). */
function useErr() {
  const t = useT();
  return (e: { message?: string } | undefined) => (e?.message ? t(e.message) : null);
}

/** Translated string with `{key}` placeholders replaced by markup elements. */
function rich(text: string, nodes: Record<string, ReactNode>) {
  return text.split(/(\{\w+\})/g).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return m && m[1] in nodes ? <Fragment key={i}>{nodes[m[1]]}</Fragment> : part;
  });
}

export function Basics() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly, idLocked, mock } = useBuilder();
  const t = useT();
  const err = useErr();
  const e = formState.errors;
  return (
    <div className="space-y-6" data-testid="section-basics">
      <div className="grid gap-6 sm:grid-cols-2">
        <Controller control={control} name="title" render={({ field }) => <Field label={t("Название")} value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-title" invalid={err(e.title)} />} />
        <div className="relative">
          <Controller
            control={control}
            name="id"
            render={({ field }) => (
              <Field
                label={t("Идентификатор")}
                value={field.value}
                onChange={readOnly || idLocked ? () => {} : field.onChange}
                testId="f-id"
                invalid={err(e.id)}
                hint={idLocked ? t("Не меняется после первой публикации") : t("Предложен из названия, латиницей")}
              />
            )}
          />
          {idLocked ? <Lock className="absolute top-4 right-0 h-3.5 w-3.5 text-muted-foreground" /> : null}
        </div>
      </div>
      <div>
        <Label hint={t("Видит сотрудник в каталоге агентов.")}>{t("Описание")}</Label>
        <Controller control={control} name="description" render={({ field }) => <Area value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-description" rows={3} />} />
      </div>
      <div className="grid gap-6 sm:grid-cols-2">
        <Controller control={control} name="owner" render={({ field }) => <Field label={t("Ответственный владелец")} value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-owner" invalid={err(e.owner)} />} />
        {mock ? (
          <div>
            <Label hint={<Later>{t("следующий этап")}</Later>}>{t("Видимость")}</Label>
            <Pills
              value={mock.visibility}
              onChange={() => {}}
              testId="f-visibility"
              options={[
                { value: "personal", label: t("личный") },
                { value: "department", label: t("подразделение") },
                { value: "company", label: t("компания") },
              ]}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Triggers (concept 5.2) — mockup only: triggers are not in the spec yet. */
export function Launch() {
  const { mock } = useBuilder();
  const t = useT();
  if (!mock) return null;
  return (
    <div className="space-y-6" data-testid="section-launch">
      <div className="flex items-center gap-3">
        <p className="flex-1 text-sm text-muted-foreground">{t("Как агент начинает работу. У каждого запуска своя задача — первое сообщение агенту.")}</p>
        <Later>{t("следующий этап")}</Later>
        <Button variant="outline" disabled>
          <Plus className="h-4 w-4" /> {t("Добавить")}
        </Button>
      </div>
      <List testId="triggers">
        {mock.triggers.map((tr, i) => (
          <li key={i} className="space-y-2 border-b border-border px-5 py-4 last:border-b-0" data-testid="trigger">
            <p className="flex items-center gap-2 text-sm font-medium">
              {tr.kind === "mail" ? <Mail className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />}
              {tr.kind === "mail" ? t("По письму") : t("По расписанию")}
            </p>
            {tr.kind === "mail" ? (
              <p className="text-xs text-muted-foreground">
                {rich(t("Ящик {mailbox} · от {from} · тема содержит «{subject}» · вложения {attachments}"), {
                  mailbox: <span className="text-foreground">{tr.mailbox}</span>,
                  from: <span className="font-mono text-foreground">{tr.from}</span>,
                  subject: tr.subjectContains,
                  attachments: tr.attachments.join(", "),
                })}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {tr.human} ({tr.timezone}) · <span className="font-mono">{tr.cron}</span>
              </p>
            )}
            <p className="text-sm">«{tr.task}»</p>
            <p className="text-xs text-muted-foreground">{tr.kind === "mail" ? t("Одно письмо обрабатывается один раз.") : t("Один запуск на дату.")}</p>
          </li>
        ))}
      </List>
      <p className="text-sm text-muted-foreground">
        {rich(t("Работает от учётной записи {account} (служебная роль «{role}»). Итоги и ошибки получает владелец."), {
          account: <span className="font-mono text-foreground">{mock.runAs.account}</span>,
          role: mock.runAs.role,
        })}
      </p>
    </div>
  );
}

export function useMentionTools(): MentionTool[] {
  const { catalog } = useBuilder();
  const tools = useWatch<BuilderForm, "tools">({ name: "tools" });
  const on = new Set(tools.map((t) => t.key));
  return catalog.flatMap((g) => g.tools.map((t) => ({ name: shortName(t.key), risk: t.risk, connected: Boolean(t.locked) || on.has(t.key), group: g.title })));
}

export function Instructions() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly } = useBuilder();
  const mentionTools = useMentionTools();
  const skills = useFieldArray({ control, name: "skills" });
  const t = useT();
  const err = useErr();
  const e = formState.errors;
  return (
    <div className="space-y-6" data-testid="section-instructions">
      <div>
        <Label hint={t("Правила безопасности пишутся в «Согласованиях»: инструкции модель может не выполнить, политику runtime выполнит всегда.")}>{t("Инструкции")}</Label>
        <Controller control={control} name="instructions" render={({ field }) => <InstructionsEditor value={field.value} onChange={field.onChange} readOnly={readOnly} tools={mentionTools} testId="f-instructions" />} />
        {e.instructions ? <p className="mt-1 text-xs text-destructive">{err(e.instructions)}</p> : null}
      </div>
      <div className="space-y-3">
        <div className="flex items-center">
          <div className="flex-1">
            <Label hint={t("Отдельные документы, которые агент подгружает по необходимости.")}>{t("Навыки")}</Label>
          </div>
          {readOnly ? null : (
            <Button variant="outline" onClick={() => skills.append({ name: `skill-${skills.fields.length + 1}`, description: "", text: "" })} data-testid="skill-add">
              <Plus className="h-4 w-4" /> {t("Навык")}
            </Button>
          )}
        </div>
        {skills.fields.map((s, i) => (
          <Card key={s.id} testId="skill">
            <div className="mb-3 grid gap-4 sm:grid-cols-[14rem_1fr_auto]">
              <Controller
                control={control}
                name={`skills.${i}.name`}
                render={({ field }) => <Field label={t("Имя")} value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="skill-name" invalid={err(e.skills?.[i]?.name)} />}
              />
              <Controller
                control={control}
                name={`skills.${i}.description`}
                render={({ field }) => <Field label={t("Когда нужен")} value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="skill-description" invalid={err(e.skills?.[i]?.description)} />}
              />
              {readOnly ? null : (
                <button type="button" onClick={() => skills.remove(i)} aria-label={t("Удалить навык")} className="self-end p-2 text-muted-foreground hover:text-destructive">
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
            <Controller
              control={control}
              name={`skills.${i}.text`}
              render={({ field }) => <InstructionsEditor value={field.value} onChange={field.onChange} readOnly={readOnly} tools={mentionTools} testId="skill-text" minHeight="160px" />}
            />
          </Card>
        ))}
      </div>
    </div>
  );
}

export function Model() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { models, readOnly } = useBuilder();
  const t = useT();
  const err = useErr();
  return (
    <div className="space-y-6" data-testid="section-model">
      <div>
        <Label hint={t("Только модели, разрешённые вашей роли.")}>{t("Модель")}</Label>
        <Controller
          control={control}
          name="model"
          render={({ field }) => (
            <Combo
              value={[`${field.value.provider}/${field.value.id}`]}
              onChange={([v]) => {
                const m = models.find((x) => `${x.provider}/${x.id}` === v);
                if (m) field.onChange({ ...field.value, provider: m.provider, id: m.id });
              }}
              options={models.map((m) => ({ value: `${m.provider}/${m.id}`, label: m.label, hint: m.hint ? t(m.hint) : m.hint }))}
              placeholder={t("Выберите модель")}
              testId="f-model"
              disabled={readOnly}
            />
          )}
        />
        {formState.errors.model?.id ? <p className="mt-1 text-xs text-destructive">{err(formState.errors.model.id)}</p> : null}
      </div>
      <div>
        <Label hint={t("Глубже — точнее и дороже.")}>{t("Уровень рассуждения")}</Label>
        <Controller
          control={control}
          name="model.reasoning"
          render={({ field }) => (
            <Pills
              value={field.value ?? ""}
              onChange={(v) => !readOnly && field.onChange(v || undefined)}
              testId="f-reasoning"
              options={[
                { value: "", label: t("по умолчанию") },
                { value: "none", label: t("нет") },
                { value: "low", label: t("низкий") },
                { value: "medium", label: t("средний") },
                { value: "high", label: t("высокий") },
              ]}
            />
          )}
        />
      </div>
    </div>
  );
}

export function Tools() {
  const { control, setValue } = useFormContext<BuilderForm>();
  const { catalog, readOnly, mock } = useBuilder();
  const t = useT();
  const policyOptions = POLICIES.map((p) => ({ value: p, label: t(POLICY_LABEL[p]) }));
  const tools = useWatch({ control, name: "tools" });
  const toggle = (key: string, on: boolean) => setValue("tools", on ? [...tools, { key, approval: "never" }] : tools.filter((t) => t.key !== key), { shouldDirty: true, shouldValidate: true });
  // Enable entire group (connection or built-in) at once: only tools with a risk class are enabled, default policy is "no approval".
  const toggleGroup = (keys: string[], on: boolean) => {
    const rest = tools.filter((x) => !keys.includes(x.key));
    setValue("tools", on ? [...rest, ...keys.map((key) => tools.find((x) => x.key === key) ?? { key, approval: "never" as Policy })] : rest, { shouldDirty: true, shouldValidate: true });
  };
  const setPolicy = (key: string, approval: Policy) =>
    setValue(
      "tools",
      tools.map((t) => (t.key === key ? { ...t, approval } : t)),
      { shouldDirty: true, shouldValidate: true },
    );
  return (
    <div className="space-y-6" data-testid="section-tools">
      <p className="text-sm text-muted-foreground">
        {t("Только одобренные подключения и встроенные инструменты. Класс риска задаёт администратор в карточке подключения. Новые инструменты подключения попадают в агента только новой версией.")}
      </p>
      {catalog.map((g) => {
        const usable = g.tools.filter((x) => x.risk && !x.locked).map((x) => x.key);
        const on = usable.filter((k) => tools.some((x) => x.key === k)).length;
        return (
          <div key={g.ref} data-testid="tool-group">
            <div className="mb-2 flex items-center gap-3 ps-5">
              <Checkbox
                checked={usable.length > 0 && on === usable.length}
                indeterminate={on > 0 && on < usable.length}
                onChange={(v) => !readOnly && toggleGroup(usable, v)}
                disabled={readOnly || usable.length === 0}
                testId={`tool-group-${g.ref}`}
                label={t("Все инструменты: {group}", { group: g.title })}
              />
              <p className="text-sm font-medium">
                {g.title}
                {g.subtitle ? <span className="text-muted-foreground"> · {g.subtitle}</span> : null}
              </p>
              <span className="ms-auto text-xs text-muted-foreground">{t("{on} из {total}", { on, total: usable.length })}</span>
            </div>
            <List>
              {g.tools.map((tool) => {
                if (tool.locked) {
                  return (
                    <Row key={tool.key} testId="tool-row">
                      <Checkbox checked disabled onChange={() => {}} testId={`tool-${shortName(tool.key)}`} />
                      <div className="min-w-0 flex-1">
                        <p className="font-mono text-sm">{shortName(tool.key)}</p>
                        {tool.note ? <p className="truncate text-xs text-muted-foreground">{tool.note}</p> : null}
                      </div>
                      <Badge testId="tool-platform-badge">
                        <Lock className="mr-1 inline h-3 w-3" />
                        {t("Предоставлен платформой")}
                      </Badge>
                      <RiskBadge risk={tool.risk} />
                      <span className="w-52 text-xs text-muted-foreground">{t("без согласования")}</span>
                    </Row>
                  );
                }
                const sel = tools.find((x) => x.key === tool.key);
                const constraint = mock?.constraints.find((c) => c.tool === tool.key);
                return (
                  <Row key={tool.key} testId="tool-row" className={cn(!sel && "opacity-70")}>
                    <Checkbox checked={!!sel} onChange={(v) => !readOnly && tool.risk && toggle(tool.key, v)} disabled={readOnly || !tool.risk} testId={`tool-${shortName(tool.key)}`} />
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-sm">{shortName(tool.key)}</p>
                      {tool.note || constraint ? (
                        <p className="truncate text-xs text-muted-foreground">
                          {tool.note}
                          {tool.note && constraint ? " · " : ""}
                          {constraint ? t("получатели: только {values}", { values: constraint.values.join(", ") }) : ""}
                        </p>
                      ) : null}
                    </div>
                    <RiskBadge risk={tool.risk} />
                    {sel ? <Choice value={sel.approval} options={policyOptions} onChange={(v) => setPolicy(tool.key, v)} testId="tool-policy" disabled={readOnly} className="w-52 justify-between" /> : <span className="w-52" />}
                  </Row>
                );
              })}
            </List>
          </div>
        );
      })}
      <Capabilities />
    </div>
  );
}

/**
 * Main agent capabilities (builder concept 5.5): observations and the "Agents" group — which agents it can invoke.
 * Active when acting as an employee's main agent; the list is checked by runtime on every run.
 */
function Capabilities() {
  const { control, setValue } = useFormContext<BuilderForm>();
  const { agents = [], readOnly } = useBuilder();
  const t = useT();
  const caps = useWatch({ control, name: "capabilities" });
  const self = useWatch({ control, name: "id" });
  const list = agents.filter((a) => a.id !== self);
  const runs = caps?.canRunAgents ?? [];
  // Agents in the spec that are missing from the catalog (stopped or deleted) remain visible so they can be removed.
  const missing = runs.filter((id) => !list.some((a) => a.id === id));
  const setRuns = (next: string[]) => setValue("capabilities.canRunAgents", next, { shouldDirty: true, shouldValidate: true });
  const toggle = (id: string, on: boolean) => setRuns(on ? [...runs, id] : runs.filter((x) => x !== id));
  const usable = list.map((a) => a.id);
  const on = usable.filter((id) => runs.includes(id)).length;
  return (
    <>
      <div data-testid="tool-group-capabilities">
        <p className="mb-2 ps-5 text-sm font-medium">{t("Возможности")}</p>
        <List>
          <Row testId="cap-watch">
            <Checkbox checked={!!caps?.canCreateWatch} onChange={(v) => !readOnly && setValue("capabilities.canCreateWatch", v, { shouldDirty: true, shouldValidate: true })} disabled={readOnly} testId="cap-watch-toggle" />
            <div className="min-w-0 flex-1">
              <p className="text-sm">{t("Создаёт наблюдения")}</p>
              <p className="truncate text-xs text-muted-foreground">{t("Следит за страницами по просьбе сотрудника; каждое наблюдение сотрудник подтверждает.")}</p>
            </div>
            <RiskBadge risk="write" />
          </Row>
        </List>
      </div>
      <div data-testid="tool-group-agents">
        <div className="mb-2 flex items-center gap-3 ps-5">
          <Checkbox
            checked={usable.length > 0 && on === usable.length}
            indeterminate={on > 0 && on < usable.length}
            onChange={(v) => !readOnly && setRuns(v ? [...missing, ...usable] : missing)}
            disabled={readOnly || usable.length === 0}
            testId="tool-group-agents-all"
            label={t("Все агенты")}
          />
          <p className="text-sm font-medium">
            {t("Агенты")}
            <span className="text-muted-foreground"> · {t("кого этот агент запускает по просьбе сотрудника")}</span>
          </p>
          <span className="ms-auto text-xs text-muted-foreground">{t("{on} из {total}", { on, total: usable.length })}</span>
        </div>
        {list.length === 0 && missing.length === 0 ? (
          <p className="ps-5 text-sm text-muted-foreground" data-testid="agents-empty">
            {t("Других опубликованных агентов пока нет.")}
          </p>
        ) : (
          <List>
            {list.map((a) => {
              const sel = runs.includes(a.id);
              return (
                <Row key={a.id} testId="agent-row" className={cn(!sel && "opacity-70")}>
                  <Checkbox checked={sel} onChange={(v) => !readOnly && toggle(a.id, v)} disabled={readOnly} testId={`agent-${a.id}`} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      {a.title} <span className="font-mono text-xs text-muted-foreground">{a.id}</span>
                    </p>
                    {a.description ? <p className="truncate text-xs text-muted-foreground">{a.description}</p> : null}
                  </div>
                </Row>
              );
            })}
            {missing.map((id) => (
              <Row key={id} testId="agent-row">
                <Checkbox checked onChange={(v) => !readOnly && toggle(id, v)} disabled={readOnly} testId={`agent-${id}`} />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-sm">{id}</p>
                  <p className="truncate text-xs text-muted-foreground">{t("Агент недоступен: остановлен или не опубликован")}</p>
                </div>
              </Row>
            ))}
          </List>
        )}
      </div>
    </>
  );
}

export function Approvals() {
  const { mock, riskOf } = useBuilder();
  const t = useT();
  const tools = useWatch<BuilderForm, "tools">({ name: "tools" });
  const custom = tools.filter((t) => t.approval !== "never");
  return (
    <div className="space-y-6" data-testid="section-approvals">
      <div>
        <Label hint={t("Политика инструмента задаётся в разделе «Инструменты». Здесь — сводка.")}>{t("Согласования по инструментам")}</Label>
        <List empty={t("Все инструменты выполняются без согласования.")}>
          {custom.map((tool) => (
            <Row key={tool.key}>
              <span className="flex-1 font-mono text-sm">{shortName(tool.key)}</span>
              <RiskBadge risk={riskOf(tool.key)} />
              <span className="w-52 text-sm">{t(POLICY_LABEL[tool.approval])}</span>
            </Row>
          ))}
        </List>
      </div>
      {mock ? (
        <>
          <div>
            <Label hint={<Later>{t("следующий этап")}</Later>}>{t("По классу риска")}</Label>
            <List>
              {RISKS.map((r) => (
                <Row key={r}>
                  <span className="flex-1 text-sm">{t(RISK_LABEL[r])}</span>
                  <span className="w-52 text-sm">{mock.approvals.byRisk[r] === "forbidden" ? t("Запрещено") : t(POLICY_LABEL[mock.approvals.byRisk[r] as Policy])}</span>
                </Row>
              ))}
            </List>
            <p className="mt-2 text-xs text-amber-200" data-testid="approvals-warning">
              {t("«Внешнее» без согласования: получатели mail.send ограничены в «Инструментах». Проверяющий увидит это в отличиях.")}
            </p>
          </div>
          <div>
            <Label hint={<Later>{t("следующий этап")}</Later>}>{t("Исключения")}</Label>
            <List>
              {mock.approvals.rules.map((r, i) => (
                <Row key={i} testId="approval-rule">
                  <span className="font-mono text-sm">{shortName(r.tool)}</span>
                  <span className="flex-1 text-sm text-muted-foreground">{t("если {condition}", { condition: r.when })}</span>
                  <span className="text-sm">{"skip" in r.then ? r.then.skip : approverLine(t, r.then.approval, r.then.approver)}</span>
                </Row>
              ))}
            </List>
            <p className="mt-2 text-sm text-muted-foreground">{t("Срок ожидания: {timeout}, затем — {action}.", { timeout: mock.approvals.timeout, action: mock.approvals.onTimeout })}</p>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function Limits() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly, mock } = useBuilder();
  const t = useT();
  const err = useErr();
  const e = formState.errors.limits;
  const num = (v: string) => (v.trim() === "" ? Number.NaN : Number(v.replace(/\s/g, "")));
  return (
    <div className="space-y-6" data-testid="section-limits">
      <p className="text-sm text-muted-foreground">{t("Значения не выше лимитов вашей роли. Запуск, дошедший до лимита, останавливается.")}</p>
      <div className="grid gap-6 sm:grid-cols-3">
        <Controller
          control={control}
          name="limits.maxSteps"
          render={({ field }) => <Field label={t("Шагов за запуск")} value={Number.isNaN(field.value) ? "" : String(field.value)} onChange={(v) => !readOnly && field.onChange(num(v))} testId="f-max-steps" invalid={err(e?.maxSteps)} />}
        />
        <Controller
          control={control}
          name="limits.maxTokens"
          render={({ field }) => <Field label={t("Токенов за запуск")} value={Number.isNaN(field.value) ? "" : String(field.value)} onChange={(v) => !readOnly && field.onChange(num(v))} testId="f-max-tokens" invalid={err(e?.maxTokens)} />}
        />
        <Controller
          control={control}
          name="limits.timeout"
          render={({ field }) => <Field label={t("Время запуска (30m, 2h)")} value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-timeout" invalid={err(e?.timeout)} />}
        />
      </div>
      {mock ? (
        <div className="flex items-end gap-3">
          <div className="w-64">
            <Field label={t("Действий записи и отправки")} value={String(mock.maxWrites)} onChange={() => {}} testId="f-max-writes" />
          </div>
          <Later>{t("следующий этап")}</Later>
        </div>
      ) : null}
    </div>
  );
}

export function Access() {
  const { control } = useFormContext<BuilderForm>();
  const { roles, readOnly, mock } = useBuilder();
  const t = useT();
  const options = roles.map((r) => ({ value: r.id, label: r.label, hint: r.id }));
  return (
    <div className="space-y-6" data-testid="section-access">
      <div>
        <Label hint={t("Видят агента в каталоге и запускают из чата.")}>{t("Кто запускает")}</Label>
        <Controller control={control} name="access.run" render={({ field }) => <Combo multiple value={field.value} onChange={field.onChange} options={options} placeholder={t("Добавить роль")} testId="f-run-roles" disabled={readOnly} />} />
      </div>
      {mock ? (
        <>
          <div>
            <Label hint={<Later>{t("отдельные права — следующий этап")}</Later>}>{t("Кто редактирует")}</Label>
            <Combo multiple value={mock.access.edit} onChange={() => {}} options={options} placeholder={t("Добавить роль")} testId="f-edit-roles" disabled />
          </div>
          <div>
            <Label hint={<Later>{t("отдельные права — следующий этап")}</Later>}>{t("Кто публикует")}</Label>
            <Combo multiple value={mock.access.publish} onChange={() => {}} options={options} placeholder={t("Добавить роль")} testId="f-publish-roles" disabled />
          </div>
        </>
      ) : null}
    </div>
  );
}

export function Starters() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly } = useBuilder();
  const t = useT();
  const err = useErr();
  const starters = useWatch({ control, name: "starters" });
  const { setValue } = useFormContext<BuilderForm>();
  const set = (next: string[]) => setValue("starters", next, { shouldDirty: true, shouldValidate: true });
  const move = (i: number, d: -1 | 1) => {
    const next = [...starters];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    set(next);
  };
  return (
    <div className="space-y-4" data-testid="section-starters">
      <p className="text-sm text-muted-foreground">{t("До шести коротких запросов, которые клиент показывает при выборе агента.")}</p>
      {starters.map((s, i) => (
        <div key={i} className="flex items-end gap-2" data-testid="starter">
          <div className="flex-1">
            <Field label={t("Пример {n}", { n: i + 1 })} value={s} onChange={(v) => !readOnly && set(starters.map((x, j) => (j === i ? v : x)))} testId="starter-text" invalid={err(formState.errors.starters?.[i])} />
          </div>
          {readOnly ? null : (
            <>
              <button type="button" aria-label={t("Выше")} disabled={i === 0} onClick={() => move(i, -1)} className="p-2 text-muted-foreground hover:text-foreground disabled:opacity-30">
                <ArrowUp className="h-4 w-4" />
              </button>
              <button type="button" aria-label={t("Ниже")} disabled={i === starters.length - 1} onClick={() => move(i, 1)} className="p-2 text-muted-foreground hover:text-foreground disabled:opacity-30">
                <ArrowDown className="h-4 w-4" />
              </button>
              <button type="button" aria-label={t("Удалить")} onClick={() => set(starters.filter((_, j) => j !== i))} className="p-2 text-muted-foreground hover:text-destructive">
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      ))}
      {readOnly || starters.length >= 6 ? null : (
        <Button variant="outline" onClick={() => set([...starters, ""])} data-testid="starter-add">
          <Plus className="h-4 w-4" /> {t("Пример")}
        </Button>
      )}
    </div>
  );
}

export function Journal() {
  const { agentId, mock } = useBuilder();
  const t = useT();
  if (agentId) return <LiveJournal agentId={agentId} />;
  if (!mock) return null;
  return (
    <div className="space-y-4" data-testid="section-journal">
      <div className="flex items-center gap-3">
        <p className="flex-1 text-sm text-muted-foreground">{t("Запуски опубликованного агента: когда, чем запущен, версия, итог.")}</p>
        <Later>{t("следующий этап")}</Later>
      </div>
      <List testId="journal">
        {mock.journal.map((r, i) => (
          <Row key={i} testId="journal-row">
            {r.trigger === "mail" ? <Mail className="h-4 w-4 text-muted-foreground" /> : <CalendarClock className="h-4 w-4 text-muted-foreground" />}
            <span className="w-32 text-xs text-muted-foreground">{fmt(r.at)}</span>
            <span className="flex-1 text-sm">{r.title}</span>
            <Badge tone={r.tone === "ok" ? "ok" : r.tone === "warn" ? "warn" : "bad"}>{r.outcome}</Badge>
            <span className="w-8 text-right text-xs text-muted-foreground">v{r.version}</span>
          </Row>
        ))}
      </List>
    </div>
  );
}

function LiveJournal({ agentId }: { agentId: string }) {
  const { t, locale } = useI18n();
  const [status, setStatus] = useState<"" | "running" | "completed" | "failed" | "cancelled">("");
  const [page, setPage] = useState(1);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const runs = useList<AgentRunView>(`/admin/agents/${encodeURIComponent(agentId)}/runs`, {
    status: status || undefined,
    page,
    limit: 20,
  });

  if (selectedRun) {
    return (
      <div className="space-y-4" data-testid="section-journal">
        <RunTraceView
          runId={selectedRun}
          embedded
          onBack={() => setSelectedRun(null)}
          onSelectRun={setSelectedRun}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="section-journal">
      <p className="text-sm text-muted-foreground">{t("Реальные запуски агента из журнала наблюдаемости (только метаданные Tier 1).")}</p>
      <Pills
        value={status}
        onChange={(v) => (setStatus(v), setPage(1))}
        testId="journal-status"
        options={[
          { value: "", label: t("все") },
          { value: "running", label: t("идёт") },
          { value: "completed", label: t("завершён") },
          { value: "failed", label: t("ошибка") },
          { value: "cancelled", label: t("остановлен") },
        ]}
      />
      {runs.error ? <Notice tone="bad">{runs.error}</Notice> : null}
      <List testId="journal" empty={t("Запусков этого агента пока нет.")}>
        {(runs.page?.data ?? []).map((r) => {
          const st = runStatusMeta(r.status);
          return (
            <Row key={r.runId} testId="journal-row" onClick={() => setSelectedRun(r.runId)}>
              <span className="w-32 shrink-0 text-xs text-muted-foreground">{r.startedAt ? fmt(r.startedAt) : "—"}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{r.userEmail ?? r.userRef}</p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {r.runId} · {formatDuration(r.durationMs, locale)} · {formatTokens(r.totalTokens, locale)} tok
                </p>
              </div>
              <Badge tone={st.tone}>{t(st.label)}</Badge>
              <span className="w-8 text-right text-xs text-muted-foreground">v{r.agentVersion}</span>
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </Row>
          );
        })}
      </List>
      <Pager page={runs.page as PageOf<unknown> | null} onPage={setPage} />
    </div>
  );
}

/** Exception row: policy and approver (`role:x` is displayed as "role x"). */
function approverLine(t: T, approval: Policy, approver: string) {
  const policy = t(POLICY_LABEL[approval]);
  return approver.startsWith("role:") ? t("{policy} → роль {role}", { policy, role: approver.slice(5) }) : `${policy} → ${approver}`;
}

export const SECTION_VIEW: Record<SectionKey, () => ReactNode> = {
  basics: Basics,
  launch: Launch,
  instructions: Instructions,
  model: Model,
  tools: Tools,
  approvals: Approvals,
  limits: Limits,
  access: Access,
  starters: Starters,
  journal: Journal,
};
