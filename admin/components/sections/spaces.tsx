"use client";

import { useState } from "react";
import { ArrowLeft, ChevronRight, Layers } from "lucide-react";
import { api, ApiError, fmt, type Page as PageOf } from "@/lib/api";
import { useList, useOne } from "@/lib/use-list";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useT } from "@/lib/i18n";
import {
  buildSpaceQuery,
  formatQuotaBytes,
  spaceRoleLabel,
  spaceStatusMeta,
  type AdminSpaceCard,
  type AdminSpaceSummary,
  type SpaceStatus,
} from "@/lib/spaces";
import type { Can } from "@/components/console";
import { Choice } from "@/components/builder/controls";
import { Confirm } from "@/components/confirm";
import { Page } from "@/components/page";
import { Pager } from "@/components/pager";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, List, Notice, Pills, Row } from "@/components/ui/fields";

export function SpacesSection({ can }: { can: Can }) {
  const t = useT();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | SpaceStatus>("");
  const [orphaned, setOrphaned] = useState<"" | "true" | "false">("");
  const [page, setPage] = useState(1);

  const debouncedQ = useDebouncedValue(q, 250);

  const list = useList<AdminSpaceSummary>(
    "/admin/spaces",
    buildSpaceQuery({ q: debouncedQ, status, orphaned, page, limit: 25 }),
  );

  if (selectedId) {
    return (
      <SpaceCardView
        spaceId={selectedId}
        can={can}
        onBack={() => (setSelectedId(null), void list.reload())}
      />
    );
  }

  return (
    <Page
      testId="spaces"
      title={t("Пространства")}
      lead={t("Совместные рабочие пространства: состав, ростер и управление владельцем без доступа к перепискам и файлам.")}
    >
      <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
        <Field
          label={t("Поиск по названию, slug или владельцу")}
          value={q}
          onChange={(v) => (setQ(v), setPage(1))}
          testId="spaces-search"
        />
        <Pills
          value={status}
          onChange={(v) => (setStatus(v), setPage(1))}
          testId="spaces-status"
          options={[
            { value: "", label: t("все") },
            { value: "active", label: t("активные") },
            { value: "archived", label: t("архивные") },
          ]}
        />
      </div>

      <Pills
        value={orphaned}
        onChange={(v) => (setOrphaned(v), setPage(1))}
        testId="spaces-orphaned"
        options={[
          { value: "", label: t("любое владение") },
          { value: "true", label: t("осиротевшие") },
          { value: "false", label: t("с владельцем") },
        ]}
      />

      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}

      <List testId="spaces-list" empty={t("Совместных пространств не найдено.")}>
        {(list.page?.data ?? []).map((sp) => {
          const st = spaceStatusMeta(sp.status);
          return (
            <Row
              key={sp.id}
              testId="space-row"
              onClick={() => setSelectedId(sp.id)}
            >
              <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                <Layers className="h-4 w-4 text-muted-foreground" />
              </span>
              <div className="row-title min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {sp.title}{" "}
                  <span className="font-mono text-xs text-muted-foreground">
                    {sp.slug} · {sp.id}
                  </span>
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {sp.owner.name ? `${sp.owner.name} (${sp.owner.email})` : sp.owner.email}
                  {" · "}
                  {t("участников: {members}, агентов: {agents}, подключений: {connections}", {
                    members: sp.memberCount,
                    agents: sp.agentCount,
                    connections: sp.connectionCount,
                  })}
                  {" · "}
                  {formatQuotaBytes(sp.quotaBytes, t)}
                </p>
              </div>
              {sp.orphaned ? (
                <Badge tone="warn" testId="space-orphaned">
                  {t("Без владельца")}
                </Badge>
              ) : null}
              <Badge tone={st.tone} testId="space-status-badge">
                {t(st.label)}
              </Badge>
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </Row>
          );
        })}
      </List>

      <Pager page={list.page as PageOf<unknown> | null} onPage={setPage} />
    </Page>
  );
}

