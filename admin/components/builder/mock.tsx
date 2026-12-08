"use client";

import { useMemo, useState } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CircleDot, FileSpreadsheet, Hand, Pause, Play } from "lucide-react";
import { Badge, Notice, Pills } from "@/components/ui/fields";
import { Button } from "@/components/ui/button";
import { navigate } from "@/lib/nav";
import { useI18n, useT } from "@/lib/i18n";
import { PAYMENTS_RECON as M, type TraceStep } from "@/lib/builder/fixture";
import { BuilderForm, mentions, RISK_LABEL, shortName, toSpec } from "@/lib/builder/model";
import { dangers as dangersOf, formChanges, type SectionKey } from "@/lib/builder/diff";
import { flattenErrors, sectionStates, type Issue } from "@/lib/builder/states";
import { BuilderContext, type BuilderEnv } from "./context";
import { BuilderShell, PanelTabs } from "./shell";
import { SECTION_VIEW } from "./sections";
import { DiffView } from "./diff-view";
import { PublishDialog } from "./publish-dialog";
import { Combo } from "./controls";

const env: BuilderEnv = { catalog: M.catalog, models: M.models, roles: M.roles, readOnly: false, idLocked: true, mock: M };
const riskOf = (key: string) => M.catalog.flatMap((g) => g.tools).find((x) => x.key === key)?.risk ?? null;

/**
 * Макет полного конструктора на данных «Сверки платежей» (концепт конструктора 3, этап 1).
 * Не обращается к серверу: правки живут только на экране, публикация и тест — имитация.
 */
export function BuilderMock() {
  const { t, locale } = useI18n();
  const methods = useForm<BuilderForm>({ defaultValues: M.form, resolver: zodResolver(BuilderForm), mode: "onChange" });
  const [active, setActive] = useState<SectionKey>("basics");
  const [tab, setTab] = useState("chat");
  const [publish, setPublish] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const form = useWatch({ control: methods.control }) as BuilderForm;
  const errors: Issue[] = flattenErrors(methods.formState.errors);
  const connected = new Set(form.tools.map((x) => shortName(x.key)));
  const warnings: Issue[] = mentions(form.instructions)
    .filter((m) => !connected.has(m))
    .map((m) => ({ path: "instructions", message: t("Инструмент /{x} упомянут, но не подключён", { x: m }) }));
  const states = sectionStates(errors, warnings, { launch: "ok", approvals: "warn", journal: "none" });
  const dangers = useMemo(() => dangersOf(M.current.form, form, riskOf, t), [form, t]);
  const changes = useMemo(() => formChanges(M.current.form, form, t), [form, t]);
  const texts = [
    ...(form.instructions !== M.current.form.instructions ? [{ label: t("Инструкции"), before: M.current.form.instructions, after: form.instructions }] : []),
    ...form.skills.flatMap((s) => {
      const p = M.current.form.skills.find((x) => x.name === s.name);
      return p && p.text !== s.text ? [{ label: t("Навык {name}", { name: s.name }), before: p.text, after: s.text }] : [];
    }),
  ];
  const View = SECTION_VIEW[active];
  const nextVersion = M.current.version + 1;

  return (
    <BuilderContext.Provider value={env}>
      <FormProvider {...methods}>
        <BuilderShell
          title={t("Агент: {title}", { title: form.title || t("без названия") })}
          onBack={() => navigate("/agents")}
          badges={
            <>
              <Badge tone="warn" testId="mock-badge">
                {t("макет · изменения не сохраняются")}
              </Badge>
              <Badge testId="draft-state">{t("черновик · действует v{version}", { version: M.current.version })}</Badge>
            </>
          }
          states={states}
          counts={{ launch: M.triggers.length, tools: form.tools.length, starters: form.starters.length }}
          active={active}
          onSelect={setActive}
          panel={
            <PanelTabs
              value={tab}
              onChange={setTab}
              tabs={[
                { key: "chat", label: t("Чат"), content: <TestPanel onRun={() => setTab("trace")} /> },
                { key: "trace", label: t("Ход"), content: <Trace /> },
                { key: "diff", label: t("Отличия"), content: <DiffView baseVersion={M.current.version} dangers={dangers} changes={changes} texts={texts} /> },
                {
                  key: "spec",
                  label: t("Спека"),
                  content: (
                    <pre className="overflow-x-auto rounded-xl bg-muted/60 p-4 font-mono text-[11.5px] leading-5" data-testid="spec-text">
                      {JSON.stringify(toSpec(form, { tenant: "acme", version: nextVersion, createdBy: form.owner }), null, 2)}
                    </pre>
                  ),
                },
              ]}
            />
          }
          bar={
            <>
              <span className="text-sm text-muted-foreground" data-testid="saved-at">
                {t("Черновик сохранён {at}", { at: new Date(M.savedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) })}
              </span>
              {msg ? (
                <span className="text-sm text-emerald-200" data-testid="mock-msg">
                  {msg}
                </span>
              ) : null}
              <span className="flex-1" />
              <Button variant="outline" onClick={() => setTab("spec")} data-testid="open-spec">
                {t("Спека")}
              </Button>
              <Button onClick={() => setPublish(true)} disabled={errors.length > 0} data-testid="publish-open">
                {dangers.length ? t("Отправить на проверку") : t("Опубликовать")}
              </Button>
            </>
          }
        >
          <View />
          {active === "basics" ? <Versions /> : null}
        </BuilderShell>
        <PublishDialog
          open={publish}
          onOpenChange={setPublish}
          dangers={dangers}
          nextVersion={nextVersion}
          onSubmit={async () => setMsg(dangers.length ? t("Макет: черновик ушёл бы на проверку.") : t("Макет: была бы опубликована v{version}.", { version: nextVersion }))}
        />
      </FormProvider>
    </BuilderContext.Provider>
  );
}

