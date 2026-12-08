"use client";

import { useEffect, useMemo, useState } from "react";
import { Bot, Braces, Cable, ChevronDown, LayoutGrid, Search, Wrench } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { DbIcon } from "@/components/db-icon";
import { JsonEditor } from "@/components/json-editor";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge, Notice } from "@/components/ui/fields";
import { grantError } from "@/components/sections/roles";

interface Item {
  value: string;
  label: string;
  hint?: string;
  risk?: string | null;
}
interface Group {
  key: string;
  title: string;
  kind?: "agent" | "database" | "mcp" | "builtin" | "api";
  engine?: string | null;
  items: Item[];
}
interface Category {
  key: "agents" | "builtin" | "databases" | "mcp" | "console";
  title: string;
  target: "grants" | "console";
  groups: Group[];
}
export interface Access {
  grants: string[];
  console: string[];
}

const RISK: Record<string, string> = { read: "чтение", write: "запись", external: "внешнее", irreversible: "необратимое" };
const sorted = (s: Iterable<string>) => [...new Set(s)].sort();
const toJson = (a: Access) => JSON.stringify({ grants: sorted(a.grants), console: sorted(a.console) }, null, 2);

/** Разбор JSON-документа прав; ошибка — текст для администратора. */
export function parseAccess(text: string): { access: Access } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { error: `JSON: ${(e as Error).message}` };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Нужен объект { \"grants\": [...], \"console\": [...] }" };
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== "grants" && k !== "console");
  if (extra.length) return { error: `Неизвестные поля: ${extra.join(", ")}` };
  const arr = (k: "grants" | "console") => {
    const v = o[k] ?? [];
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]).map((x) => x.trim()).filter(Boolean) : null;
  };
  const grants = arr("grants");
  const consoleP = arr("console");
  if (!grants) return { error: "«grants» — массив строк" };
  if (!consoleP) return { error: "«console» — массив строк" };
  const bad = grants.map(grantError).find(Boolean);
  if (bad) return { error: bad };
  return { access: { grants: sorted(grants), console: sorted(consoleP) } };
}

function GroupIcon({ g }: { g: Group }) {
  if (g.kind === "database") return <DbIcon engine={g.engine ?? "other"} className="h-7 w-7 rounded-lg" />;
  const Icon = g.kind === "agent" ? Bot : g.kind === "mcp" ? Cable : g.kind === "builtin" ? Wrench : LayoutGrid;
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-accent">
      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
    </span>
  );
}

