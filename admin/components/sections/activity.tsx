"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { api, fmt, type Page as PageOf } from "@/lib/api";
import { useList } from "@/lib/use-list";
import { useT } from "@/lib/i18n";
import {
  formatDuration,
  formatTokens,
  runStatusMeta,
  type AgentRunView,
} from "@/lib/observability";
import type { Can } from "@/components/console";
import { Confirm } from "@/components/confirm";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Button } from "@/components/ui/button";
import { Badge, Field, List, Notice, Pills, Row } from "@/components/ui/fields";
import { RunTraceView } from "./run-trace";

export function ActivitySection({ can }: { can: Can }) {
  const t = useT();
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [userId, setUserId] = useState("");
  const [agentId, setAgentId] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const [status, setStatus] = useState<"" | "running" | "completed" | "failed" | "cancelled">("");
  const [page, setPage] = useState(1);
  const [stopping, setStopping] = useState<AgentRunView | null>(null);

  const list = useList<AgentRunView>("/admin/runs", {
    userId: userId.trim() || undefined,
    agentId: agentId.trim() || undefined,
    spaceId: spaceId.trim() || undefined,
    status: status || undefined,
    page,
    limit: 25,
  });

  if (selectedRun) {
    return (
      <RunTraceView
        runId={selectedRun}
        can={can}
        onBack={() => (setSelectedRun(null), void list.reload())}
        onSelectRun={setSelectedRun}
        onStopped={() => void list.reload()}
      />
    );
  }

  return (
    <Page
      testId="activity"
      title={t("Активность")}
      lead={t("Активные и недавние запуски агентов (только метаданные Tier 1).")}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label={t("Пользователь (id или user:id)")}
          value={userId}
          onChange={(v) => (setUserId(v), setPage(1))}
          testId="activity-user"
        />
        <Field
          label={t("Агент")}
          value={agentId}
          onChange={(v) => (setAgentId(v), setPage(1))}
          testId="activity-agent"
        />
        <Field
          label={t("Пространство")}
          value={spaceId}
          onChange={(v) => (setSpaceId(v), setPage(1))}
          testId="activity-space"
        />
      </div>

      <Pills
        value={status}
        onChange={(v) => (setStatus(v), setPage(1))}
        testId="activity-status"
        options={[
          { value: "", label: t("все") },
          { value: "running", label: t("идёт") },
          { value: "completed", label: t("завершён") },
          { value: "failed", label: t("ошибка") },
          { value: "cancelled", label: t("остановлен") },
        ]}
      />

      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}

      <List testId="activity-list" empty={t("Запусков пока нет.")}>
        {(list.page?.data ?? []).map((r) => {
          const st = runStatusMeta(r.status);
          return (
            <Row
              key={r.runId}
              testId="activity-row"
              onClick={() => setSelectedRun(r.runId)}
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {r.agentId}{" "}
                  <span className="font-mono text-xs text-muted-foreground">
                    v{r.agentVersion} · {r.runId}
                  </span>
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {r.userEmail ?? r.userRef}
                  {r.kind ? ` · ${r.kind}` : ""}
                  {r.spaceId ? ` · ${r.spaceId}` : ""}
                  {r.startedAt ? ` · ${fmt(r.startedAt)}` : ""}
                </p>
              </div>
              <span className="hidden text-xs text-muted-foreground sm:inline">
                {formatTokens(r.totalTokens)} tok · {formatDuration(r.durationMs)}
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

      <Pager page={list.page as PageOf<unknown> | null} onPage={setPage} />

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
            await list.reload();
          }}
        />
      ) : null}
    </Page>
  );
}
