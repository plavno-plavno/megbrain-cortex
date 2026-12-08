"use client";

import { useState } from "react";
import { Check, Copy, PlugZap, UserRound } from "lucide-react";
import { api, ApiError, fmt } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Badge, Card, List, Notice, Row, Toggle } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { useT } from "@/lib/i18n";

interface SessionView {
  id: number;
  user: { id: number; email: string };
  createdAt: string;
  lastSeenAt: string | null;
}
interface ClientView {
  id: string;
  name: string;
  redirectUris: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  sessions: SessionView[];
}
interface McpSettings {
  enabled: boolean;
  url: string;
  command: string;
  allowedRedirects: string[];
  clients: ClientView[];
}

type Pending = { kind: "client"; client: ClientView } | { kind: "session"; client: ClientView; session: SessionView };

/** Настройки системы → доступ через MCP: Claude и другие MCP-клиенты управляют cortex от имени пользователя. */
export function McpAccessSection({ can }: { can: Can }) {
  const t = useT();
  const s = useOne<McpSettings>("/admin/settings/mcp");
  const edit = can("admin:settings:edit");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setMsg(null);
    try {
      await api("/admin/settings/mcp", { method: "PUT", body: { enabled } });
      await s.reload();
      setMsg({ tone: "ok", text: enabled ? t("Доступ через MCP включён.") : t("Доступ через MCP выключен: клиенты получают отказ, новые входы невозможны.") });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось сохранить") });
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string) => {
    await navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const d = s.data;
  const clients = d?.clients.filter((c) => !c.revokedAt) ?? [];
  const revoked = d?.clients.filter((c) => c.revokedAt) ?? [];
  const sessions = clients.flatMap((c) => c.sessions.map((x) => ({ client: c, session: x })));

  return (
    <Page
      testId="mcp-access"
      title={t("Доступ через MCP")}
      lead={t("Claude Code, Claude Desktop и другие MCP-клиенты подключаются к cortex и работают от имени пользователя — с его правами, все изменения попадают в журнал. Секреты через MCP не передаются.")}
    >
      {msg ? (
        <Notice tone={msg.tone} testId="mcp-access-msg">
          {msg.text}
        </Notice>
      ) : null}
      {s.error ? <Notice tone="bad">{s.error}</Notice> : null}
      {d ? (
        <>
          <Card>
            <div className="flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t("MCP-сервер cortex")}</p>
                <p className="text-xs text-muted-foreground">{d.enabled ? t("Включён: пользователи с правом «Доступ через MCP» могут подключаться.") : t("Выключен: подключиться нельзя, действующие клиенты получают отказ.")}</p>
              </div>
              <Toggle checked={d.enabled} onChange={(v) => void toggle(v)} testId="mcp-enabled" disabled={!edit || busy} />
            </div>
          </Card>

          <Card title={t("Как подключиться")}>
            <div className="flex flex-col gap-3">
              <div>
                <p className="mb-1 text-xs text-muted-foreground">{t("Адрес сервера")}</p>
                <p className="font-mono text-sm break-all" data-testid="mcp-url">
                  {d.url}
                </p>
              </div>
              <div>
                <p className="mb-1 text-xs text-muted-foreground">{t("Команда для Claude Code")}</p>
                <div className="flex items-center gap-2 rounded-xl border border-border bg-background px-3 py-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-sm" data-testid="mcp-command">
                    {d.command}
                  </code>
                  <Button variant="ghost" className="h-8 shrink-0 px-2 text-xs" onClick={() => void copy(d.command)} data-testid="mcp-copy" aria-label={t("Скопировать")}>
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? t("Скопировано") : t("Скопировать")}
                  </Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{t("После команды Claude откроет браузер: вход в cortex и согласие на доступ. В Claude Desktop добавьте тот же адрес как пользовательский коннектор.")}</p>
            </div>
          </Card>

          <section className="flex flex-col gap-3">
            <p className="text-sm font-medium">{t("Подключённые клиенты")}</p>
            <List testId="mcp-clients" empty={t("Клиентов пока нет.")}>
              {clients.map((c) => (
                <Row key={c.id} testId="mcp-client">
                  <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                    <PlugZap className="h-4 w-4 text-muted-foreground" />
                  </span>
                  <div className="row-title min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{c.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {t("сессий: {n}", { n: c.sessions.length })} · {c.lastUsedAt ? t("последний вход {date}", { date: fmt(c.lastUsedAt) }) : t("ещё не входил")} · {c.redirectUris.join(", ")}
                    </p>
                  </div>
                  {edit ? (
                    <Button variant="destructive" className="px-3 py-1 text-xs" onClick={() => setPending({ kind: "client", client: c })} data-testid="mcp-client-revoke">
                      {t("Отозвать")}
                    </Button>
                  ) : null}
                </Row>
              ))}
            </List>
          </section>

          <section className="flex flex-col gap-3">
            <p className="text-sm font-medium">{t("Сессии")}</p>
            <List testId="mcp-sessions" empty={t("Активных сессий нет.")}>
              {sessions.map(({ client, session }) => (
                <Row key={session.id} testId="mcp-session">
                  <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                    <UserRound className="h-4 w-4 text-muted-foreground" />
                  </span>
                  <div className="row-title min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {session.user.email} <span className="text-xs font-normal text-muted-foreground">{client.name}</span>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {t("вход {date}", { date: fmt(session.createdAt) })} · {session.lastSeenAt ? t("активность {date}", { date: fmt(session.lastSeenAt) }) : t("запросов ещё не было")}
                    </p>
                  </div>
                  {edit ? (
                    <Button variant="destructive" className="px-3 py-1 text-xs" onClick={() => setPending({ kind: "session", client, session })} data-testid="mcp-session-revoke">
                      {t("Завершить")}
                    </Button>
                  ) : null}
                </Row>
              ))}
            </List>
          </section>

          {revoked.length ? (
            <p className="text-xs text-muted-foreground" data-testid="mcp-revoked">
              {t("Отозванные клиенты: {list}", { list: revoked.map((c) => c.name).join(", ") })}
            </p>
          ) : null}
        </>
      ) : null}

      {pending ? (
        <Confirm
          title={pending.kind === "client" ? t("Отозвать клиента?") : t("Завершить сессию?")}
          object={pending.kind === "client" ? pending.client.name : `${pending.session.user.email} — ${pending.client.name}`}
          consequences={
            pending.kind === "client"
              ? t("Все сессии клиента закроются сразу, повторный вход и обновление токена будут отклонены. Чтобы подключиться снова, клиент зарегистрируется заново.")
              : t("Клиент сразу потеряет доступ; чтобы продолжить, пользователю придётся войти заново.")
          }
          action={pending.kind === "client" ? t("Отозвать") : t("Завершить")}
          onClose={() => setPending(null)}
          onConfirm={async () => {
            const p = pending;
            await api(p.kind === "client" ? `/admin/settings/mcp/clients/${encodeURIComponent(p.client.id)}` : `/admin/settings/mcp/sessions/${p.session.id}`, { method: "DELETE" });
            await s.reload();
            setMsg({ tone: "ok", text: p.kind === "client" ? t("Клиент «{name}» отозван.", { name: p.client.name }) : t("Сессия завершена.") });
          }}
        />
      ) : null}
    </Page>
  );
}
