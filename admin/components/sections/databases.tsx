"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { Confirm } from "@/components/confirm";
import { DbIcon, ENGINE_LABEL } from "@/components/db-icon";
import { Button } from "@/components/ui/button";
import { Badge, Notice } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { useList } from "@/lib/use-list";
import { ConnectionCard, CreateConnection } from "./tools";
import { DatabaseWizard } from "@/components/database-wizard";
import type { RoleRow } from "./roles";
import { useT } from "@/lib/i18n";

type Cell = "none" | "read" | "full" | "custom";
interface Db {
  id: string;
  title: string;
  engine: string;
  url: string;
  status: "open" | "closed";
  lastError: string | null;
  tools: { name: string; description: string | null; riskClass: string | null }[];
  readTools: number;
  unclassified: number;
  access: Record<string, Cell>;
}
interface Overview {
  databases: Db[];
  roles: { id: number; name: string }[];
}

export function DatabasesSection({ can }: { can: Can }) {
  const t = useT();
  const o = useOne<Overview>("/admin/databases");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [openDb, setOpenDb] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Db | null>(null);
  const [creating, setCreating] = useState<false | "wizard" | "manual">(false);
  const roleRows = useList<RoleRow>("/admin/roles", { limit: 200 });
  const d = o.data;

  if (creating === "manual") return <CreateConnection kind="database" onBack={() => (setCreating(false), void o.reload())} />;
  if (creating === "wizard")
    return (
      <DatabaseWizard
        onBack={() => (setCreating(false), void o.reload())}
        onManual={() => setCreating("manual")}
        onDone={(id) => {
          setCreating(false);
          void o.reload();
          setOpenDb(id);
        }}
      />
    );
  if (openDb) return <ConnectionCard id={openDb} can={can} roles={roleRows.page?.data ?? []} reloadRoles={roleRows.reload} onBack={() => (setOpenDb(null), void o.reload())} />;
  if (!d)
    return (
      <Page testId="databases" title={t("Базы данных")} lead={o.error ?? t("Загрузка…")}>
        {null}
      </Page>
    );
  return (
    <Page
      testId="databases"
      title={t("Базы данных")}
      actions={
        can("admin:connections:create") ? (
          <Button onClick={() => setCreating("wizard")} data-testid="database-create-open">
            <Plus className="h-4 w-4" /> {t("База данных")}
          </Button>
        ) : null
      }
      lead={t(
        "Базы, подключённые через MCP Toolbox. Карточка базы — инструменты и классы риска. Доступ ролей — в карточке роли: «чтение» — все инструменты класса «чтение», «полный» — все инструменты базы; запись и необратимые действия всё равно идут через согласование.",
      )}
    >
      {msg ? (
        <Notice tone={msg.tone} testId="databases-msg">
          {msg.text}
        </Notice>
      ) : null}

      {d.databases.length === 0 ? (
        <Notice testId="databases-empty">{t("Баз пока нет. Добавьте подключение кнопкой «База данных».")}</Notice>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border bg-card" data-testid="databases-list">
          {d.databases.map((db, i) => (
            <div
              key={db.id}
              role="button"
              tabIndex={0}
              onClick={() => setOpenDb(db.id)}
              onKeyDown={(e) => e.key === "Enter" && setOpenDb(db.id)}
              className={cn("group flex cursor-pointer items-center gap-4 px-5 py-4 transition-colors duration-500 hover:bg-white/[0.03]", i < d.databases.length - 1 && "border-b border-border")}
              data-testid="database-row"
              data-db={db.id}
            >
              <DbIcon engine={db.engine} className="h-10 w-10" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-[15px] font-medium">{db.title}</p>
                  {db.status === "closed" ? <Badge tone="bad">{t("закрыта")}</Badge> : null}
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {ENGINE_LABEL[db.engine] ? t(ENGINE_LABEL[db.engine]) : db.engine} · mcp:{db.id} · {db.url}
                </p>
              </div>
              <p className="hidden text-xs text-muted-foreground sm:block">
                {t("{n} инстр. · {read} на чтение", { n: db.tools.length, read: db.readTools })}
                {db.unclassified ? <span className="text-amber-300"> · {t("{n} без класса", { n: db.unclassified })}</span> : null}
              </p>
              {can("admin:connections:delete") ? (
                <button
                  type="button"
                  title={t("Удалить подключение")}
                  aria-label={t("Удалить {name}", { name: db.title })}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRemoving(db);
                  }}
                  className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground opacity-60 transition-[opacity,color,background-color] duration-500 hover:bg-red-500/10 hover:text-red-300 group-hover:opacity-100"
                  data-testid="database-delete"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              ) : null}
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </div>
          ))}
        </div>
      )}

      {removing ? (
        <Confirm
          title={t("Удалить подключение к базе?")}
          object={`${removing.title} (mcp:${removing.id}, ${ENGINE_LABEL[removing.engine] ? t(ENGINE_LABEL[removing.engine]) : removing.engine})`}
          consequences={t(
            "Подключение, его инструменты и права всех ролей на них будут удалены; идущие запуски потеряют инструменты базы. Сама база и секрет в vault не затрагиваются. Подключение, которое использует опубликованный агент, удалить нельзя.",
          )}
          action={t("Удалить")}
          onClose={() => setRemoving(null)}
          onConfirm={async (reason) => {
            const r = await api<{ revokedGrants: number }>(`/connections/${encodeURIComponent(removing.id)}`, { method: "DELETE", body: { reason } }).catch((e: unknown) => {
              if (e instanceof ApiError && e.code === "connection_in_use")
                throw new ApiError(e.status, e.code, t("Базу использует опубликованный агент ({agent}). Сначала уберите её из спеки агента или закройте подключение.", { agent: e.message.replace(/^.*?:\s*/, "") }));
              throw e;
            });
            await o.reload();
            setMsg({ tone: "ok", text: t("Подключение {name} удалено; снято прав ролей: {n}.", { name: removing.title, n: r.revokedGrants }) });
          }}
        />
      ) : null}
    </Page>
  );
}
