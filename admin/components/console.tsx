"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Bot, Cable, Database, LogOut, MonitorSmartphone, ShieldCheck, Users, Wrench } from "lucide-react";
import { api, ApiError, setUnauthorizedHandler } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { RollingText } from "@/components/ui/rolling-text";
import { SpringLogo } from "@/components/ui/spring-logo";
import { VideoWordmark } from "@/components/ui/wordmark";
import { UsersSection } from "./sections/users";
import { DevicesSection } from "./sections/devices";
import { RolesSection } from "./sections/roles";
import { AgentsSection } from "./sections/agents";
import { ToolsSection } from "./sections/tools";
import { DatabasesSection } from "./sections/databases";

// Конструктор агентов и его библиотеки грузятся только на его экране (design agent-builder, решение 7).
const BuilderMock = dynamic(() => import("./builder/mock").then((m) => m.BuilderMock), { ssr: false });

export interface Access {
  user: { id: string; email: string; name: string | null };
  roles: string[];
  permissions: string[];
}
export type Can = (permission: string) => boolean;

/** Разделы и право, открывающее каждый (задача 11.3). Скрытие — удобство: каждую операцию проверяет cortex. */
const SECTIONS = [
  { key: "users", label: "Пользователи", icon: Users, need: ["admin:users:read"] },
  { key: "devices", label: "Устройства", icon: MonitorSmartphone, need: ["admin:devices:read"] },
  { key: "roles", label: "Роли", icon: ShieldCheck, need: ["admin:roles:list"] },
  { key: "agents", label: "Агенты", icon: Bot, need: ["admin:agents:read"] },
  { key: "databases", label: "Базы данных", icon: Database, need: ["admin:connections:read"] },
  { key: "connections", label: "MCP подключения", icon: Cable, need: ["admin:connections:read"] },
  { key: "tools", label: "Инструменты", icon: Wrench, need: ["admin:tools:read"] },
] as const;
type Key = (typeof SECTIONS)[number]["key"];

const csrf = () => document.cookie.split("; ").find((c) => c.startsWith("mb_csrf="))?.slice(8) ?? "";