function SpaceCardView({
  spaceId,
  can,
  onBack,
}: {
  spaceId: string;
  can: Can;
  onBack: () => void;
}) {
  const t = useT();
  const one = useOne<AdminSpaceCard>(`/admin/spaces/${encodeURIComponent(spaceId)}`);
  const card = one.data;
  const [archiving, setArchiving] = useState(false);

  const canManage = can("admin:spaces:manage");

  return (
    <Page
      testId="space-card"
      title={card?.title ?? spaceId}
      lead={card ? `${card.slug} · ${card.id}` : t("Загрузка карточки пространства…")}
      actions={
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onBack} data-testid="space-back" className="px-2">
            <ArrowLeft className="h-4 w-4" /> {t("Назад")}
          </Button>
          {card && canManage && card.status === "active" ? (
            <Button
              variant="destructive"
              onClick={() => setArchiving(true)}
              data-testid="space-archive-btn"
            >
              {t("Архивировать")}
            </Button>
          ) : null}
        </div>
      }
    >
      {one.error ? <Notice tone="bad">{one.error}</Notice> : null}

      {card ? (
        <div className="space-y-6">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  {t("Владелец пространства")}
                </p>
                <p className="text-sm font-medium" data-testid="space-owner">
                  {card.owner.name ? `${card.owner.name} (${card.owner.email})` : card.owner.email}
                </p>
                {card.description ? (
                  <p className="text-sm text-muted-foreground">{card.description}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {card.orphaned ? (
                  <Badge tone="warn" testId="space-card-orphaned">
                    {t("Без владельца")}
                  </Badge>
                ) : null}
                <Badge tone={spaceStatusMeta(card.status).tone} testId="space-card-status">
                  {t(spaceStatusMeta(card.status).label)}
                </Badge>
                <Badge tone="muted">
                  {t("Квота: {quota}", { quota: formatQuotaBytes(card.quotaBytes, t) })}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  {fmt(card.createdAt)}
                </span>
              </div>
            </div>
          </Card>

          {canManage ? (
            <TransferOwnerCard
              spaceId={card.id}
              currentOwnerId={card.owner.id}
              onTransferred={() => void one.reload()}
            />
          ) : null}

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{t("Участники ({count})", { count: card.members.length })}</h3>
            <List testId="space-members-list" empty={t("Участников нет.")}>
              {card.members.map((mb) => (
                <Row key={mb.userId} testId="space-member-row">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {mb.name ?? mb.email}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {mb.email} · {mb.ref} · {mb.addedAt ? fmt(mb.addedAt) : ""}
                    </p>
                  </div>
                  {!mb.active ? <Badge tone="bad">{t("отключён")}</Badge> : null}
                  <Badge tone={mb.role === "owner" ? "ok" : "muted"}>
                    {t(spaceRoleLabel(mb.role))}
                  </Badge>
                </Row>
              ))}
            </List>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{t("Агенты ({count})", { count: card.agents.length })}</h3>
            <List testId="space-agents-list" empty={t("Агенты не прикреплены.")}>
              {card.agents.map((ag) => (
                <Row key={ag.agentId} testId="space-agent-row">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{ag.title}</p>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {ag.agentId}
                      {ag.currentVersion !== null ? ` · v${ag.currentVersion}` : ""}
                    </p>
                  </div>
                  <Badge tone={ag.status === "active" ? "ok" : "warn"}>
                    {ag.status}
                  </Badge>
                </Row>
              ))}
            </List>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">
              {t("Подключения ({count})", { count: card.connections.length })}
            </h3>
            <List testId="space-connections-list" empty={t("Подключения не прикреплены.")}>
              {card.connections.map((cn) => (
                <Row key={cn.connectionId} testId="space-connection-row">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{cn.title}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      <span className="font-mono">{cn.connectionId}</span> ·{" "}
                      {cn.allowedTools && cn.allowedTools.length > 0
                        ? cn.allowedTools.join(", ")
                        : t("все инструменты подключения")}
                    </p>
                  </div>
                  <Badge tone="muted">{cn.kind}</Badge>
                </Row>
              ))}
            </List>
          </section>
        </div>
      ) : null}

      {archiving && card ? (
        <Confirm
          title={t("Архивировать пространство?")}
          object={`${card.title} (${card.id})`}
          consequences={t(
            "Новые запуски в этом пространстве будут заблокированы, продление токенов остановится, а событие архивирования попадёт в аудит и runtime.",
          )}
          action={t("Архивировать")}
          onClose={() => setArchiving(false)}
          onConfirm={async (reason) => {
            await api(`/admin/spaces/${encodeURIComponent(card.id)}/archive`, {
              method: "POST",
              body: reason ? { reason } : {},
            });
            await one.reload();
          }}
        />
      ) : null}
    </Page>
  );
}

function TransferOwnerCard({
  spaceId,
  currentOwnerId,
  onTransferred,
}: {
  spaceId: string;
  currentOwnerId: number;
  onTransferred: () => void;
}) {
  const t = useT();
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const users = useList<{ id: number; email: string; name: string | null }>("/admin/users", {
    q: debouncedSearch.trim() || undefined,
    status: "active",
    sort: "-createdAt",
    limit: 10,
  });
  const [ownerId, setOwnerId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = (users.page?.data ?? []).filter((u) => u.id !== currentOwnerId);
  const selectedId =
    candidates.some((u) => String(u.id) === ownerId)
      ? ownerId
      : candidates[0]
        ? String(candidates[0].id)
        : "";

  const submit = async () => {
    const idNum = Number(selectedId);
    if (!Number.isInteger(idNum) || idNum <= 0) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/spaces/${encodeURIComponent(spaceId)}/transfer-owner`, {
        method: "POST",
        body: {
          ownerId: idNum,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      setReason("");
      onTransferred();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось передать владение"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="space-y-3" data-testid="space-transfer-owner">
        <p className="text-sm font-semibold">{t("Передача владения")}</p>
        <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
          <Field
            label={t("Поиск по имени или почте")}
            value={search}
            onChange={(v) => (setSearch(v), setOwnerId(""))}
            testId="space-transfer-search"
          />
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">
              {t("Новый владелец")}
            </label>
            {candidates.length > 0 ? (
              <Choice
                value={selectedId}
                onChange={setOwnerId}
                testId="space-transfer-select"
                className="h-9 w-full text-sm"
                options={candidates.map((u) => ({
                  value: String(u.id),
                  label: u.name ? `${u.name} (${u.email})` : u.email,
                }))}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{t("Нет доступных пользователей")}</p>
            )}
          </div>
          <Field
            label={t("Причина передачи (в аудит)")}
            value={reason}
            onChange={setReason}
            testId="space-transfer-reason"
          />
          <Button
            onClick={() => void submit()}
            disabled={busy || !selectedId}
            data-testid="space-transfer-submit"
          >
            {t("Передать")}
          </Button>
        </div>
        {error ? (
          <div data-testid="space-transfer-error">
            <Notice tone="bad">{error}</Notice>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
