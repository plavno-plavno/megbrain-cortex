"use client";

import { Controller, useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { ArrowDown, ArrowUp, CalendarClock, Lock, Mail, Plus, Trash2 } from "lucide-react";
import { Area, Badge, Card, Field, List, Pills, Row } from "@/components/ui/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { POLICIES, POLICY_LABEL, RISK_LABEL, RISKS, shortName, type BuilderForm, type Policy, type Risk } from "@/lib/builder/model";
import { fmt } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Choice, Combo, Label, Later } from "./controls";
import { InstructionsEditor, type MentionTool } from "./instructions-editor";
import { useBuilder } from "./context";
import type { SectionKey } from "@/lib/builder/diff";

const POLICY_OPTIONS = POLICIES.map((p) => ({ value: p, label: POLICY_LABEL[p] }));
const riskTone = (r: Risk | null) => (r === "read" ? "muted" : r === "write" ? "warn" : r ? "bad" : "bad") as "muted" | "warn" | "bad";

export function RiskBadge({ risk }: { risk: Risk | null }) {
  return (
    <Badge tone={riskTone(risk)} testId="tool-risk">
      {risk ? RISK_LABEL[risk] : "без класса"}
    </Badge>
  );
}

/** Ошибка у поля (концепт конструктора 4: ошибка показана у поля). */
function err(e: { message?: string } | undefined) {
  return e?.message ?? null;
}