export function Console({ error }: { error?: string }) {
  const [access, setAccess] = useState<Access | null | "anon">(null);
  // Раздел — в адресе (/users, /databases, …): ссылки в меню открываются в новой вкладке, работают «назад» и обновление.
  const [screen, setScreenState] = useState<Key | null>(null);
  // Вложенный адрес раздела: «_mock» или «{id}/edit» у агентов.
  const [sub, setSub] = useState<string | null>(null);
  useEffect(() => {
    const read = () => {
      const [, head, ...rest] = window.location.pathname.split("/");
      setScreenState((SECTIONS.find((s) => s.key === head)?.key as Key | undefined) ?? null);
      setSub(rest.length ? rest.map(decodeURIComponent).join("/") : null);
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  const setScreen = (key: Key) => {
    if (window.location.pathname !== `/${key}`) window.history.pushState(null, "", `/${key}`);
    setScreenState(key);
    setSub(null);
  };

  const load = useCallback(async () => {
    try {
      setAccess(await api<Access>("/me/access"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setAccess("anon");
    }
  }, []);
  useEffect(() => {
    setUnauthorizedHandler(() => setAccess("anon"));
    void load();
  }, [load]);

  if (access === null) return null;
  if (access === "anon") return <Login error={error} />;

  const can: Can = (p) => access.permissions.includes(p);
  const visible = SECTIONS.filter((s) => s.need.some(can));
  const logout = async () => {
    await fetch("/auth/logout", { method: "POST", headers: { "x-csrf-token": csrf() } });
    setAccess("anon");
  };

  if (visible.length === 0)
    return (
      <Centered>
        <div className="anim-rise space-y-4 text-center" data-testid="no-access">
          <p className="text-2xl font-semibold">Нет доступа</p>
          <p className="max-w-sm text-sm text-muted-foreground">У учётной записи {access.user.email} нет прав администратора. Обратитесь к администратору клиента.</p>
          <Button variant="outline" onClick={() => void logout()}>
            Выйти
          </Button>
        </div>
      </Centered>
    );

  const current = visible.find((s) => s.key === screen) ?? visible[0];
  return (
    <div className="anim-enter flex h-full bg-background text-foreground">
      <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-sidebar">
        <div className="flex items-center gap-2 px-4 pt-4 pb-1">
          <SpringLogo compact className="h-7 w-7" />
          <VideoWordmark compact />
        </div>
        <p className="px-4 pb-3 text-xs text-muted-foreground">Консоль администратора</p>
        <nav className="relative px-2" data-testid="nav">
          {visible.map(({ key, label, icon: Icon }) => (
            <a
              key={key}
              href={`/${key}`}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                setScreen(key);
              }}
              data-testid={`nav-${key}`}
              aria-current={current.key === key ? "page" : undefined}
              className={cn(
                "roll relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-sm transition-colors duration-500",
                current.key === key ? "bg-accent text-white" : "text-foreground/60 hover:text-foreground",
              )}
            >
              <Icon className={cn("h-4 w-4 transition-transform duration-500", current.key === key && "scale-110")} />
              <RollingText text={label} />
            </a>
          ))}
        </nav>
        <div className="mt-auto border-t border-border px-4 py-3">
          <p className="truncate text-sm" data-testid="me">
            {access.user.name ?? access.user.email}
          </p>
          <p className="truncate text-xs text-muted-foreground" data-testid="me-email">
            {access.user.email}
          </p>
          <p className="truncate text-xs text-muted-foreground">{access.roles.join(", ") || "без ролей"}</p>
          <button
            type="button"
            onClick={() => void logout()}
            data-testid="logout"
            className="roll mt-2 inline-flex items-center gap-2 text-xs text-muted-foreground transition-colors duration-500 hover:text-foreground"
          >
            <LogOut className="h-3.5 w-3.5" /> <RollingText text="Выйти" />
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1" key={`${current.key}/${sub ?? ""}`}>
        {current.key === "agents" && sub === "_mock" ? <BuilderMock /> : null}
        {current.key === "users" && <UsersSection can={can} />}
        {current.key === "devices" && <DevicesSection can={can} />}
        {current.key === "roles" && <RolesSection can={can} />}
        {current.key === "agents" && !sub && <AgentsSection can={can} />}
        {current.key === "databases" && <DatabasesSection can={can} />}
        {current.key === "connections" && <ToolsSection can={can} kind="connections" />}
        {current.key === "tools" && <ToolsSection can={can} kind="builtin" />}
      </main>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="grid h-full place-items-center bg-background px-6 text-foreground">{children}</div>;
}

const LOGIN_ERRORS: Record<string, string> = {
  state: "Вход прерван. Попробуйте ещё раз.",
  token: "Не удалось завершить вход. Попробуйте ещё раз.",
  access_denied: "Вход отклонён.",
};

function Login({ error }: { error?: string }) {
  return (
    <Centered>
      <div className="anim-rise flex flex-col items-center gap-8 text-center" data-testid="login">
        <SpringLogo className="h-16 w-16" />
        <VideoWordmark />
        <p className="max-w-sm text-sm text-muted-foreground">Консоль администратора. Вход через учётную запись организации.</p>
        {error ? (
          <p role="alert" className="text-sm text-destructive" data-testid="login-error">
            {LOGIN_ERRORS[error] ?? "Не удалось войти."}
          </p>
        ) : null}
        <a href="/auth/login" data-testid="login-button" className="roll fill-hover inline-flex items-center rounded-full border border-white bg-white px-6 py-2 text-sm font-medium text-black [--fill:#000] [--fill-fg:#fff]">
          <RollingText text="Войти" />
        </a>
      </div>
    </Centered>
  );
}
