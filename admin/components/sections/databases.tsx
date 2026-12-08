"use client";

import { useMemo, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { Confirm } from "@/components/confirm";
import { DbIcon, ENGINE_LABEL } from "@/components/db-icon";
import { Button } from "@/components/ui/button";
import { Badge, Card, Notice, Pills } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { useList } from "@/lib/use-list";
import { ConnectionCard, CreateConnection } from "./tools";
import type { RoleRow } from "./roles";

type Mode = "none" | "read" | "full";
type Cell = Mode | "custom";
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

const MODES: { value: Mode; label: string }[] = [
  { value: "none", label: "нет" },
  { value: "read", label: "чтение" },
  { value: "full", label: "полный" },
];
const modeLabel = (m: Cell) => (m === "custom" ? "своё" : MODES.find((x) => x.value === m)!.label);

/** Переключатель режима доступа роли к базе: нет / чтение / полный. «Своё» — права по отдельным инструментам. */
function ModeSwitch({ value, onChange, disabled, testId, readOnly }: { value: Cell; onChange: (m: Mode) => void; disabled?: boolean; testId: string; readOnly?: boolean }) {
  return (
    <div className={cn("inline-flex rounded-full border p-0.5", value === "custom" ? "border-amber-400/60" : "border-input")} data-testid={testId} data-value={value} title={value === "custom" ? "Права выданы по отдельным инструментам" : undefined}>
      {MODES.map((m) => (
        <button
          key={m.value}
          type="button"
          disabled={disabled || (readOnly && m.value === "full")}
          title={readOnly && m.value === "full" ? "В базе только инструменты чтения" : undefined}
          aria-pressed={value === m.value}
          data-value={m.value}
          onClick={() => value !== m.value && onChange(m.value)}
          className={cn(
            "rounded-full px-2.5 py-0.5 text-xs transition-colors duration-500 disabled:cursor-not-allowed disabled:opacity-40",
            value === m.value ? (m.value === "none" ? "bg-secondary text-foreground" : "bg-white text-black") : "text-foreground/60 hover:text-foreground",
          )}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

/** Множественный выбор «таблетками». */
function Chips<T extends string | number>({ items, selected, onChange, testId }: { items: { value: T; label: string }[]; selected: T[]; onChange: (v: T[]) => void; testId: string }) {
  const all = items.length > 0 && selected.length === items.length;
  const pill = (on: boolean) =>
    cn("rounded-full border px-3 py-1 text-xs transition-colors duration-500", on ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:border-white/60 hover:text-foreground");
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={testId}>
      <button type="button" className={pill(all)} aria-pressed={all} data-value="*" onClick={() => onChange(all ? [] : items.map((i) => i.value))}>
        все
      </button>
      {items.map((i) => {
        const on = selected.includes(i.value);
        return (
          <button key={String(i.value)} type="button" className={pill(on)} aria-pressed={on} data-value={String(i.value)} onClick={() => onChange(on ? selected.filter((x) => x !== i.value) : [...selected, i.value])}>
            {i.label}
          </button>
        );
      })}
    </div>
  );
}

export function DatabasesSection({ can }: { can: Can }) {
  const o = useOne<Overview>("/admin/databases");
  const edit = can("admin:roles:write");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [bulkRoles, setBulkRoles] = useState<number[]>([]);
  const [bulkDbs, setBulkDbs] = useState<string[]>([]);
  const [bulkMode, setBulkMode] = useState<Mode>("read");
  const [confirm, setConfirm] = useState(false);
  const [openDb, setOpenDb] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Db | null>(null);
  const [creating, setCreating] = useState(false);
  const roleRows = useList<RoleRow>("/admin/roles", { limit: 200 });
  const d = o.data;
  const roleName = useMemo(() => new Map(d?.roles.map((r) => [r.id, r.name]) ?? []), [d]);
  const dbTitle = useMemo(() => new Map(d?.databases.map((x) => [x.id, x.title]) ?? []), [d]);

  const apply = async (connectionIds: string[], roleIds: number[], mode: Mode, key: string) => {
    setBusy(key);
    setMsg(null);
    try {
      o.setData(await api<Overview>("/admin/databases/access", { method: "PUT", body: { connectionIds, roleIds, mode } }));
      const label = MODES.find((m) => m.value === mode)!.label;
      setMsg({
        tone: "ok",
        text:
          mode === "none"
            ? `Доступ снят: ${roleIds.map((r) => roleName.get(r)).join(", ")} → ${connectionIds.map((c) => dbTitle.get(c)).join(", ")}.`
            : `Режим «${label}»: ${roleIds.map((r) => roleName.get(r)).join(", ")} → ${connectionIds.map((c) => dbTitle.get(c)).join(", ")}.`,
      });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Доступ не изменён" });
    } finally {
      setBusy(null);
    }
  };

  if (creating) return <CreateConnection kind="database" onBack={() => (setCreating(false), void o.reload())} />;
  if (openDb)
    return <ConnectionCard id={openDb} can={can} roles={roleRows.page?.data ?? []} reloadRoles={roleRows.reload} onBack={() => (setOpenDb(null), void o.reload())} />;
  if (!d) return <Page testId="databases" title="Базы данных" lead={o.error ?? "Загрузка…"}>{null}</Page>;
  return (
    <Page
      testId="databases"
      title="Базы данных"
      actions={
        can("admin:connections:create") ? (
          <Button onClick={() => setCreating(true)} data-testid="database-create-open">
            <Plus className="h-4 w-4" /> База данных
          </Button>
        ) : null
      }
      lead="Базы, подключённые через MCP Toolbox. Карточка базы — инструменты и классы риска. Роль получает доступ к базе целиком: «чтение» — все инструменты класса «чтение», «полный» — все инструменты базы; запись и необратимые действия всё равно идут через согласование."
    >
      {msg ? <Notice tone={msg.tone} testId="databases-msg">{msg.text}</Notice> : null}

      {d.databases.length === 0 ? (
        <Notice testId="databases-empty">Баз пока нет. Добавьте подключение вида «база данных» в разделе «MCP подключения».</Notice>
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
                  {db.status === "closed" ? <Badge tone="bad">закрыта</Badge> : null}
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {ENGINE_LABEL[db.engine] ?? db.engine} · mcp:{db.id} · {db.url}
                </p>
              </div>
              <p className="hidden text-xs text-muted-foreground sm:block">
                {db.tools.length} инстр. · {db.readTools} на чтение
                {db.unclassified ? <span className="text-amber-300"> · {db.unclassified} без класса</span> : null}
              </p>
              {can("admin:connections:delete") ? (
                <button
                  type="button"
                  title="Удалить подключение"
                  aria-label={`Удалить ${db.title}`}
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

      {d.databases.length > 0 ? (
        <Card title="Доступ ролей к базам" testId="databases-matrix">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="px-5 py-3 font-normal">Роль</th>
                  {d.databases.map((db) => (
                    <th key={db.id} className="px-3 py-3 font-normal" data-testid="matrix-db" data-db={db.id}>
                      <span className="flex items-center gap-2 whitespace-nowrap">
                        <DbIcon engine={db.engine} className="h-6 w-6 rounded-md" />
                        {db.title}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.roles.map((r, i) => (
                  <tr key={r.id} className={cn(i < d.roles.length - 1 && "border-b border-border")} data-testid="matrix-row" data-role={r.name}>
                    <td className="whitespace-nowrap px-5 py-3">{r.name}</td>
                    {d.databases.map((db) => (
                      <td key={db.id} className="px-3 py-3">
                        <ModeSwitch
                          value={db.access[r.id] ?? "none"}
                          disabled={!edit || busy !== null}
                          testId={`access-${db.id}-${r.name}`}
                          readOnly={db.readTools === db.tools.length}
                          onChange={(m) => void apply([db.id], [r.id], m, `${db.id}:${r.id}`)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {edit && d.databases.length > 0 ? (
        <Card title="Массовое изменение" testId="databases-bulk">
          <div className="flex flex-col gap-4 px-5 py-5">
            <div>
              <p className="mb-2 text-xs text-muted-foreground">Роли</p>
              <Chips items={d.roles.map((r) => ({ value: r.id, label: r.name }))} selected={bulkRoles} onChange={setBulkRoles} testId="bulk-roles" />
            </div>
            <div>
              <p className="mb-2 text-xs text-muted-foreground">Базы</p>
              <Chips items={d.databases.map((x) => ({ value: x.id, label: x.title }))} selected={bulkDbs} onChange={setBulkDbs} testId="bulk-dbs" />
            </div>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="mb-2 text-xs text-muted-foreground">Режим</p>
                <Pills value={bulkMode} options={MODES} onChange={(v) => v && setBulkMode(v)} testId="bulk-mode" />
              </div>
              <Button disabled={!bulkRoles.length || !bulkDbs.length || busy !== null} onClick={() => setConfirm(true)} data-testid="bulk-apply">
                Применить к {bulkRoles.length * bulkDbs.length} сочетаниям
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      {removing ? (
        <Confirm
          title="Удалить подключение к базе?"
          object={`${removing.title} (mcp:${removing.id}, ${ENGINE_LABEL[removing.engine] ?? removing.engine})`}
          consequences="Подключение, его инструменты и права всех ролей на них будут удалены; идущие запуски потеряют инструменты базы. Сама база и секрет в vault не затрагиваются. Подключение, которое использует опубликованный агент, удалить нельзя."
          action="Удалить"
          onClose={() => setRemoving(null)}
          onConfirm={async (reason) => {
            const r = await api<{ revokedGrants: number }>(`/connections/${encodeURIComponent(removing.id)}`, { method: "DELETE", body: { reason } }).catch((e: unknown) => {
              if (e instanceof ApiError && e.code === "connection_in_use")
                throw new ApiError(e.status, e.code, `Базу использует опубликованный агент (${e.message.replace(/^.*?:\s*/, "")}). Сначала уберите её из спеки агента или закройте подключение.`);
              throw e;
            });
            await o.reload();
            setMsg({ tone: "ok", text: `Подключение ${removing.title} удалено; снято прав ролей: ${r.revokedGrants}.` });
          }}
        />
      ) : null}

      {confirm ? (
        <Confirm
          title={bulkMode === "none" ? "Снять доступ к базам?" : `Дать доступ «${modeLabel(bulkMode)}»?`}
          object={`Роли: ${bulkRoles.map((r) => roleName.get(r)).join(", ")}. Базы: ${bulkDbs.map((x) => dbTitle.get(x)).join(", ")}.`}
          consequences={
            bulkMode === "none"
              ? "Роли потеряют все права на инструменты этих баз, в том числе выданные по отдельности. Идущие запуски получат новые права при следующем пересчёте."
              : "Права ролей на эти базы будут заменены выбранным режимом, в том числе выданные по отдельным инструментам."
          }
          action="Применить"
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await apply(bulkDbs, bulkRoles, bulkMode, "bulk");
          }}
        />
      ) : null}
    </Page>
  );
}
