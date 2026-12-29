"use client";

import { useMemo, useState } from "react";
import { ChevronRight, RotateCcw } from "lucide-react";
import { api, fmt, type Page as PageOf } from "@/lib/api";
import { useList, useOne } from "@/lib/use-list";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useI18n } from "@/lib/i18n";
import {
  buildAgentTelemetryQuery,
  formatDuration,
  formatSuccessRate,
  formatTokens,
  runStatusMeta,
  type AgentRunView,
  type AgentTelemetryPeriod,
  type AgentUsageResponse,
} from "@/lib/observability";
import type { Can } from "@/components/console";
import { Confirm } from "@/components/confirm";
import { Pager } from "@/components/pager";
import { Choice } from "@/components/builder/controls";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Pills, Row } from "@/components/ui/fields";

const ALL_VERSIONS = "all";

export function AgentTelemetryTab({
  agentId,
  versions,
  can,
  onSelectRun,
}: {
  agentId: string;
  versions: number[];
  can: Can;
  onSelectRun: (runId: string) => void;
}) {
  const { t, locale } = useI18n();
  const [period, setPeriod] = useState<AgentTelemetryPeriod>("30d");
  const [anchor, setAnchor] = useState<Date>(() => new Date());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [user, setUser] = useState("");
  const [status, setStatus] = useState<"" | "running" | "completed" | "failed" | "cancelled">("");
  const [kind, setKind] = useState<"" | "harness" | "farm" | "space_thread">("");
  const [spaceId, setSpaceId] = useState("");
  const [version, setVersion] = useState("");
  const [page, setPage] = useState(1);
  const [stopping, setStopping] = useState<AgentRunView | null>(null);

  const debouncedFrom = useDebouncedValue(from, 250);
  const debouncedTo = useDebouncedValue(to, 250);
  const debouncedUser = useDebouncedValue(user, 250);
  const debouncedSpaceId = useDebouncedValue(spaceId, 250);

  const sharedParams = useMemo(
    () =>
      buildAgentTelemetryQuery(
        {
          period,
          from: debouncedFrom,
          to: debouncedTo,
          user: debouncedUser,
          status,
          kind,
          spaceId: debouncedSpaceId,
          version,
        },
        anchor,
      ),
    [period, debouncedFrom, debouncedTo, debouncedUser, status, kind, debouncedSpaceId, version, anchor],
  );

  const usageQuery = useMemo(() => {
    const qs = new URLSearchParams(sharedParams).toString();
    return qs ? `?${qs}` : "";
  }, [sharedParams]);

  const encodedId = encodeURIComponent(agentId);
  const usage = useOne<AgentUsageResponse>(`/admin/agents/${encodedId}/usage${usageQuery}`);
  const runs = useList<AgentRunView>(`/admin/agents/${encodedId}/runs`, {
    ...sharedParams,
    page,
    limit: 25,
  });

  const hasCustomFilters =
    period !== "30d" ||
    from !== "" ||
    to !== "" ||
    user !== "" ||
    status !== "" ||
    kind !== "" ||
    spaceId !== "" ||
    version !== "";

  const resetFilters = () => {
    setPeriod("30d");
    setAnchor(new Date());
    setFrom("");
    setTo("");
    setUser("");
    setStatus("");
    setKind("");
    setSpaceId("");
    setVersion("");
    setPage(1);
  };

  const selectPeriod = (next: "" | "24h" | "7d" | "30d") => {
    setPeriod(next);
    setAnchor(new Date());
    setFrom("");
    setTo("");
    setPage(1);
  };

  const versionOptions = [
    { value: ALL_VERSIONS, label: t("все версии") },
    ...versions.map((v) => ({ value: String(v), label: `v${v}` })),
  ];

  const summary = usage.data?.summary;

  return (
    <div className="space-y-6" data-testid="agent-telemetry-tab">
      <Card title={t("Фильтры телеметрии и сессий")} testId="agent-telemetry-filters">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-muted-foreground">{t("Период")}</span>
            <Pills
              value={period === "custom" ? "" : period}
              onChange={(v) => selectPeriod(v as "" | "24h" | "7d" | "30d")}
              testId="telemetry-period"
              options={[
                { value: "24h", label: t("24 ч") },
                { value: "7d", label: t("7 дней") },
                { value: "30d", label: t("30 дней") },
                { value: "", label: t("всё время") },
              ]}
            />
            <div className="flex-1" />
            {hasCustomFilters ? (
              <Button variant="ghost" className="h-8 px-3 text-xs" onClick={resetFilters} data-testid="telemetry-reset">
                <RotateCcw className="h-3.5 w-3.5" /> {t("Сбросить фильтры")}
              </Button>
            ) : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field
              label={t("Пользователь (имя, email или id)")}
              value={user}
              onChange={(v) => (setUser(v), setPage(1))}
              testId="telemetry-user"
            />
            <Field
              label={t("С даты (YYYY-MM-DD)")}
              value={from}
              onChange={(v) => (setFrom(v), setPeriod("custom"), setPage(1))}
              testId="telemetry-from"
            />
            <Field
              label={t("По дату (YYYY-MM-DD)")}
              value={to}
              onChange={(v) => (setTo(v), setPeriod("custom"), setPage(1))}
              testId="telemetry-to"
            />
            <Field
              label={t("Пространство")}
              value={spaceId}
              onChange={(v) => (setSpaceId(v), setPage(1))}
              testId="telemetry-space"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Pills
              value={status}
              onChange={(v) => (setStatus(v), setPage(1))}
              testId="telemetry-status"
              options={[
                { value: "", label: t("все") },
                { value: "running", label: t("идёт") },
                { value: "completed", label: t("завершён") },
                { value: "failed", label: t("ошибка") },
                { value: "cancelled", label: t("остановлен") },
              ]}
            />
            <Pills
              value={kind}
              onChange={(v) => (setKind(v), setPage(1))}
              testId="telemetry-kind"
              options={[
                { value: "", label: t("любой контур") },
                { value: "harness", label: "harness" },
                { value: "farm", label: "farm" },
                { value: "space_thread", label: "space_thread" },
              ]}
            />
            {versions.length > 0 ? (
              <Choice
                value={version || ALL_VERSIONS}
                onChange={(v) => (setVersion(v === ALL_VERSIONS ? "" : v), setPage(1))}
                testId="telemetry-version"
                options={versionOptions}
              />
            ) : null}
          </div>
        </div>
      </Card>

      <Card title={t("Телеметрия агента")} testId="agent-telemetry-summary">
        {usage.error ? (
          <Notice tone="bad">{usage.error}</Notice>
        ) : !summary ? (
          <p className="text-sm text-muted-foreground">{t("Загрузка…")}</p>
        ) : (
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">{t("Запусков")}</dt>
              <dd className="font-mono text-base font-semibold" data-testid="telemetry-runs-count">
                {summary.runsCount}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Активных")}</dt>
              <dd className="font-mono text-base font-semibold">{summary.runningCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Ошибок / успешность")}</dt>
              <dd className="font-mono text-base font-semibold">
                {summary.failedCount} · {formatSuccessRate(summary.completedCount, summary.failedCount)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Всего токенов")}</dt>
              <dd className="font-mono text-base font-semibold" data-testid="telemetry-total-tokens">
                {formatTokens(summary.totalTokens, locale)}
              </dd>
              <dd className="font-mono text-xs text-muted-foreground">
                {formatTokens(summary.inputTokens, locale)} / {formatTokens(summary.outputTokens, locale)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Ходов")}</dt>
              <dd className="font-mono">{summary.turnsCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Вызовов инструментов")}</dt>
              <dd className="font-mono">{summary.toolCallsCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Отказов политики")}</dt>
              <dd className="font-mono">{summary.deniedCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Средняя длительность")}</dt>
              <dd className="font-mono">{formatDuration(summary.avgDurationMs, locale)}</dd>
            </div>
          </dl>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={t("По пользователям")} testId="agent-telemetry-by-user">
          <List empty={t("Нет данных за период.")}>
            {(usage.data?.byUser ?? []).map((u) => (
              <Row
                key={u.userRef}
                testId="telemetry-user-row"
                onClick={() => (setUser(u.userEmail ?? u.userRef), setPage(1))}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{u.userName ?? u.userEmail ?? u.userRef}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {u.userEmail ?? u.userRef} · {t("запусков {n}", { n: u.runsCount })}
                    {u.failedCount > 0 ? ` · ${t("ошибок {n}", { n: u.failedCount })}` : ""}
                  </p>
                </div>
                <span className="font-mono text-xs text-muted-foreground">{formatTokens(u.totalTokens, locale)} tok</span>
              </Row>
            ))}
          </List>
        </Card>

        <Card title={t("По моделям")} testId="agent-telemetry-by-model">
          <List empty={t("Нет данных за период.")}>
            {(usage.data?.byModel ?? []).map((m, idx) => (
              <Row key={`${m.modelProvider ?? ""}-${m.modelId ?? "none"}-${idx}`} testId="telemetry-model-row">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-sm">
                    {m.modelId ? `${m.modelProvider ?? ""}/${m.modelId}`.replace(/^\//, "") : t("модель не указана")}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {t("запусков {n}", { n: m.runsCount })} · {t("ходов {n}", { n: m.turnsCount })} · {t("инструментов {n}", { n: m.toolCallsCount })}
                  </p>
                </div>
                <span className="font-mono text-xs text-muted-foreground">{formatTokens(m.totalTokens, locale)} tok</span>
              </Row>
            ))}
          </List>
        </Card>
      </div>

      <Card title={t("Динамика по дням")} testId="agent-telemetry-daily">
        <List empty={t("Нет данных за период.")}>
          {(usage.data?.daily ?? []).slice(0, 14).map((d) => (
            <Row key={d.day} testId="telemetry-daily-row">
              <span className="w-28 shrink-0 font-mono text-xs">{d.day}</span>
              <span className="flex-1 text-xs text-muted-foreground">
                {t("запусков {n}", { n: d.runsCount })}
                {d.failedCount > 0 ? ` · ${t("ошибок {n}", { n: d.failedCount })}` : ""}
              </span>
              <span className="font-mono text-xs text-muted-foreground">{formatTokens(d.totalTokens, locale)} tok</span>
            </Row>
          ))}
        </List>
      </Card>

      <Card title={t("Сессии и запуски")} testId="agent-telemetry-runs">
        {runs.error ? <Notice tone="bad">{runs.error}</Notice> : null}
        <List testId="telemetry-runs-list" empty={t("Запусков этого агента пока нет.")}>
          {(runs.page?.data ?? []).map((r) => {
            const st = runStatusMeta(r.status);
            const actorLabel = r.userName
              ? `${r.userName} (${r.userEmail ?? r.userRef})`
              : (r.userEmail ?? r.userRef);
            return (
              <Row key={r.runId} testId="telemetry-run-row" onClick={() => onSelectRun(r.runId)}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {actorLabel}{" "}
                    <span className="font-mono text-xs text-muted-foreground">
                      v{r.agentVersion} · {r.runId}
                    </span>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.kind ?? "—"}
                    {r.spaceId ? ` · ${r.spaceId}` : ""}
                    {r.startedAt ? ` · ${fmt(r.startedAt)}` : ""}
                  </p>
                </div>
                <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
                  {formatTokens(r.totalTokens, locale)} tok · {formatDuration(r.durationMs, locale)}
                </span>
                {r.stale ? (
                  <Badge tone="warn" testId="run-stale">
                    {t("неактивен в Temporal")}
                  </Badge>
                ) : null}
                <Badge tone={st.tone} testId="run-status">
                  {t(st.label)}
                </Badge>
                {can("admin:runs:stop") && r.status === "running" ? (
                  <Button
                    variant="destructive"
                    className="px-3 py-1 text-xs"
                    data-testid="run-stop"
                    onClick={(e) => {
                      e.stopPropagation();
                      setStopping(r);
                    }}
                  >
                    {t("Стоп")}
                  </Button>
                ) : null}
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </Row>
            );
          })}
        </List>
        <div className="mt-3">
          <Pager page={runs.page as PageOf<unknown> | null} onPage={setPage} />
        </div>
      </Card>

      {stopping ? (
        <Confirm
          title={t("Остановить запуск?")}
          object={`${stopping.agentId} · ${stopping.runId}`}
          consequences={t(
            "В Temporal будет отправлен сигнал отмены запуска, а операция попадёт в журнал аудита.",
          )}
          action={t("Остановить")}
          onClose={() => setStopping(null)}
          onConfirm={async (reason) => {
            await api(`/admin/runs/${encodeURIComponent(stopping.runId)}/cancel`, {
              method: "POST",
              body: { reason },
            });
            await Promise.all([runs.reload(), usage.reload()]);
          }}
        />
      ) : null}
    </div>
  );
}
