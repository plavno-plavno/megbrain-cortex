"use client";

import { useState } from "react";
import { ArrowLeft, ChevronRight, ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useList } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Area, Badge, Card, Field, List, Notice, Row, Toggle } from "@/components/ui/fields";
import type { Can } from "@/components/console";

export interface RoleRow {
  id: number;
  name: string;
  description: string | null;
  allowRoots: boolean;
  allowWrite: boolean;
  uploadFileTypes: string[];
  limits: { maxSteps: number; maxTokens: number; maxRunSeconds: number };
  grants: string[];
  users: number;
}

/** Форма права `ресурс:действие[:уточнение]` — та же, что проверяет cortex (authz/permission.ts). */
const PART = /^[a-z][a-z0-9_-]*$/;
const QUALIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/;
export function grantError(g: string): string | null {
  const [resource, action, ...rest] = g.split(":");
  if (!resource || !action || !PART.test(resource) || !PART.test(action)) return `«${g}»: нужно «ресурс:действие»`;
  if (rest.length && !QUALIFIER.test(rest.join(":"))) return `«${g}»: недопустимое уточнение`;
  return null;
}

export function RolesSection({ can }: { can: Can }) {
  const [open, setOpen] = useState<number | null>(null);
  const list = useList<RoleRow>("/admin/roles", { limit: 200 });
  const role = list.page?.data.find((r) => r.id === open);
  if (role) return <RoleCard role={role} can={can} onBack={() => setOpen(null)} onSaved={list.reload} />;
  return (
    <Page testId="roles" title="Роли" lead="Права ролей и политика устройств их сотрудников.">
      {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
      <List testId="roles-list">
        {(list.page?.data ?? []).map((r) => (
          <Row key={r.id} testId="role-row" onClick={() => setOpen(r.id)}>
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
              <ShieldCheck className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1">
              <p className="text-sm font-medium">{r.description ?? r.name}</p>
              <p className="font-mono text-xs text-muted-foreground">{r.name}</p>
            </div>
            <Badge>{r.users} польз.</Badge>
            <ChevronRight className="row-arrow h-4 w-4 text-muted-foreground" />
          </Row>
        ))}
      </List>
    </Page>
  );
}

function RoleCard({ role, can, onBack, onSaved }: { role: RoleRow; can: Can; onBack: () => void; onSaved: () => Promise<void> }) {
  const [grants, setGrants] = useState(role.grants.join("\n"));
  const [grantErr, setGrantErr] = useState<string | null>(null);
  const [policy, setPolicy] = useState({ allowRoots: role.allowRoots, allowWrite: role.allowWrite, types: role.uploadFileTypes.join(", ") });
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const canGrants = can("admin:roles:write");
  const canPolicy = can("admin:roles:update");

  const saveGrants = async () => {
    const list = grants.split("\n").map((s) => s.trim()).filter(Boolean);
    const bad = list.map(grantError).find(Boolean);
    setMsg(null);
    if (bad) return setGrantErr(bad);
    setGrantErr(null);
    try {
      const r = await api<{ permissions: string[] }>(`/roles/${role.id}/grants`, { method: "PUT", body: { permissions: list } });
      setGrants(r.permissions.join("\n"));
      await onSaved();
      setMsg({ tone: "ok", text: "Права сохранены. Идущие запуски получат их при следующем продлении." });
    } catch (e) {
      if (e instanceof ApiError && e.code === "invalid_permission") setGrantErr(e.message);
      else setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Права не сохранены" });
    }
  };
  const savePolicy = async () => {
    setMsg(null);
    const uploadFileTypes = policy.types.split(/[\s,]+/).map((s) => s.replace(/^\./, "").toLowerCase()).filter(Boolean);
    try {
      const r = await api<{ allowRoots: boolean; allowWrite: boolean; uploadFileTypes: string[] }>(`/roles/${role.id}`, {
        method: "PATCH",
        body: { allowRoots: policy.allowRoots, allowWrite: policy.allowWrite, uploadFileTypes },
      });
      setPolicy({ allowRoots: r.allowRoots, allowWrite: r.allowWrite, types: r.uploadFileTypes.join(", ") });
      await onSaved();
      setMsg({ tone: "ok", text: "Политика сохранена. Она дойдёт до устройств при следующем обновлении токена." });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : "Политика не сохранена" });
    }
  };

  return (
    <Page
      testId="role-card"
      title={role.description ?? role.name}
      lead={`${role.name} · пользователей: ${role.users}`}
      actions={
        <Button variant="ghost" onClick={onBack} data-testid="back">
          <ArrowLeft className="h-4 w-4" /> К списку
        </Button>
      }
    >
      {msg ? (
        <Notice tone={msg.tone} testId="role-msg">
          {msg.text}
        </Notice>
      ) : null}
      <Card title="Политика устройства" testId="role-policy">
        <div className="space-y-3">
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <p className="text-sm">Открывать папки</p>
              <p className="text-xs text-muted-foreground">Помощник видит выбранные сотрудником папки на компьютере.</p>
            </div>
            <Toggle checked={policy.allowRoots} disabled={!canPolicy} onChange={(v) => setPolicy({ ...policy, allowRoots: v })} testId="policy-roots" />
          </div>
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <p className="text-sm">Изменять файлы</p>
              <p className="text-xs text-muted-foreground">Помощник может записывать в открытые папки.</p>
            </div>
            <Toggle checked={policy.allowWrite} disabled={!canPolicy} onChange={(v) => setPolicy({ ...policy, allowWrite: v })} testId="policy-write" />
          </div>
          <Field label="Типы загружаемых файлов" hint="Расширения через запятую; * — любые." value={policy.types} onChange={(v) => setPolicy({ ...policy, types: v })} testId="policy-types" />
          {canPolicy ? (
            <div className="flex justify-end">
              <Button onClick={() => void savePolicy()} data-testid="policy-save">
                Сохранить политику
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
      <Card title="Права" testId="role-grants">
        <p className="mb-3 text-xs text-muted-foreground">По одному в строке: tool:use:…, connection:use:…, agent:run:…, agent:publish:…</p>
        <Area value={grants} onChange={setGrants} testId="grants" rows={8} mono invalid={!!grantErr} />
        {grantErr ? (
          <p className="mt-2 text-xs text-destructive" data-testid="grants-error">
            {grantErr}
          </p>
        ) : null}
        {canGrants ? (
          <div className="mt-3 flex justify-end">
            <Button onClick={() => void saveGrants()} data-testid="grants-save">
              Сохранить права
            </Button>
          </div>
        ) : null}
      </Card>
      <Card title="Лимиты запусков">
        <p className="text-sm text-muted-foreground">
          шагов {role.limits.maxSteps} · токенов {role.limits.maxTokens.toLocaleString("ru-RU")} · до {Math.round(role.limits.maxRunSeconds / 60)} мин
        </p>
      </Card>
    </Page>
  );
}
