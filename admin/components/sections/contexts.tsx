"use client";

import { useMemo, useState } from "react";
import { ArrowLeft, BookMarked, Building2, CheckCircle2, Clock, FolderTree, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { api, ApiError, fmt } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useT } from "@/lib/i18n";
import type { Can } from "@/components/console";
import { Choice } from "@/components/builder/controls";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Pills, Row, Toggle } from "@/components/ui/fields";

export type ContextLevel = "thread" | "personal" | "space" | "department" | "company";
export type ContextSensitivity = "public" | "internal" | "confidential";

export interface AdminContextSummary {
  id: string;
  level: ContextLevel;
  scopeId: string;
  departmentName?: string;
  name: string;
  description: string;
  isDefault: boolean;
  verified: boolean;
  sensitivity?: ContextSensitivity;
  expiresAt?: string;
  expired?: boolean;
  memberCount: number;
  shareCount: number;
  createdBy: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface AdminContextMember {
  refType: "file" | "prefix" | "thread" | "context" | "dataset";
  refScope: string;
  refId: string;
  pinnedVersion?: string;
  label?: string;
  addedBy: string;
  addedAt: string;
}

export interface AdminContextShare {
  id: string;
  contextId: string;
  mode: "live" | "snapshot";
  targetType: "space" | "thread" | "user" | "department";
  targetId: string;
  grantedBy: string;
  expiresAt?: string;
  createdAt: string;
}

export interface AdminContextDetail extends AdminContextSummary {
  members: AdminContextMember[];
  shares?: AdminContextShare[];
}

export type IndexStatus = "queued" | "indexing" | "ready" | "failed" | "deleted";

export interface AdminContextSourceSummary {
  scope: string;
  sourceKind: "file" | "audio" | "image" | "table" | "thread" | "connection";
  sourceId: string;
  sourceLabel?: string;
  versionId: string;
  status: IndexStatus;
  chunkCount: number;
  verified: boolean;
  sensitivity: ContextSensitivity;
  expiresAt?: string;
  expired: boolean;
  updatedAt: string;
}

export interface TenantContextPolicy {
  blockConfidentialWithExternalTools: boolean;
  defaultSensitivity: ContextSensitivity;
  allowDepartmentPublishByUnitHead: boolean;
  defaultExpirationDays: number | null;
  allowExternalShare: boolean;
}

interface TenantPolicyView {
  deniedTools: string[];
  maxSteps: number | null;
  maxTokens: number | null;
  maxRunSeconds: number | null;
  contextPolicy: TenantContextPolicy;
  pv: number;
}

interface DepartmentItem {
  id: number;
  name: string;
  parentId: number | null;
}

export type ContextsTab = "all" | "company" | "department" | "space" | "expiring" | "sources" | "policy";

export function isContextExpired(expiresAt?: string | null, nowMs = Date.now()): boolean {
  if (!expiresAt) return false;
  const ts = Date.parse(expiresAt);
  return Number.isFinite(ts) && ts <= nowMs;
}

export function isExpiringWithinDays(expiresAt?: string | null, days = 30, nowMs = Date.now()): boolean {
  if (!expiresAt) return false;
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return false;
  return ts <= nowMs + days * 86_400_000;
}

export function filterContextsByTab(
  items: readonly AdminContextSummary[],
  tab: ContextsTab,
  query = "",
  nowMs = Date.now(),
): AdminContextSummary[] {
  const q = query.trim().toLowerCase();
  return items.filter((c) => {
    if (tab === "company" && c.level !== "company") return false;
    if (tab === "department" && c.level !== "department") return false;
    if (tab === "space" && c.level !== "space" && c.level !== "personal" && c.level !== "thread") return false;
    if (tab === "expiring" && !isExpiringWithinDays(c.expiresAt, 30, nowMs)) return false;
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.scopeId.toLowerCase().includes(q) ||
      (c.departmentName?.toLowerCase().includes(q) ?? false)
    );
  });
}