/** Права роли: визуально (категории и чекбоксы) или JSON — один и тот же набор, как политика в AWS IAM. */
export function RoleAccessEditor({ roleId, roleName, initial, canEdit, onSaved }: { roleId: number; roleName: string; initial: Access; canEdit: boolean; onSaved: () => Promise<void> }) {
  const [catalog, setCatalog] = useState<Category[] | null>(null);
  const [access, setAccess] = useState<Access>({ grants: sorted(initial.grants), console: sorted(initial.console) });
  const [saved, setSaved] = useState<Access>(access);
  const [mode, setMode] = useState<"visual" | "json">("visual");
  const [text, setText] = useState(toJson(access));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set(["console"]));
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ categories: Category[] }>("/admin/permission-catalog")
      .then((r) => setCatalog(r.categories))
      .catch((e) => setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Каталог прав не загружен" }));
  }, []);

  const sets = useMemo(() => ({ grants: new Set(access.grants), console: new Set(access.console) }), [access]);
  const dirty = toJson(access) !== toJson(saved);
  const known = useMemo(() => {
    const k = { grants: new Set<string>(), console: new Set<string>() };
    for (const c of catalog ?? []) for (const g of c.groups) for (const i of g.items) k[c.target].add(i.value);
    return k;
  }, [catalog]);
  const others = {
    grants: access.grants.filter((g) => !known.grants.has(g)),
    console: access.console.filter((g) => !known.console.has(g)),
  };

  const set = (target: "grants" | "console", values: string[], on: boolean) =>
    setAccess((a) => {
      const s = new Set(a[target]);
      for (const v of values) {
        if (on) s.add(v);
        else s.delete(v);
      }
      return { ...a, [target]: sorted(s) };
    });

  const switchMode = (m: "visual" | "json") => {
    if (m === mode) return;
    if (m === "json") {
      setText(toJson(access));
      setJsonError(null);
      setMode("json");
      return;
    }
    const r = parseAccess(text);
    if ("error" in r) return setJsonError(r.error);
    setAccess(r.access);
    setJsonError(null);
    setMode("visual");
  };

  const save = async () => {
    let next = access;
    if (mode === "json") {
      const r = parseAccess(text);
      if ("error" in r) return setJsonError(r.error);
      next = r.access;
      setAccess(next);
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<Access>(`/admin/roles/${roleId}/access`, { method: "PUT", body: next });
      const fresh = { grants: sorted(r.grants), console: sorted(r.console) };
      setAccess(fresh);
      setSaved(fresh);
      setText(toJson(fresh));
      await onSaved();
      setMsg({ tone: "ok", text: "Права сохранены. Идущие запуски получат их при следующем продлении, консоль — при следующем входе." });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? (e.code === "self_lockout" ? "Нельзя снять «изменение прав» с последней своей роли, где оно есть: вы потеряете доступ к правам." : e.message) : "Права не сохранены" });
    } finally {
      setBusy(false);
    }
  };

  const needle = q.trim().toLowerCase();
  const match = (g: Group, i: Item) => !needle || [g.title, i.label, i.value, i.hint ?? ""].some((s) => s.toLowerCase().includes(needle));

  return (
    <div className="space-y-4" data-testid="role-access">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-full border border-input p-0.5" data-testid="access-mode">
          {(
            [
              ["visual", "Визуально", LayoutGrid],
              ["json", "JSON", Braces],
            ] as const
          ).map(([m, label, Icon]) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              data-value={m}
              onClick={() => switchMode(m)}
              className={cn("flex items-center gap-1.5 rounded-full px-3 py-1 text-xs transition-colors duration-500", mode === m ? "bg-white text-black" : "text-foreground/60 hover:text-foreground")}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground" data-testid="access-counts">
          прав запуска: {access.grants.length} · прав консоли и API: {access.console.length}
          {dirty ? <span className="text-amber-300"> · есть несохранённые изменения</span> : null}
        </p>
      </div>

      {msg ? <Notice tone={msg.tone} testId="access-msg">{msg.text}</Notice> : null}

      {mode === "json" ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Документ прав роли <span className="font-mono">{roleName}</span>: <span className="font-mono">grants</span> — права запуска (агенты, инструменты, базы, подключения),{" "}
            <span className="font-mono">console</span> — права API и консоли. Сохраняется так же, как визуальный редактор.
          </p>
          <JsonEditor value={text} onChange={(v) => { setText(v); setJsonError(null); }} readOnly={!canEdit} testId="access-json" />
          {jsonError ? (
            <p className="text-xs text-destructive" data-testid="access-json-error">
              {jsonError}
            </p>
          ) : null}
        </div>
      ) : !catalog ? (
        <p className="text-sm text-muted-foreground">Загрузка каталога прав…</p>
      ) : (
        <div className="space-y-3">
          <label className="flex items-center gap-2 border-b border-input pb-2 text-sm">
            <Search className="h-4 w-4 text-muted-foreground" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск права" className="w-full bg-transparent outline-none placeholder:text-muted-foreground" data-testid="access-search" />
          </label>
          {catalog.map((c) => {
            const groups = c.groups.map((g) => ({ ...g, items: g.items.filter((i) => match(g, i)) })).filter((g) => g.items.length);
            if (!groups.length) return null;
            const all = c.groups.flatMap((g) => g.items.map((i) => i.value));
            const on = all.filter((v) => sets[c.target].has(v)).length;
            const isClosed = closed.has(c.key) && !needle;
            return (
              <section key={c.key} className="rounded-2xl border border-border bg-card" data-testid="access-category" data-category={c.key}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 px-5 py-4 text-left"
                  onClick={() => setClosed((s) => { const n = new Set(s); if (n.has(c.key)) n.delete(c.key); else n.add(c.key); return n; })}
                >
                  <span className="flex-1 text-[15px] font-medium">{c.title}</span>
                  <Badge tone={on ? "ok" : "muted"}>
                    {on} из {all.length}
                  </Badge>
                  <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform duration-500", isClosed && "-rotate-90")} />
                </button>
                {isClosed ? null : (
                  <div className="border-t border-border">
                    {groups.map((g, gi) => {
                      const vals = g.items.map((i) => i.value);
                      const n = vals.filter((v) => sets[c.target].has(v)).length;
                      const reads = g.items.filter((i) => i.risk === "read").map((i) => i.value);
                      const onlyRead = reads.length > 0 && reads.length < vals.length;
                      return (
                        <div key={g.key} className={cn("px-5 py-4", gi < groups.length - 1 && "border-b border-border")} data-testid="access-group" data-group={g.key}>
                          <div className="flex flex-wrap items-center gap-3">
                            <Checkbox
                              checked={n === vals.length}
                              indeterminate={n > 0}
                              disabled={!canEdit}
                              onChange={(v) => set(c.target, vals, v)}
                              testId={`group-${c.key}-${g.key}`}
                              label={`Все права: ${g.title}`}
                            />
                            <GroupIcon g={g} />
                            <span className="flex-1 text-sm font-medium">{g.title}</span>
                            {canEdit && onlyRead ? (
                              <button
                                type="button"
                                className="rounded-full border border-input px-3 py-1 text-xs text-foreground/70 transition-colors duration-500 hover:border-white/60 hover:text-foreground"
                                onClick={() => { set(c.target, vals, false); set(c.target, reads, true); }}
                                data-testid={`group-read-${g.key}`}
                              >
                                только чтение
                              </button>
                            ) : null}
                            <span className="text-xs text-muted-foreground">
                              {n}/{vals.length}
                            </span>
                          </div>
                          <div className="mt-3 grid gap-x-6 gap-y-2 pl-[30px] sm:grid-cols-2 xl:grid-cols-3">
                            {g.items.map((i) => (
                              <label key={i.value} className={cn("flex min-w-0 items-start gap-2.5", canEdit ? "cursor-pointer" : "cursor-default")} title={i.hint ? `${i.value}\n${i.hint}` : i.value}>
                                <span className="pt-0.5">
                                  <Checkbox checked={sets[c.target].has(i.value)} disabled={!canEdit} onChange={(v) => set(c.target, [i.value], v)} testId={`perm-${i.value}`} label={i.value} />
                                </span>
                                <span className="min-w-0">
                                  <span className="flex items-center gap-2 text-sm">
                                    <span className="truncate">{i.label}</span>
                                    {i.risk ? <Badge tone={i.risk === "read" ? "muted" : i.risk === "irreversible" ? "bad" : "warn"}>{RISK[i.risk] ?? i.risk}</Badge> : null}
                                    {c.key !== "console" && i.risk === null ? <Badge tone="warn">без класса</Badge> : null}
                                  </span>
                                  <span className="block truncate font-mono text-[11px] text-muted-foreground">{i.value}</span>
                                </span>
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
          {others.grants.length + others.console.length ? (
            <section className="rounded-2xl border border-border bg-card px-5 py-4" data-testid="access-other">
              <p className="mb-1 text-[15px] font-medium">Другие права</p>
              <p className="mb-3 text-xs text-muted-foreground">Права вне каталога: шаблоны (например, agent:run:*) или права удалённых агентов и подключений.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {(["grants", "console"] as const).flatMap((t) =>
                  others[t].map((v) => (
                    <label key={`${t}:${v}`} className="flex items-center gap-2.5 text-sm">
                      <Checkbox checked disabled={!canEdit} onChange={() => set(t, [v], false)} testId={`perm-${v}`} label={v} />
                      <span className="truncate font-mono text-xs">{v}</span>
                    </label>
                  )),
                )}
              </div>
            </section>
          ) : null}
        </div>
      )}

      {canEdit ? (
        <div className="flex justify-end gap-2">
          {dirty || mode === "json" ? (
            <Button variant="ghost" onClick={() => { setAccess(saved); setText(toJson(saved)); setJsonError(null); }} data-testid="access-reset">
              Отменить
            </Button>
          ) : null}
          <Button onClick={() => void save()} disabled={busy} data-testid="access-save">
            Сохранить права
          </Button>
        </div>
      ) : null}
    </div>
  );
}
