"use client";

import { useState } from "react";
import { fmt, type Page as PageOf } from "@/lib/api";
import { useList } from "@/lib/use-list";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useT } from "@/lib/i18n";
import type { AuditRecordView } from "@/lib/observability";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Badge, Field, List, Notice, Row } from "@/components/ui/fields";

export function AuditSection() {
  const t = useT();
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [subjectType, setSubjectType] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);

  const debouncedActor = useDebouncedValue(actor, 250);
  const debouncedAction = useDebouncedValue(action, 250);
  const debouncedSubjectType = useDebouncedValue(subjectType, 250);
  const debouncedSubjectId = useDebouncedValue(subjectId, 250);
  const debouncedFrom = useDebouncedValue(from, 250);
  const debouncedTo = useDebouncedValue(to, 250);

  const list = useList<AuditRecordView>("/audit", {
    actor: debouncedActor.trim() || undefined,
    action: debouncedAction.trim() || undefined,
    subjectType: debouncedSubjectType.trim() || undefined,
    subjectId: debouncedSubjectId.trim() || undefined,
    from: debouncedFrom.trim() || undefined,
    to: debouncedTo.trim() || undefined,
    page,
    limit: 25,
  });

  return (
    <Page
      testId="audit"
      title={t("Журнал аудита")}
      lead={t("Записи административных и защитных операций с указанием исполнителя и причины.")}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label={t("Исполнитель (actor)")}
          value={actor}
          onChange={(v) => (setActor(v), setPage(1))}
          testId="audit-actor"
        />
        <Field
          label={t("Действие (action)")}
          value={action}
          onChange={(v) => (setAction(v), setPage(1))}
          testId="audit-action"
        />
        <Field
          label={t("Тип объекта")}
          value={subjectType}
          onChange={(v) => (setSubjectType(v), setPage(1))}
          testId="audit-subject-type"
        />
        <Field
          label={t("Идентификатор объекта")}
          value={subjectId}
          onChange={(v) => (setSubjectId(v), setPage(1))}
          testId="audit-subject-id"
        />
        <Field
          label={t("С даты (YYYY-MM-DD)")}
          value={from}
          onChange={(v) => (setFrom(v), setPage(1))}
          testId="audit-from"
        />
        <Field
          label={t("По дату (YYYY-MM-DD)")}
          value={to}
          onChange={(v) => (setTo(v), setPage(1))}
          testId="audit-to"
        />
      </div>

      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}

      <List testId="audit-list" empty={t("Записей аудита не найдено.")}>
        {(list.page?.data ?? []).map((r) => (
          <Row key={r.id} testId="audit-row">
            <span className="w-32 shrink-0 text-xs text-muted-foreground">
              {fmt(r.at)}
            </span>
            <Badge>{r.action}</Badge>
            <div className="min-w-0 flex-1">
              <p className="truncate font-mono text-xs">
                {r.actor} → {r.subjectType}:{r.subjectId}
              </p>
              {r.reason ? (
                <p className="truncate text-xs text-muted-foreground" data-testid="audit-reason">
                  {r.reason}
                </p>
              ) : null}
            </div>
          </Row>
        ))}
      </List>

      <Pager page={list.page as PageOf<unknown> | null} onPage={setPage} />
    </Page>
  );
}