export function sensitivityTone(s?: ContextSensitivity): "ok" | "warn" | "bad" {
  if (s === "confidential") return "bad";
  if (s === "public") return "ok";
  return "warn";
}

export function sensitivityLabel(s?: ContextSensitivity): string {
  if (s === "confidential") return "Конфиденциально";
  if (s === "public") return "Публичный";
  return "Внутренний";
}

export function indexStatusTone(status: IndexStatus): "ok" | "warn" | "bad" | "muted" {
  switch (status) {
    case "ready":
      return "ok";
    case "queued":
    case "indexing":
      return "warn";
    case "failed":
      return "bad";
    case "deleted":
      return "muted";
  }
}

export function indexStatusLabel(status: IndexStatus): string {
  switch (status) {
    case "queued":
      return "В очереди";
    case "indexing":
      return "Индексация";
    case "ready":
      return "Готово";
    case "failed":
      return "Ошибка индексации";
    case "deleted":
      return "Удалено";
  }
}

export function levelLabel(level: ContextLevel): string {
  switch (level) {
    case "company":
      return "Компания";
    case "department":
      return "Департамент";
    case "space":
      return "Пространство";
    case "thread":
      return "Тред";
    case "personal":
      return "Личный";
  }
}

export interface CreateOrgContextDraft {
  level: "company" | "department";
  departmentId: string;
  name: string;
  description: string;
  verified: boolean;
  sensitivity: ContextSensitivity;
  expiresAt: string;
}

export function validateCreateOrgContext(
  draft: CreateOrgContextDraft,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  const name = draft.name.trim();
  if (!name) return { ok: false, error: "Введите название контекста" };
  if (draft.level === "department") {
    const deptId = Number(draft.departmentId);
    if (!Number.isInteger(deptId) || deptId <= 0) {
      return { ok: false, error: "Выберите департамент" };
    }
    return {
      ok: true,
      payload: {
        level: "department",
        departmentId: deptId,
        name,
        description: draft.description.trim(),
        verified: draft.verified,
        sensitivity: draft.sensitivity,
        ...(draft.expiresAt ? { expiresAt: new Date(`${draft.expiresAt}T23:59:59.000Z`).toISOString() } : {}),
      },
    };
  }
  return {
    ok: true,
    payload: {
      level: "company",
      name,
      description: draft.description.trim(),
      verified: draft.verified,
      sensitivity: draft.sensitivity,
      ...(draft.expiresAt ? { expiresAt: new Date(`${draft.expiresAt}T23:59:59.000Z`).toISOString() } : {}),
    },
  };
}

/**
 * Metadata-only Context Governance console section (`/contexts`, Stage 5 Task 5.1).
 * Never displays document text, excerpts, or embeddings.
 */