export function Basics() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly, idLocked, mock } = useBuilder();
  const e = formState.errors;
  return (
    <div className="space-y-6" data-testid="section-basics">
      <div className="grid gap-6 sm:grid-cols-2">
        <Controller control={control} name="title" render={({ field }) => <Field label="Название" value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-title" invalid={err(e.title)} />} />
        <div className="relative">
          <Controller
            control={control}
            name="id"
            render={({ field }) => (
              <Field
                label="Идентификатор"
                value={field.value}
                onChange={readOnly || idLocked ? () => {} : field.onChange}
                testId="f-id"
                invalid={err(e.id)}
                hint={idLocked ? "Не меняется после первой публикации" : "Предложен из названия, латиницей"}
              />
            )}
          />
          {idLocked ? <Lock className="absolute top-4 right-0 h-3.5 w-3.5 text-muted-foreground" /> : null}
        </div>
      </div>
      <div>
        <Label hint="Видит сотрудник в каталоге агентов.">Описание</Label>
        <Controller control={control} name="description" render={({ field }) => <Area value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-description" rows={3} />} />
      </div>
      <div className="grid gap-6 sm:grid-cols-2">
        <Controller control={control} name="owner" render={({ field }) => <Field label="Ответственный владелец" value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-owner" invalid={err(e.owner)} />} />
        {mock ? (
          <div>
            <Label hint={<Later />}>Видимость</Label>
            <Pills
              value={mock.visibility}
              onChange={() => {}}
              testId="f-visibility"
              options={[
                { value: "personal", label: "личный" },
                { value: "department", label: "подразделение" },
                { value: "company", label: "компания" },
              ]}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Запуск (концепт 5.2) — только в макете: триггеров в спеке пока нет. */
export function Launch() {
  const { mock } = useBuilder();
  if (!mock) return null;
  return (
    <div className="space-y-6" data-testid="section-launch">
      <div className="flex items-center gap-3">
        <p className="flex-1 text-sm text-muted-foreground">Как агент начинает работу. У каждого запуска своя задача — первое сообщение агенту.</p>
        <Later />
        <Button variant="outline" disabled>
          <Plus className="h-4 w-4" /> Добавить
        </Button>
      </div>
      <List testId="triggers">
        {mock.triggers.map((t, i) => (
          <li key={i} className="space-y-2 border-b border-border px-5 py-4 last:border-b-0" data-testid="trigger">
            <p className="flex items-center gap-2 text-sm font-medium">
              {t.kind === "mail" ? <Mail className="h-4 w-4" /> : <CalendarClock className="h-4 w-4" />}
              {t.kind === "mail" ? "По письму" : "По расписанию"}
            </p>
            {t.kind === "mail" ? (
              <p className="text-xs text-muted-foreground">
                Ящик <span className="text-foreground">{t.mailbox}</span> · от <span className="font-mono text-foreground">{t.from}</span> · тема содержит «{t.subjectContains}» · вложения{" "}
                {t.attachments.join(", ")}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t.human} ({t.timezone}) · <span className="font-mono">{t.cron}</span>
              </p>
            )}
            <p className="text-sm">«{t.task}»</p>
            <p className="text-xs text-muted-foreground">{t.kind === "mail" ? "Одно письмо обрабатывается один раз." : "Один запуск на дату."}</p>
          </li>
        ))}
      </List>
      <p className="text-sm text-muted-foreground">
        Работает от учётной записи <span className="font-mono text-foreground">{mock.runAs.account}</span> (служебная роль «{mock.runAs.role}»). Итоги и ошибки получает владелец.
      </p>
    </div>
  );
}

export function useMentionTools(): MentionTool[] {
  const { catalog } = useBuilder();
  const tools = useWatch<BuilderForm, "tools">({ name: "tools" });
  const on = new Set(tools.map((t) => t.key));
  return catalog.flatMap((g) => g.tools.map((t) => ({ name: shortName(t.key), risk: t.risk, connected: on.has(t.key), group: g.title })));
}

export function Instructions() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly } = useBuilder();
  const mentionTools = useMentionTools();
  const skills = useFieldArray({ control, name: "skills" });
  const e = formState.errors;
  return (
    <div className="space-y-6" data-testid="section-instructions">
      <div>
        <Label hint="Правила безопасности пишутся в «Согласованиях»: инструкции модель может не выполнить, политику runtime выполнит всегда.">Инструкции</Label>
        <Controller control={control} name="instructions" render={({ field }) => <InstructionsEditor value={field.value} onChange={field.onChange} readOnly={readOnly} tools={mentionTools} testId="f-instructions" />} />
        {e.instructions ? <p className="mt-1 text-xs text-destructive">{e.instructions.message}</p> : null}
      </div>
      <div className="space-y-3">
        <div className="flex items-center">
          <div className="flex-1">
            <Label hint="Отдельные документы, которые агент подгружает по необходимости.">Навыки</Label>
          </div>
          {readOnly ? null : (
            <Button variant="outline" onClick={() => skills.append({ name: `skill-${skills.fields.length + 1}`, description: "", text: "" })} data-testid="skill-add">
              <Plus className="h-4 w-4" /> Навык
            </Button>
          )}
        </div>
        {skills.fields.map((s, i) => (
          <Card key={s.id} testId="skill">
            <div className="mb-3 grid gap-4 sm:grid-cols-[14rem_1fr_auto]">
              <Controller control={control} name={`skills.${i}.name`} render={({ field }) => <Field label="Имя" value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="skill-name" invalid={err(e.skills?.[i]?.name)} />} />
              <Controller
                control={control}
                name={`skills.${i}.description`}
                render={({ field }) => <Field label="Когда нужен" value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="skill-description" invalid={err(e.skills?.[i]?.description)} />}
              />
              {readOnly ? null : (
                <button type="button" onClick={() => skills.remove(i)} aria-label="Удалить навык" className="self-end p-2 text-muted-foreground hover:text-destructive">
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
            <Controller control={control} name={`skills.${i}.text`} render={({ field }) => <InstructionsEditor value={field.value} onChange={field.onChange} readOnly={readOnly} tools={mentionTools} testId="skill-text" minHeight="160px" />} />
          </Card>
        ))}
      </div>
    </div>
  );
}

export function Model() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { models, readOnly } = useBuilder();
  return (
    <div className="space-y-6" data-testid="section-model">
      <div>
        <Label hint="Только модели, разрешённые вашей роли.">Модель</Label>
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
              options={models.map((m) => ({ value: `${m.provider}/${m.id}`, label: m.label, hint: m.hint }))}
              placeholder="Выберите модель"
              testId="f-model"
              disabled={readOnly}
            />
          )}
        />
        {formState.errors.model?.id ? <p className="mt-1 text-xs text-destructive">{formState.errors.model.id.message}</p> : null}
      </div>
      <div>
        <Label hint="Глубже — точнее и дороже.">Уровень рассуждения</Label>
        <Controller
          control={control}
          name="model.reasoning"
          render={({ field }) => (
            <Pills
              value={field.value ?? ""}
              onChange={(v) => !readOnly && field.onChange(v || undefined)}
              testId="f-reasoning"
              options={[
                { value: "", label: "по умолчанию" },
                { value: "none", label: "нет" },
                { value: "low", label: "низкий" },
                { value: "medium", label: "средний" },
                { value: "high", label: "высокий" },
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
  const tools = useWatch({ control, name: "tools" });
  const toggle = (key: string, on: boolean) =>
    setValue("tools", on ? [...tools, { key, approval: "never" }] : tools.filter((t) => t.key !== key), { shouldDirty: true, shouldValidate: true });
  const setPolicy = (key: string, approval: Policy) =>
    setValue(
      "tools",
      tools.map((t) => (t.key === key ? { ...t, approval } : t)),
      { shouldDirty: true, shouldValidate: true },
    );
  return (
    <div className="space-y-6" data-testid="section-tools">
      <p className="text-sm text-muted-foreground">
        Только одобренные подключения и встроенные инструменты. Класс риска задаёт администратор в карточке подключения. Новые инструменты подключения попадают в агента только новой версией.
      </p>
      {catalog.map((g) => (
        <div key={g.ref} data-testid="tool-group">
          <p className="mb-2 text-sm font-medium">
            {g.title}
            {g.subtitle ? <span className="text-muted-foreground"> · {g.subtitle}</span> : null}
          </p>
          <List>
            {g.tools.map((t) => {
              const sel = tools.find((x) => x.key === t.key);
              const constraint = mock?.constraints.find((c) => c.tool === t.key);
              return (
                <Row key={t.key} testId="tool-row" className={cn(!sel && "opacity-70")}>
                  <Checkbox checked={!!sel} onChange={(v) => !readOnly && t.risk && toggle(t.key, v)} disabled={readOnly || !t.risk} testId={`tool-${shortName(t.key)}`} />
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-sm">{shortName(t.key)}</p>
                    {t.note || constraint ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {t.note}
                        {t.note && constraint ? " · " : ""}
                        {constraint ? `получатели: только ${constraint.values.join(", ")}` : ""}
                      </p>
                    ) : null}
                  </div>
                  <RiskBadge risk={t.risk} />
                  {sel ? (
                    <Choice value={sel.approval} options={POLICY_OPTIONS} onChange={(v) => setPolicy(t.key, v)} testId="tool-policy" disabled={readOnly} className="w-52 justify-between" />
                  ) : (
                    <span className="w-52" />
                  )}
                </Row>
              );
            })}
          </List>
        </div>
      ))}
    </div>
  );
}

export function Approvals() {
  const { mock, riskOf } = useBuilder();
  const tools = useWatch<BuilderForm, "tools">({ name: "tools" });
  const custom = tools.filter((t) => t.approval !== "never");
  return (
    <div className="space-y-6" data-testid="section-approvals">
      <div>
        <Label hint="Политика инструмента задаётся в разделе «Инструменты». Здесь — сводка.">Согласования по инструментам</Label>
        <List empty="Все инструменты выполняются без согласования.">
          {custom.map((t) => (
            <Row key={t.key}>
              <span className="flex-1 font-mono text-sm">{shortName(t.key)}</span>
              <RiskBadge risk={riskOf(t.key)} />
              <span className="w-52 text-sm">{POLICY_LABEL[t.approval]}</span>
            </Row>
          ))}
        </List>
      </div>
      {mock ? (
        <>
          <div>
            <Label hint={<Later />}>По классу риска</Label>
            <List>
              {RISKS.map((r) => (
                <Row key={r}>
                  <span className="flex-1 text-sm">{RISK_LABEL[r]}</span>
                  <span className="w-52 text-sm">{mock.approvals.byRisk[r] === "forbidden" ? "Запрещено" : POLICY_LABEL[mock.approvals.byRisk[r] as Policy]}</span>
                </Row>
              ))}
            </List>
            <p className="mt-2 text-xs text-amber-200" data-testid="approvals-warning">
              «Внешнее» без согласования: получатели mail.send ограничены в «Инструментах». Проверяющий увидит это в отличиях.
            </p>
          </div>
          <div>
            <Label hint={<Later />}>Исключения</Label>
            <List>
              {mock.approvals.rules.map((r, i) => (
                <Row key={i} testId="approval-rule">
                  <span className="font-mono text-sm">{shortName(r.tool)}</span>
                  <span className="flex-1 text-sm text-muted-foreground">если {r.when}</span>
                  <span className="text-sm">{"skip" in r.then ? r.then.skip : `${POLICY_LABEL[r.then.approval]} → ${r.then.approver.replace("role:", "роль ")}`}</span>
                </Row>
              ))}
            </List>
            <p className="mt-2 text-sm text-muted-foreground">
              Срок ожидания: {mock.approvals.timeout}, затем — {mock.approvals.onTimeout}.
            </p>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function Limits() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly, mock } = useBuilder();
  const e = formState.errors.limits;
  const num = (v: string) => (v.trim() === "" ? Number.NaN : Number(v.replace(/\s/g, "")));
  return (
    <div className="space-y-6" data-testid="section-limits">
      <p className="text-sm text-muted-foreground">Значения не выше лимитов вашей роли. Запуск, дошедший до лимита, останавливается.</p>
      <div className="grid gap-6 sm:grid-cols-3">
        <Controller control={control} name="limits.maxSteps" render={({ field }) => <Field label="Шагов за запуск" value={Number.isNaN(field.value) ? "" : String(field.value)} onChange={(v) => !readOnly && field.onChange(num(v))} testId="f-max-steps" invalid={err(e?.maxSteps)} />} />
        <Controller control={control} name="limits.maxTokens" render={({ field }) => <Field label="Токенов за запуск" value={Number.isNaN(field.value) ? "" : String(field.value)} onChange={(v) => !readOnly && field.onChange(num(v))} testId="f-max-tokens" invalid={err(e?.maxTokens)} />} />
        <Controller control={control} name="limits.timeout" render={({ field }) => <Field label="Время запуска (30m, 2h)" value={field.value} onChange={readOnly ? () => {} : field.onChange} testId="f-timeout" invalid={err(e?.timeout)} />} />
      </div>
      {mock ? (
        <div className="flex items-end gap-3">
          <div className="w-64">
            <Field label="Действий записи и отправки" value={String(mock.maxWrites)} onChange={() => {}} testId="f-max-writes" />
          </div>
          <Later />
        </div>
      ) : null}
    </div>
  );
}

export function Access() {
  const { control } = useFormContext<BuilderForm>();
  const { roles, readOnly, mock } = useBuilder();
  const options = roles.map((r) => ({ value: r.id, label: r.label, hint: r.id }));
  return (
    <div className="space-y-6" data-testid="section-access">
      <div>
        <Label hint="Видят агента в каталоге и запускают из чата.">Кто запускает</Label>
        <Controller control={control} name="access.run" render={({ field }) => <Combo multiple value={field.value} onChange={field.onChange} options={options} placeholder="Добавить роль" testId="f-run-roles" disabled={readOnly} />} />
      </div>
      {mock ? (
        <>
          <div>
            <Label hint={<Later>отдельные права — следующий этап</Later>}>Кто редактирует</Label>
            <Combo multiple value={mock.access.edit} onChange={() => {}} options={options} placeholder="Добавить роль" testId="f-edit-roles" disabled />
          </div>
          <div>
            <Label hint={<Later>отдельные права — следующий этап</Later>}>Кто публикует</Label>
            <Combo multiple value={mock.access.publish} onChange={() => {}} options={options} placeholder="Добавить роль" testId="f-publish-roles" disabled />
          </div>
        </>
      ) : null}
    </div>
  );
}

export function Starters() {
  const { control, formState } = useFormContext<BuilderForm>();
  const { readOnly } = useBuilder();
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
      <p className="text-sm text-muted-foreground">До шести коротких запросов, которые клиент показывает при выборе агента.</p>
      {starters.map((s, i) => (
        <div key={i} className="flex items-end gap-2" data-testid="starter">
          <div className="flex-1">
            <Field label={`Пример ${i + 1}`} value={s} onChange={(v) => !readOnly && set(starters.map((x, j) => (j === i ? v : x)))} testId="starter-text" invalid={err(formState.errors.starters?.[i])} />
          </div>
          {readOnly ? null : (
            <>
              <button type="button" aria-label="Выше" disabled={i === 0} onClick={() => move(i, -1)} className="p-2 text-muted-foreground hover:text-foreground disabled:opacity-30">
                <ArrowUp className="h-4 w-4" />
              </button>
              <button type="button" aria-label="Ниже" disabled={i === starters.length - 1} onClick={() => move(i, 1)} className="p-2 text-muted-foreground hover:text-foreground disabled:opacity-30">
                <ArrowDown className="h-4 w-4" />
              </button>
              <button type="button" aria-label="Удалить" onClick={() => set(starters.filter((_, j) => j !== i))} className="p-2 text-muted-foreground hover:text-destructive">
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      ))}
      {readOnly || starters.length >= 6 ? null : (
        <Button variant="outline" onClick={() => set([...starters, ""])} data-testid="starter-add">
          <Plus className="h-4 w-4" /> Пример
        </Button>
      )}
    </div>
  );
}

export function Journal() {
  const { mock } = useBuilder();
  if (!mock) return null;
  return (
    <div className="space-y-4" data-testid="section-journal">
      <div className="flex items-center gap-3">
        <p className="flex-1 text-sm text-muted-foreground">Запуски опубликованного агента: когда, чем запущен, версия, итог.</p>
        <Later />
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

export const SECTION_VIEW: Record<SectionKey, () => React.ReactNode> = {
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
