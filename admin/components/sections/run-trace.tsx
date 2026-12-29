"use client";

import { useState } from "react";
import { ArrowLeft, ShieldAlert, Wrench } from "lucide-react";
import { api, fmt } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { useI18n } from "@/lib/i18n";
import {
  eventOutcomeTone,
  formatDuration,
  formatTokens,
  runStatusMeta,
  type RunDetailResponse,
} from "@/lib/observability";
import type { Can } from "@/components/console";
import { Confirm } from "@/components/confirm";
import { Page } from "@/components/page";
import { Badge, Card, List, Notice, Row } from "@/components/ui/fields";
import { Button } from "@/components/ui/button";

export function RunTraceView({
  runId,
  can,
  embedded,
  onBack,
  onSelectRun,
  onStopped,
}: {
  runId: string;
  can?: Can;
  embedded?: boolean;
  onBack: () => void;
  onSelectRun?: (runId: string) => void;
  onStopped?: () => void;
}) {
  const { t, locale } = useI18n();
  const { data, error, reload } = useOne<RunDetailResponse>(
    `/admin/runs/${encodeURIComponent(runId)}`,
  );
  const [confirmStop, setConfirmStop] = useState(false);

  const wrap = (title: string, lead: string, actions: React.ReactNode, body: React.ReactNode) =>
    embedded ? (
      <div className="space-y-6" data-testid="run-trace">
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-lg font-semibold">{title}</p>
            <p className="text-xs text-muted-foreground">{lead}</p>
          </div>
          {actions}
        </div>
        {body}
      </div>
    ) : (
      <Page testId="run-trace" title={title} lead={lead} actions={actions}>
        {body}
      </Page>
    );

  if (!data) {
    return wrap(
      t("Ход запуска"),
      error ?? t("Загрузка…"),
      <Button variant="ghost" onClick={onBack} data-testid="run-trace-back">
        <ArrowLeft className="h-4 w-4" /> {t("Назад")}
      </Button>,
      error ? <Notice tone="bad">{error}</Notice> : null,
    );
  }

  const { run, events, children, grantedTools } = data;
  const st = runStatusMeta(run.status);

  return wrap(
    t("Запуск {agent}", { agent: run.agentId }),
    `${run.runId} · ${run.userEmail ?? run.userRef}`,
    <div className="flex items-center gap-2">
      {can?.("admin:runs:stop") && run.status === "running" ? (
        <Button
          variant="destructive"
          onClick={() => setConfirmStop(true)}
          data-testid="run-trace-stop"
        >
          {t("Стоп")}
        </Button>
      ) : null}
      <Button variant="ghost" onClick={onBack} data-testid="run-trace-back">
        <ArrowLeft className="h-4 w-4" /> {t("Назад")}
      </Button>
    </div>,
    <>
      <Card title={t("Сводка запуска")} testId="run-trace-header">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={st.tone} testId="run-trace-status">
            {t(st.label)}
          </Badge>
          {run.kind ? <Badge>{run.kind}</Badge> : null}
          {run.agentVersion ? <Badge>{`v${run.agentVersion}`}</Badge> : null}
          {run.modelId ? (
            <Badge>
              {run.modelProvider ? `${run.modelProvider}/${run.modelId}` : run.modelId}
            </Badge>
          ) : null}
          {run.spaceId ? <Badge>{run.spaceId}</Badge> : null}
        </div>
        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">{t("Шаги")}</dt>
            <dd className="font-mono">{run.steps}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Токены")}</dt>
            <dd className="font-mono">
              {formatTokens(run.totalTokens, locale)} ({formatTokens(run.inputTokens, locale)} /{" "}
              {formatTokens(run.outputTokens, locale)})
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Длительность")}</dt>
            <dd className="font-mono">{formatDuration(run.durationMs, locale)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("Начат")}</dt>
            <dd className="font-mono text-xs">
              {run.startedAt ? fmt(run.startedAt) : "—"}
            </dd>
          </div>
        </dl>
        {run.reason || run.errorCode ? (
          <p className="mt-3 text-xs text-muted-foreground" data-testid="run-trace-reason">
            {run.errorCode ? `${run.errorCode}` : ""}
            {run.errorCode && run.reason ? " · " : ""}
            {run.reason ?? ""}
          </p>
        ) : null}
      </Card>

      <Card title={t("Выданные инструменты")} testId="run-trace-tools">
        {grantedTools.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("Список выданных инструментов не зафиксирован.")}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {grantedTools.map((tool, idx) => (
              <Badge key={`${tool.name}-${idx}`}>
                <Wrench className="mr-1 h-3 w-3" />
                {tool.name}
                {tool.approval ? ` · ${tool.approval}` : ""}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      {children.length > 0 ? (
        <Card title={t("Дочерние запуски")} testId="run-trace-children">
          <List>
            {children.map((ch) => {
              const cst = runStatusMeta(ch.status);
              return (
                <Row
                  key={ch.runId}
                  testId="run-trace-child"
                  onClick={onSelectRun ? () => onSelectRun(ch.runId) : undefined}
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    {ch.agentId} · {ch.runId}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {formatTokens(ch.totalTokens, locale)} tok
                  </span>
                  <Badge tone={cst.tone}>{t(cst.label)}</Badge>
                </Row>
              );
            })}
          </List>
        </Card>
      ) : null}

      <Card title={t("Ход (метаданные)")}>
        <List testId="run-trace-events" empty={t("Событий пока нет.")}>
          {events.map((ev) => (
            <Row key={ev.eventId} testId="run-trace-event">
              <span className="w-8 font-mono text-xs text-muted-foreground">
                #{ev.seq}
              </span>
              <span className="w-32 shrink-0 text-xs text-muted-foreground">
                {fmt(ev.at)}
              </span>
              <Badge>{ev.type}</Badge>
              <div className="min-w-0 flex-1 text-xs">
                {ev.tool ? <span className="font-mono">{ev.tool}</span> : null}
                {ev.outcome ? (
                  <span className="ml-2">
                    <Badge tone={eventOutcomeTone(ev.outcome)}>{ev.outcome}</Badge>
                  </span>
                ) : null}
                {ev.decision ? (
                  <span className="ml-2">
                    <Badge tone={eventOutcomeTone(ev.decision)}>{ev.decision}</Badge>
                    {ev.decidedBy ? (
                      <span className="ml-1 text-muted-foreground">
                        ({ev.decidedBy}
                        {ev.decidedByUserId ? ` · ${ev.decidedByUserId}` : ""})
                      </span>
                    ) : null}
                  </span>
                ) : null}
                {ev.policy ? (
                  <span className="ml-2 text-muted-foreground">
                    <ShieldAlert className="mr-1 inline h-3 w-3" />
                    {ev.policy}
                  </span>
                ) : null}
                {ev.turn !== null ? (
                  <span className="text-muted-foreground">
                    {t("ход {turn} · шагов {steps}", {
                      turn: ev.turn,
                      steps: ev.steps ?? 0,
                    })}
                    {ev.usage
                      ? ` · ${formatTokens(ev.usage.totalTokens, locale)} tok`
                      : ""}
                  </span>
                ) : null}
                {ev.artifactPath ? (
                  <span className="ml-2 font-mono text-emerald-300">
                    {ev.artifactPath}
                  </span>
                ) : null}
                {ev.errorCode ? (
                  <span className="ml-2 font-mono text-destructive">
                    {ev.errorCode}
                  </span>
                ) : null}
              </div>
              {ev.durationMs !== null ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {formatDuration(ev.durationMs, locale)}
                </span>
              ) : null}
            </Row>
          ))}
        </List>
      </Card>

      {confirmStop ? (
        <Confirm
          title={t("Остановить запуск?")}
          object={`${run.agentId} · ${run.runId}`}
          consequences={t(
            "В Temporal будет отправлен сигнал отмены запуска, а операция попадёт в журнал аудита.",
          )}
          action={t("Остановить")}
          onClose={() => setConfirmStop(false)}
          onConfirm={async (reason) => {
            await api(`/admin/runs/${encodeURIComponent(run.runId)}/cancel`, {
              method: "POST",
              body: { reason },
            });
            await reload();
            onStopped?.();
          }}
        />
      ) : null}
    </>,
  );
}