export function ContextsSection({ can }: { can: Can }) {
  const t = useT();
  const canCurate = can("admin:contexts:curate");
  const canReadPolicy = can("admin:policy:read");
  const canUpdatePolicy = can("admin:policy:update");

  const [tab, setTab] = useState<ContextsTab>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const list = useOne<{ contexts: AdminContextSummary[]; scope: { kind: "all" } | { kind: "departments"; departmentIds: number[] } }>(
    "/admin/contexts?includeArchived=false",
  );
  const depts = useOne<{ departments?: DepartmentItem[]; data?: DepartmentItem[] }>("/admin/departments");
  const deptList: DepartmentItem[] = useMemo(() => {
    const raw = depts.data?.departments ?? depts.data?.data ?? [];
    if (list.data?.scope.kind === "departments") {
      const allowed = new Set(list.data.scope.departmentIds);
      return raw.filter((d) => allowed.has(d.id));
    }
    return raw;
  }, [depts.data, list.data]);

  const debouncedQuery = useDebouncedValue(query, 250);
  const filtered = useMemo(
    () => filterContextsByTab(list.data?.contexts ?? [], tab, debouncedQuery),
    [list.data, tab, debouncedQuery],
  );

  if (selectedId) {
    return (
      <ContextDetailView
        contextId={selectedId}
        canCurate={canCurate}
        onBack={() => {
          setSelectedId(null);
          void list.reload();
        }}
      />
    );
  }

  const isDeptScoped = list.data?.scope.kind === "departments";

  return (
    <Page
      testId="contexts"
      title={t("Контексты")}
      lead={t("База знаний компании и департаментов: верификация, уровни доступа и сроки актуальности без доступа к текстам документов.")}
      actions={
        canCurate && !creating ? (
          <Button onClick={() => (setMsg(null), setCreating(true))} data-testid="contexts-create-open">
            <Plus className="h-4 w-4" /> {t("Создать контекст")}
          </Button>
        ) : null
      }
    >
      {msg ? (
        <Notice tone="ok" testId="contexts-msg">
          {msg}
        </Notice>
      ) : null}
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      {isDeptScoped ? (
        <Notice tone="ok" testId="contexts-dept-scope-notice">
          {t("Показаны только контексты вашего подразделения и вложенных отделов.")}
        </Notice>
      ) : null}

      <Pills<ContextsTab>
        value={tab}
        onChange={(v) => setTab(v || "all")}
        testId="contexts-tabs"
        options={[
          { value: "all", label: t("Все") },
          ...(!isDeptScoped ? [{ value: "company" as const, label: t("Компания") }] : []),
          { value: "department", label: t("Департаменты") },
          ...(!isDeptScoped ? [{ value: "space" as const, label: t("Пространства") }] : []),
          { value: "expiring", label: t("Истекающие") },
          { value: "sources", label: t("Источники") },
          ...(canReadPolicy ? [{ value: "policy" as const, label: t("Политика данных") }] : []),
        ]}
      />

      {creating ? (
        <CreateOrgContextCard
          departments={deptList}
          allowCompany={!isDeptScoped}
          onCreated={async () => {
            setCreating(false);
            setMsg(t("Организационный контекст создан."));
            await list.reload();
          }}
          onCancel={() => setCreating(false)}
        />
      ) : null}

      {tab === "sources" ? (
        <SourcesMetadataTab canCurate={canCurate} onNotice={setMsg} />
      ) : tab === "policy" && canReadPolicy ? (
        <ContextPolicyTab canUpdate={canUpdatePolicy} onNotice={setMsg} />
      ) : (
        <>
          <Field
            label={t("Поиск по названию, отделу или области")}
            value={query}
            onChange={setQuery}
            testId="contexts-search"
          />
          <List testId="contexts-list" empty={t("Контекстов по выбранному фильтру не найдено.")}>
            {filtered.map((ctx) => {
              const expired = ctx.expired || isContextExpired(ctx.expiresAt);
              return (
                <Row key={ctx.id} testId="context-row" onClick={() => setSelectedId(ctx.id)}>
                  <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                    {ctx.level === "company" ? (
                      <Building2 className="h-4 w-4 text-muted-foreground" />
                    ) : ctx.level === "department" ? (
                      <FolderTree className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <BookMarked className="h-4 w-4 text-muted-foreground" />
                    )}
                  </span>
                  <div className="row-title min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {ctx.name}
                      {ctx.departmentName ? (
                        <span className="ms-2 text-xs font-normal text-muted-foreground">{ctx.departmentName}</span>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {t(levelLabel(ctx.level))} · {ctx.scopeId} · {t("материалов: {n}", { n: ctx.memberCount })}
                      {ctx.expiresAt ? ` · ${t("до {date}", { date: fmt(ctx.expiresAt) })}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ctx.verified && !expired ? (
                      <Badge tone="ok" testId="context-verified-badge">
                        <CheckCircle2 className="me-1 inline h-3 w-3" />
                        {t("Проверено")}
                      </Badge>
                    ) : null}
                    {expired ? (
                      <Badge tone="bad" testId="context-expired-badge">
                        <Clock className="me-1 inline h-3 w-3" />
                        {t("Устарело")}
                      </Badge>
                    ) : null}
                    <Badge tone={sensitivityTone(ctx.sensitivity)}>{t(sensitivityLabel(ctx.sensitivity))}</Badge>
                  </div>
                </Row>
              );
            })}
          </List>
        </>
      )}
    </Page>
  );
}

function CreateOrgContextCard({
  departments,
  allowCompany,
  onCreated,
  onCancel,
}: {
  departments: DepartmentItem[];
  allowCompany: boolean;
  onCreated: () => Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<CreateOrgContextDraft>({
    level: allowCompany ? "company" : "department",
    departmentId: departments[0] ? String(departments[0].id) : "",
    name: "",
    description: "",
    verified: true,
    sensitivity: "internal",
    expiresAt: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const check = validateCreateOrgContext(draft);
    if (!check.ok) {
      setError(t(check.error));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api("/admin/contexts", { method: "POST", body: check.payload });
      await onCreated();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card testId="contexts-create-card">
      <h3 className="text-sm font-medium">{t("Новый корпоративный контекст")}</h3>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="grid gap-1.5 text-xs">
          {t("Уровень")}
          <Choice<"company" | "department">
            value={draft.level}
            disabled={busy || !allowCompany}
            testId="create-context-level"
            className="w-full justify-between"
            options={[
              ...(allowCompany ? [{ value: "company" as const, label: t("Компания") }] : []),
              { value: "department", label: t("Департамент") },
            ]}
            onChange={(level) => setDraft({ ...draft, level })}
          />
        </label>

        {draft.level === "department" ? (
          <label className="grid gap-1.5 text-xs">
            {t("Департамент")}
            <Choice<string>
              value={draft.departmentId}
              disabled={busy || departments.length === 0}
              testId="create-context-department"
              className="w-full justify-between"
              options={departments.map((d) => ({ value: String(d.id), label: d.name }))}
              onChange={(departmentId) => setDraft({ ...draft, departmentId })}
            />
          </label>
        ) : (
          <label className="grid gap-1.5 text-xs">
            {t("Конфиденциальность")}
            <Choice<ContextSensitivity>
              value={draft.sensitivity}
              disabled={busy}
              testId="create-context-sensitivity"
              className="w-full justify-between"
              options={[
                { value: "public", label: t("Публичный") },
                { value: "internal", label: t("Внутренний") },
                { value: "confidential", label: t("Конфиденциально") },
              ]}
              onChange={(sensitivity) => setDraft({ ...draft, sensitivity })}
            />
          </label>
        )}

        <Field
          label={t("Название контекста")}
          value={draft.name}
          onChange={(name) => setDraft({ ...draft, name })}
          testId="create-context-name"
        />
        <Field
          label={t("Срок актуальности (ГГГГ-ММ-ДД, необязательно)")}
          value={draft.expiresAt}
          onChange={(expiresAt) => setDraft({ ...draft, expiresAt })}
          testId="create-context-expires"
        />
      </div>

      {draft.level === "department" ? (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <label className="grid gap-1.5 text-xs">
            {t("Конфиденциальность")}
            <Choice<ContextSensitivity>
              value={draft.sensitivity}
              disabled={busy}
              testId="create-context-sensitivity"
              className="w-full justify-between"
              options={[
                { value: "public", label: t("Публичный") },
                { value: "internal", label: t("Внутренний") },
                { value: "confidential", label: t("Конфиденциально") },
              ]}
              onChange={(sensitivity) => setDraft({ ...draft, sensitivity })}
            />
          </label>
          <Field
            label={t("Описание")}
            value={draft.description}
            onChange={(description) => setDraft({ ...draft, description })}
            testId="create-context-description"
          />
        </div>
      ) : (
        <div className="mt-4">
          <Field
            label={t("Описание")}
            value={draft.description}
            onChange={(description) => setDraft({ ...draft, description })}
            testId="create-context-description"
          />
        </div>
      )}

      <div className="mt-4 flex items-center gap-2">
        <Toggle
          checked={draft.verified}
          disabled={busy}
          testId="create-context-verified"
          onChange={(verified) => setDraft({ ...draft, verified })}
        />
        <span className="text-xs">{t("Отметить как проверенный источник")}</span>
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void submit()} data-testid="create-context-submit">
          {t("Создать")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          {t("Отмена")}
        </Button>
      </div>
    </Card>
  );
}

function ContextDetailView({
  contextId,
  canCurate,
  onBack,
}: {
  contextId: string;
  canCurate: boolean;
  onBack: () => void;
}) {
  const t = useT();
  const detail = useOne<{ context: AdminContextDetail }>(`/admin/contexts/${encodeURIComponent(contextId)}`);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expiresInput, setExpiresInput] = useState<string | null>(null);

  const ctx = detail.data?.context;

  const patch = async (body: Record<string, unknown>, doneMsg: string) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/contexts/${encodeURIComponent(contextId)}`, { method: "PATCH", body });
      setMsg(doneMsg);
      setExpiresInput(null);
      await detail.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };

  const revokeShare = async (shareId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/contexts/${encodeURIComponent(contextId)}/shares/${encodeURIComponent(shareId)}`, {
        method: "DELETE",
      });
      setMsg(t("Доступ отозван."));
      await detail.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      testId="context-detail"
      title={ctx?.name ?? t("Контекст")}
      lead={ctx ? `${t(levelLabel(ctx.level))} · ${ctx.scopeId}` : ""}
      actions={
        <Button variant="outline" onClick={onBack} data-testid="context-detail-back">
          <ArrowLeft className="h-4 w-4" /> {t("Назад к списку")}
        </Button>
      }
    >
      {msg ? <Notice tone="ok">{msg}</Notice> : null}
      {detail.error ? <Notice tone="bad">{detail.error}</Notice> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}

      {ctx ? (
        <>
          <Card testId="context-curation-card">
            <h3 className="text-sm font-medium">{t("Параметры курации")}</h3>
            <div className="mt-4 grid gap-4 md:grid-cols-3">
              <div className="flex items-center gap-2">
                <Toggle
                  checked={ctx.verified}
                  disabled={!canCurate || busy}
                  testId="detail-verified-toggle"
                  onChange={(verified) => void patch({ verified }, t("Статус проверки обновлён."))}
                />
                <span className="text-xs">{t("Проверено")}</span>
              </div>

              <label className="grid gap-1.5 text-xs">
                {t("Конфиденциальность")}
                <Choice<ContextSensitivity>
                  value={ctx.sensitivity ?? "internal"}
                  disabled={!canCurate || busy}
                  testId="detail-sensitivity"
                  className="w-full justify-between"
                  options={[
                    { value: "public", label: t("Публичный") },
                    { value: "internal", label: t("Внутренний") },
                    { value: "confidential", label: t("Конфиденциально") },
                  ]}
                  onChange={(sensitivity) => void patch({ sensitivity }, t("Уровень конфиденциальности обновлён."))}
                />
              </label>

              <div className="grid gap-1.5">
                <Field
                  label={t("Срок актуальности (ГГГГ-ММ-ДД)")}
                  value={expiresInput ?? (ctx.expiresAt ? ctx.expiresAt.slice(0, 10) : "")}
                  onChange={setExpiresInput}
                  testId="detail-expires-at"
                />
                {canCurate ? (
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      disabled={busy || expiresInput === null}
                      onClick={() =>
                        void patch(
                          {
                            expiresAt: expiresInput?.trim()
                              ? new Date(`${expiresInput.trim()}T23:59:59.000Z`).toISOString()
                              : null,
                          },
                          t("Срок актуальности обновлён."),
                        )
                      }
                    >
                      {t("Сохранить срок")}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          </Card>

          <Card testId="context-members-card">
            <h3 className="text-sm font-medium">{t("Состав контекста (только метаданные)")}</h3>
            <List testId="context-members-list" empty={t("В контексте пока нет материалов.")}>
              {ctx.members.map((m) => (
                <Row key={`${m.refType}:${m.refScope}:${m.refId}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{m.label || m.refId}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {m.refType} · {m.refScope} · {m.refId}
                    </p>
                  </div>
                </Row>
              ))}
            </List>
          </Card>

          <Card testId="context-shares-card">
            <h3 className="text-sm font-medium">{t("Активные доступы")}</h3>
            <List testId="context-shares-list" empty={t("Активных выданных доступов нет.")}>
              {(ctx.shares ?? []).map((sh) => (
                <Row key={sh.id}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {sh.targetType}:{sh.targetId}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {sh.mode === "snapshot" ? t("Снимок") : t("Живая ссылка")} · {fmt(sh.createdAt)}
                      {sh.expiresAt ? ` · ${t("до {date}", { date: fmt(sh.expiresAt) })}` : ""}
                    </p>
                  </div>
                  {canCurate ? (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void revokeShare(sh.id)}
                      data-testid={`revoke-share-${sh.id}`}
                    >
                      <Trash2 className="me-1 h-3.5 w-3.5" />
                      {t("Отозвать")}
                    </Button>
                  ) : null}
                </Row>
              ))}
            </List>
          </Card>
        </>
      ) : null}
    </Page>
  );
}

function SourcesMetadataTab({ canCurate, onNotice }: { canCurate: boolean; onNotice: (msg: string) => void }) {
  const t = useT();
  const sources = useOne<{ sources: AdminContextSourceSummary[] }>("/admin/contexts/sources");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const curate = async (
    s: AdminContextSourceSummary,
    patch: { verified?: boolean; sensitivity?: ContextSensitivity; expiresAt?: string | null },
  ) => {
    const k = `${s.scope}:${s.sourceKind}:${s.sourceId}`;
    setBusyKey(k);
    setError(null);
    try {
      await api("/admin/contexts/sources", {
        method: "PATCH",
        body: { scope: s.scope, sourceKind: s.sourceKind, sourceId: s.sourceId, ...patch },
      });
      onNotice(t("Метаданные источника обновлены."));
      await sources.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <Card testId="context-sources-card">
      <h3 className="text-sm font-medium">{t("Источники контекста (без содержимого)")}</h3>
      {sources.error ? <Notice tone="bad">{sources.error}</Notice> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <List testId="context-sources-list" empty={t("Проиндексированных источников пока нет.")}>
        {(sources.data?.sources ?? []).map((s) => {
          const key = `${s.scope}:${s.sourceKind}:${s.sourceId}`;
          const isBusy = busyKey === key;
          return (
            <Row key={key} testId="context-source-row">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{s.sourceLabel ?? s.sourceId}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {s.scope} · {s.sourceKind} · {fmt(s.updatedAt)}
                  {s.expiresAt ? ` · ${t("до {date}", { date: fmt(s.expiresAt) })}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={indexStatusTone(s.status)} testId={`context-source-status-${s.status}`}>
                  {t(indexStatusLabel(s.status))}
                </Badge>
                {s.expired ? <Badge tone="bad">{t("Устарело")}</Badge> : null}
                <Badge tone={sensitivityTone(s.sensitivity)}>{t(sensitivityLabel(s.sensitivity))}</Badge>
                {canCurate ? (
                  <>
                    {s.sensitivity !== "confidential" && ["file","image","table"].includes(s.sourceKind) && (
                      <Button variant="outline" disabled={isBusy}
                        onClick={()=>void curate(s,{sensitivity:s.sensitivity==="public"?"internal":"public"})}>
                        {s.sensitivity==="public"?t("Сделать внутренним"):t("Отметить как публичный")}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      disabled={isBusy}
                      onClick={() => void curate(s, { verified: !s.verified })}
                    >
                      {s.verified ? t("Снять проверку") : t("Подтвердить")}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() =>
                        void curate(s, {
                          sensitivity: s.sensitivity === "confidential" ? "internal" : "confidential",
                        })
                      }
                    >
                      <ShieldAlert className="me-1 h-3.5 w-3.5" />
                      {s.sensitivity === "confidential" ? t("Сделать внутренним") : t("Сделать конфиденциальным")}
                    </Button>
                  </>
                ) : null}
              </div>
            </Row>
          );
        })}
      </List>
    </Card>
  );
}

function ContextPolicyTab({ canUpdate, onNotice }: { canUpdate: boolean; onNotice: (msg: string) => void }) {
  const t = useT();
  const pol = useOne<TenantPolicyView>("/policy");
  const [draft, setDraft] = useState<TenantContextPolicy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (pol.error) return <Notice tone="bad">{pol.error}</Notice>;
  if (!pol.data) return null;

  const saved = pol.data;
  const form = draft ?? saved.contextPolicy;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await api<TenantPolicyView>("/policy", {
        method: "PUT",
        body: {
          deniedTools: saved.deniedTools,
          maxSteps: saved.maxSteps,
          maxTokens: saved.maxTokens,
          maxRunSeconds: saved.maxRunSeconds,
          contextPolicy: form,
        },
      });
      pol.setData(updated);
      setDraft(null);
      onNotice(t("Политика данных контекста сохранена."));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось сохранить"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Card testId="context-policy-card">
      <h3 className="text-sm font-medium">{t("Политика данных и конфиденциальности")}</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("Правила применяются ко всем запускам помощников организации и сразу доставляются в рабочий контур.")}
      </p>

      <div className="mt-4 grid gap-4">
        <div className="flex items-center justify-between gap-4">
          <div><p className="text-sm font-medium">{t("Внешний обмен файлами")}</p>
            <p className="text-xs text-muted-foreground">{t("По умолчанию для скачивания нужен одноразовый код из письма. Отключение блокирует и существующие внешние ссылки.")}</p>
          </div>
          <Toggle checked={form.allowExternalShare} disabled={!canUpdate || busy} testId="policy-external-share"
            onChange={(allowExternalShare) => setDraft({ ...form, allowExternalShare })} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">{t("Исключать конфиденциальные материалы при работе внешних инструментов")}</p>
            <p className="text-xs text-muted-foreground">
              {t("При наличии внешних подключений документы с меткой «Конфиденциально» скрываются на стороне сервера.")}
            </p>
          </div>
          <Toggle
            checked={form.blockConfidentialWithExternalTools}
            disabled={!canUpdate || busy}
            testId="policy-block-confidential"
            onChange={(blockConfidentialWithExternalTools) => setDraft({ ...form, blockConfidentialWithExternalTools })}
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">{t("Разрешить руководителям отделов публикацию в свой департамент")}</p>
            <p className="text-xs text-muted-foreground">
              {t("Руководители подразделений смогут создавать и курировать контексты строго внутри своего поддерева.")}
            </p>
          </div>
          <Toggle
            checked={form.allowDepartmentPublishByUnitHead}
            disabled={!canUpdate || busy}
            testId="policy-allow-unit-head"
            onChange={(allowDepartmentPublishByUnitHead) => setDraft({ ...form, allowDepartmentPublishByUnitHead })}
          />
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <label className="grid gap-1.5 text-xs">
            {t("Конфиденциальность новых материалов по умолчанию")}
            <Choice<ContextSensitivity>
              value={form.defaultSensitivity}
              disabled={!canUpdate || busy}
              testId="policy-default-sensitivity"
              className="w-full justify-between"
              options={[
                { value: "public", label: t("Публичный") },
                { value: "internal", label: t("Внутренний") },
                { value: "confidential", label: t("Конфиденциально") },
              ]}
              onChange={(defaultSensitivity) => setDraft({ ...form, defaultSensitivity })}
            />
          </label>

          <Field
            label={t("Срок актуальности по умолчанию (дней, пусто — без срока)")}
            value={form.defaultExpirationDays !== null ? String(form.defaultExpirationDays) : ""}
            onChange={(v) => {
              const trimmed = v.trim();
              if (!trimmed) {
                setDraft({ ...form, defaultExpirationDays: null });
              } else {
                const n = Number(trimmed);
                if (Number.isInteger(n) && n >= 1 && n <= 3650) {
                  setDraft({ ...form, defaultExpirationDays: n });
                }
              }
            }}
            testId="policy-default-expiration"
          />
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {canUpdate ? (
        <div className="mt-4 flex gap-2">
          <Button disabled={busy || !draft} onClick={() => void save()} data-testid="policy-save">
            {t("Сохранить политику")}
          </Button>
          {draft ? (
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              {t("Отмена")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
    <FilePolicy canUpdate={canUpdate} onNotice={onNotice} />
    </>
  );
}
function FilePolicy({canUpdate,onNotice}:{canUpdate:boolean;onNotice:(msg:string)=>void}){
  const t=useT();
  const settings=useOne<{links:boolean;domains:string[];maxDays:number}>("/file-shares/policy");
  const events=useOne<{at:string;kind:string;name:string;sender:number;email?:string;recipient?:number;mode:string}[]>("/file-shares/audit");
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState("");
  const [error,setError]=useState("");
  if(!settings.data)return settings.error?<Notice tone="bad">{settings.error}</Notice>:null;
  return <Card testId="file-policy">
    <h3 className="mb-3 text-sm font-medium">{t("Ограничения внешних ссылок")}</h3>
    <form className="grid gap-3 text-sm" onSubmit={async e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      setBusy(true);setError("");
      try {
        const domains=String(data.get("domains")).trim().split(/[\s,;]+/).filter(Boolean);
        const links=data.has("links");
        if(links&&domains.length)throw Error(t("При ограничении доменов отключите публичные ссылки."));
        await api("/file-shares/policy",{method:"PUT",body:{links,domains,maxDays:Number(data.get("days"))}});
        await settings.reload();onNotice(t("Настройки сохранены"));
      }catch(e){setError(e instanceof Error?e.message:t("Не удалось сохранить"))}finally{setBusy(false)}
    }}>
      <label><input type="checkbox" className="me-2" name="links" disabled={!canUpdate} defaultChecked={settings.data.links}/>{t("Ссылки без кода для публичных файлов")}</label>
      <label>{t("Максимальный срок в днях")} <input className="w-20 rounded border bg-background p-1" disabled={!canUpdate} defaultValue={settings.data.maxDays} name="days" type="number" min={1} max={365} required/></label>
      <label>{t("Разрешённые домены через запятую. Пусто — все домены.")}
        <input className="mt-1 w-full rounded border bg-background p-2" disabled={!canUpdate} defaultValue={settings.data.domains.join(", ")} name="domains" placeholder="example.com" /></label>
      {error && <Notice tone="bad">{error}</Notice>}
      {canUpdate && <div><Button type="submit" disabled={busy}>{t("Сохранить ограничения")}</Button></div>}
    </form>
    <details className="mt-4 text-sm"><summary className="cursor-pointer">{t("Журнал обмена файлами · последние 250 действий")}</summary>
      <input className="my-2 w-full rounded border bg-background p-2" placeholder={t("Файл, адрес, пользователь или действие")} value={filter} onChange={e=>setFilter(e.target.value)}/>
      {events.error && <Notice tone="bad">{events.error}</Notice>}
      <div className="max-h-96 overflow-auto">{events.data?.filter(row=>JSON.stringify(row).toLowerCase().includes(filter.toLowerCase())).map((row,i)=><div key={i} className="border-b py-2 text-xs break-words">
        {new Date(row.at).toLocaleString()} · {row.kind} · {row.name} · #{row.sender} → {row.email||row.recipient||row.mode}
      </div>)}</div>
    </details>
  </Card>;
}