function Versions() {
  const { t, locale } = useI18n();
  return (
    <div className="mt-8">
      <p className="mb-2 text-sm font-medium">{t("Версии")}</p>
      <ul className="overflow-hidden rounded-2xl border border-border bg-card" data-testid="mock-versions">
        {M.versions.map((v) => (
          <li key={v.version} className="flex items-center gap-3 border-b border-border px-5 py-3 last:border-b-0">
            <span className="w-8 text-sm font-medium">v{v.version}</span>
            <span className="flex-1 text-sm">{v.note}</span>
            <span className="text-xs text-muted-foreground">{new Date(v.at).toLocaleDateString(locale)}</span>
            {v.version === M.current.version ? (
              <Badge tone="ok">{t("действует")}</Badge>
            ) : (
              <Button variant="ghost" className="px-3 py-1 text-xs" disabled>
                {t("Включить")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Тест черновика (концепт конструктора 6) — имитация: пробный запуск на образце сверки. */
function TestPanel({ onRun }: { onRun: () => void }) {
  const [mode, setMode] = useState<"dry" | "live">("dry");
  const [runAs, setRunAs] = useState([M.runAs.account]);
  const t = useT();
  return (
    <div className="space-y-5" data-testid="test-panel">
      <div>
        <p className="mb-2 text-xs text-muted-foreground">{t("Режим")}</p>
        <Pills
          value={mode}
          onChange={(v) => v && setMode(v)}
          testId="test-mode"
          options={[
            { value: "dry", label: t("Пробный") },
            { value: "live", label: t("Живой") },
          ]}
        />
        <p className="mt-2 text-xs text-muted-foreground">
          {mode === "dry" ? t("Выполняются только инструменты класса «чтение», остальные возвращают «не выполнено» с аргументами.") : t("Живой режим выполняет всё и требует права публикации.")}
        </p>
      </div>
      <div>
        <p className="mb-2 text-xs text-muted-foreground">{t("Запуск от")}</p>
        <Combo
          value={runAs}
          onChange={setRunAs}
          options={[{ value: M.runAs.account, label: M.runAs.account, hint: t("служебная роль «{role}»", { role: M.runAs.role }) }, ...M.roles.map((r) => ({ value: `role:${r.id}`, label: r.label, hint: r.id }))]}
          placeholder={t("Кто запускает")}
          testId="test-run-as"
        />
      </div>
      <div>
        <p className="mb-2 text-xs text-muted-foreground">{t("Образец входа · письмо банка")}</p>
        <span className="inline-flex items-center gap-2 rounded-xl border border-input px-3 py-2 text-sm">
          <FileSpreadsheet className="h-4 w-4 text-emerald-300" /> сверка_0812.xlsx
        </span>
      </div>
      <Button onClick={onRun} data-testid="test-run">
        <Play className="h-4 w-4" /> {t("Запустить")}
      </Button>
      <Notice>{t("Тест не меняет черновик и не создаёт версию. В макете показан записанный ход.")}</Notice>
    </div>
  );
}

const STEP_ICON: Record<TraceStep["state"], React.ReactNode> = {
  done: <span className="text-emerald-300">✓</span>,
  dry: <CircleDot className="h-3.5 w-3.5 text-muted-foreground" />,
  waiting: <Pause className="h-3.5 w-3.5 text-amber-300" />,
  handoff: <Hand className="h-3.5 w-3.5 text-sky-300" />,
};

function Trace() {
  const t = useT();
  return (
    <div className="space-y-3" data-testid="trace">
      <p className="text-sm font-medium">{M.trace.title}</p>
      <ul className="space-y-0">
        {M.trace.steps.map((s, i) => (
          <li key={i} className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-2 border-b border-border py-2 text-sm last:border-b-0" data-testid="trace-step">
            <span className="mt-0.5 grid place-items-center">{STEP_ICON[s.state]}</span>
            <div className="min-w-0">
              <p className="font-mono text-xs">
                {s.tool}
                {s.count ? ` ×${s.count}` : ""}
              </p>
              {s.note ? <p className="text-xs text-muted-foreground">{s.note}</p> : null}
            </div>
            <div className="text-right text-xs text-muted-foreground">
              {s.risk ? <p>{t(RISK_LABEL[s.risk])}</p> : null}
              {s.time ? <p>{s.time}</p> : null}
            </div>
          </li>
        ))}
      </ul>
      <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm" data-testid="trace-summary">
        {M.trace.summary}
      </p>
    </div>
  );
}
