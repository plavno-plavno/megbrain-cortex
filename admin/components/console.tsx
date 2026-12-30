"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { ListChecks, Blocks, BookMarked, Bot, BrainCircuit, Cable, ChevronDown, Database, FolderTree, Gauge, Languages, Layers, LogOut, Network, PlugZap, ScrollText, Mail, Send, Settings, ShieldCheck, Users, Wrench, type LucideIcon } from "lucide-react";
import { api, ApiError, setUnauthorizedHandler } from "@/lib/api";
import { cn } from "@/lib/utils";
import { applyLanguage, DEFAULT_LANGUAGE } from "@/lib/language";
import { I18nProvider, useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { RollingText } from "@/components/ui/rolling-text";
import { VideoWordmark } from "@/components/ui/wordmark";
// Sections and editors are lazy-loaded on demand so the initial bundle stays small.
const TasksSection = dynamic(() => import("./sections/tasks").then((m) => m.TasksSection), { ssr: false });
const UsersSection = dynamic(() => import("./sections/users").then((m) => m.UsersSection), { ssr: false });
const RolesSection = dynamic(() => import("./sections/roles").then((m) => m.RolesSection), { ssr: false });
const AgentsSection = dynamic(() => import("./sections/agents").then((m) => m.AgentsSection), { ssr: false });
const ToolsSection = dynamic(() => import("./sections/tools").then((m) => m.ToolsSection), { ssr: false });
const DatabasesSection = dynamic(() => import("./sections/databases").then((m) => m.DatabasesSection), { ssr: false });
const DepartmentsSection = dynamic(() => import("./sections/departments").then((m) => m.DepartmentsSection), { ssr: false });
const AuditSection = dynamic(() => import("./sections/audit").then((m) => m.AuditSection), { ssr: false });
const SpacesSection = dynamic(() => import("./sections/spaces").then((m) => m.SpacesSection), { ssr: false });
const MailgunSection = dynamic(() => import("./sections/mailgun").then((m) => m.MailgunSection), { ssr: false });
const ConnectorsSection = dynamic(() => import("./sections/connectors").then((m) => m.ConnectorsSection), { ssr: false });
const ContextsSection = dynamic(() => import("./sections/contexts").then((m) => m.ContextsSection), { ssr: false });

// Agent builder and its libraries are lazy-loaded only on its screen (design agent-builder, decision 7).
const BuilderEditor = dynamic(() => import("./builder/editor").then((m) => m.BuilderEditor), { ssr: false });
// System settings reuse builder dropdown components — also loaded on demand.
const McpAccessSection = dynamic(() => import("./sections/mcp-access").then((m) => m.McpAccessSection), { ssr: false });
const LlmSettingsSection = dynamic(() => import("./sections/llm-settings").then((m) => m.LlmSettingsSection), { ssr: false });
const DirectorySection = dynamic(() => import("./sections/directory").then((m) => m.DirectorySection), { ssr: false });
const LanguageSection = dynamic(() => import("./sections/language").then((m) => m.LanguageSection), { ssr: false });
const QuotasSection = dynamic(() => import("./sections/quotas").then((m) => m.QuotasSection), { ssr: false });

export interface Access {
  user: { id: string; email: string; name: string | null; language: string };
  roles: string[];
  permissions: string[];
}
export type Can = (permission: string) => boolean;

interface Section {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Permission gating the section; empty for a group, which is visible if at least one item is visible. */
  need: readonly string[];
  /** Submenu: expands in the sidebar, route is /{section}/{item}; an item without permissions is visible to all. */
  children?: readonly { key: string; label: string; icon: LucideIcon; need: readonly string[] }[];
}

/** Sections and the permission gating each (task 11.3). Hiding is UI convenience only: cortex enforces every operation. */
const SECTIONS = [
  {
    key: "users",
    label: "Пользователи",
    icon: Users,
    need: ["admin:users:read"],
  },
  {
    key: "departments",
    label: "Департаменты",
    icon: FolderTree,
    need: ["admin:departments:read"],
  },
  {
    key: "roles",
    label: "Роли",
    icon: ShieldCheck,
    need: ["admin:roles:list"],
  },
  { key: "agents", label: "Агенты", icon: Bot, need: ["admin:agents:read"] },
  { key: "spaces", label: "Пространства", icon: Layers, need: ["admin:spaces:read"] },
  {
    key: "connectors",
    label: "Connectors",
    icon: Blocks,
    need: [],
    children: [
      { key: "telegram", label: "Telegram", icon: Send, need: ["admin:connectors:manage"] },
      { key: "mailgun", label: "Mailgun", icon: Mail, need: ["admin:connectors:manage"] },
    ],
  },
  { key: "contexts", label: "Контексты", icon: BookMarked, need: ["admin:contexts:read"] },
  {
    key: "databases",
    label: "Базы данных",
    icon: Database,
    need: ["admin:connections:read"],
  },
  {
    key: "connections",
    label: "MCP подключения",
    icon: Cable,
    need: ["admin:connections:read"],
  },
  {
    key: "tools",
    label: "Инструменты",
    icon: Wrench,
    need: ["admin:tools:read"],
  },
  {
    key: "tasks", label: "Фоновые поручения", icon: ListChecks, need: ["admin:users:read"],
  },
  {
    key: "audit",
    label: "Журнал аудита",
    icon: ScrollText,
    need: ["admin:audit:read"],
  },
  {
    key: "settings",
    label: "Настройки системы",
    icon: Settings,
    need: [],
    children: [
      { key: "language", label: "Язык", icon: Languages, need: [] },
      { key: "quotas", label: "Квоты и лимиты", icon: Gauge, need: ["admin:policy:read"] },
      { key: "llm", label: "Подключения LLM", icon: BrainCircuit, need: ["admin:settings:read"] },
      { key: "mcp", label: "Доступ через MCP", icon: PlugZap, need: ["admin:settings:read"] },
      { key: "directory", label: "Active Directory", icon: Network, need: ["admin:settings:read"] },
    ],
  },
] as const satisfies readonly Section[];
type Key = (typeof SECTIONS)[number]["key"];

const csrf = () =>
  document.cookie
    .split("; ")
    .find((c) => c.startsWith("mb_csrf="))
    ?.slice(8) ?? "";

const LANGS = ["ru", "en", "de", "es", "sv", "fi", "pl", "ar", "ur"];

/** Console language: from the user profile after login; before login, last selected in this browser or English. */
export function Console({ error }: { error?: string }) {
  const [lang, setLang] = useState<string>(DEFAULT_LANGUAGE);
  useEffect(() => {
    const saved = localStorage.getItem("mb_lang");
    const l = saved && LANGS.includes(saved) ? saved : DEFAULT_LANGUAGE;
    applyLanguage(l);
    setLang(l);
  }, []);
  const change = useCallback((l: string) => {
    localStorage.setItem("mb_lang", l);
    // For the cortex login page: route /auth/login passes the language in `ui_locales`.
    document.cookie = `mb_lang=${l}; path=/; max-age=31536000; samesite=lax`;
    applyLanguage(l);
    setLang(l);
  }, []);
  return (
    <I18nProvider lang={lang} onChange={change}>
      <ConsoleBody error={error} onLanguage={change} />
    </I18nProvider>
  );
}

function ConsoleBody({ error, onLanguage }: { error?: string; onLanguage: (l: string) => void }) {
  const t = useT();
  const [access, setAccess] = useState<Access | null | "anon">(null);
  // Section is in the URL (/users, /databases, ...): menu links open in a new tab, and browser back/reload work.
  const [screen, setScreenState] = useState<Key | null>(null);
  // Nested section path: "{id}/edit" for agents, or a sidebar group item.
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
  const setScreen = (key: Key, child?: string) => {
    const path = child ? `/${key}/${child}` : `/${key}`;
    if (window.location.pathname !== path) window.history.pushState(null, "", path);
    setScreenState(key);
    setSub(child ?? null);
  };
  // Expanded menu groups; until manually collapsed, the current section's group stays expanded.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try {
      const a = await api<Access>("/me/access");
      onLanguage(a.user.language);
      setAccess(a);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setAccess("anon");
    }
  }, [onLanguage]);
  useEffect(() => {
    setUnauthorizedHandler(() => setAccess("anon"));
    void load();
  }, [load]);

  if (access === null) return null;
  if (access === "anon") return <Login error={error} />;

  const can: Can = (p) => access.permissions.includes(p);
  const childrenOf = (s: Section) => s.children?.filter((c) => c.need.length === 0 || c.need.some(can));
  const visible = SECTIONS.filter((s) => ("children" in s ? !!childrenOf(s)?.length : s.need.some(can)));
  // Without admin permissions the console is inaccessible, even if the "Language" item is visible.
  const admin = SECTIONS.some((s) => s.need.some(can)) || SECTIONS.some((s) => "children" in s && s.children.some((c) => c.need.some(can)));
  const logout = async () => {
    await fetch("/auth/logout", {
      method: "POST",
      headers: { "x-csrf-token": csrf() },
    });
    setAccess("anon");
  };

  if (!admin)
    return (
      <Centered>
        <div className="anim-rise space-y-4 text-center" data-testid="no-access">
          <p className="text-2xl font-semibold">{t("Нет доступа")}</p>
          <p className="max-w-sm text-sm text-muted-foreground">{t("У учётной записи {email} нет прав администратора. Обратитесь к администратору клиента.", { email: access.user.email })}</p>
          <Button variant="outline" onClick={() => void logout()}>
            {t("Выйти")}
          </Button>
        </div>
      </Centered>
    );

  const current = visible.find((s) => s.key === screen) ?? visible[0];
  // Group URLs without a subpath open the first accessible item.
  const items = childrenOf(current);
  const activeChild = items?.find((item) => item.key === sub)?.key ?? items?.[0]?.key;
  return (
    <div className="anim-enter flex h-full bg-background text-foreground">
      <aside className="flex w-72 shrink-0 flex-col border-r border-border bg-sidebar">
        <div className="flex items-center gap-2 px-4 pt-4 pb-1">
          <VideoWordmark compact />
        </div>
        <p className="px-4 pb-3 text-xs text-muted-foreground">{t("Консоль администратора")}</p>
        <nav className="relative min-h-0 overflow-y-auto px-2" data-testid="nav">
          {visible.map((sec) => {
            const { key, label, icon: Icon } = sec;
            const active = current.key === key;
            const children = "children" in sec ? childrenOf(sec) : undefined;
            const plain = (e: React.MouseEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
            if (children) {
              const isOpen = expanded[key] ?? active;
              return (
                <div key={key} data-testid={`nav-group-${key}`}>
                  <button
                    type="button"
                    onClick={() => setExpanded((x) => ({ ...x, [key]: !isOpen }))}
                    data-testid={`nav-${key}`}
                    aria-expanded={isOpen}
                    className={cn("roll relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-sm transition-colors duration-500", active ? "text-foreground" : "text-foreground/60 hover:text-foreground")}
                  >
                    <Icon className="h-4 w-4" />
                    <RollingText text={t(label)} />
                    <ChevronDown className={cn("ml-auto h-3.5 w-3.5 text-muted-foreground transition-transform duration-500", isOpen && "rotate-180")} />
                  </button>
                  <div className={cn("grid transition-[grid-template-rows] duration-500 [transition-timing-function:var(--ease-snap)]", isOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
                    <div className="overflow-hidden">
                      {children.map((c) => {
                        const on = active && activeChild === c.key;
                        const CIcon = c.icon;
                        return (
                          <a
                            key={c.key}
                            href={`/${key}/${c.key}`}
                            tabIndex={isOpen ? undefined : -1}
                            onClick={(e) => {
                              if (plain(e)) return;
                              e.preventDefault();
                              setScreen(key, c.key);
                            }}
                            data-testid={`nav-${key}-${c.key}`}
                            aria-current={on ? "page" : undefined}
                            className={cn(
                              "roll relative mt-0.5 flex h-8 w-full items-center gap-3 rounded-lg pr-3 pl-10 text-left text-sm transition-colors duration-500",
                              on ? "bg-accent text-white" : "text-foreground/60 hover:text-foreground",
                            )}
                          >
                            <CIcon className="h-3.5 w-3.5" />
                            <RollingText text={t(c.label)} />
                          </a>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            }
            return (
              <a
                key={key}
                href={`/${key}`}
                onClick={(e) => {
                  if (plain(e)) return;
                  e.preventDefault();
                  setScreen(key);
                }}
                data-testid={`nav-${key}`}
                aria-current={active ? "page" : undefined}
                className={cn("roll relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-sm transition-colors duration-500", active ? "bg-accent text-white" : "text-foreground/60 hover:text-foreground")}
              >
                <Icon className={cn("h-4 w-4 transition-transform duration-500", active && "scale-110")} />
                <RollingText text={t(label)} />
              </a>
            );
          })}
        </nav>
        <div className="mt-auto border-t border-border px-4 py-3">
          <p className="truncate text-sm" data-testid="me">
            {access.user.name ?? access.user.email}
          </p>
          <p className="truncate text-xs text-muted-foreground" data-testid="me-email">
            {access.user.email}
          </p>
          <p className="truncate text-xs text-muted-foreground">{access.roles.join(", ") || t("без ролей")}</p>
          <button type="button" onClick={() => void logout()} data-testid="logout" className="roll mt-2 inline-flex items-center gap-2 text-xs text-muted-foreground transition-colors duration-500 hover:text-foreground">
            <LogOut className="h-3.5 w-3.5" /> <RollingText text={t("Выйти")} />
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1" key={current.key === "agents" && !sub?.endsWith("/edit") ? "agents" : `${current.key}/${sub ?? ""}`}>
        {current.key === "agents" && sub?.endsWith("/edit") ? <BuilderEditor agentId={sub.slice(0, -5)} me={access.user.id} canEdit={can("admin:agents:edit")} canPublish={can("admin:agents:publish")} /> : null}
        {current.key === "users" && <UsersSection can={can} />}
        {current.key === "tasks" && <TasksSection can={can} />}
        {current.key === "departments" && <DepartmentsSection can={can} />}
        {current.key === "roles" && <RolesSection can={can} />}
        {current.key === "agents" && !sub?.endsWith("/edit") ? <AgentsSection can={can} openId={sub ?? undefined} /> : null}
        {current.key === "spaces" && <SpacesSection can={can} />}
        {current.key === "connectors" && activeChild === "mailgun" && <MailgunSection />}
        {current.key === "connectors" && activeChild === "telegram" && <ConnectorsSection />}
        {current.key === "contexts" && <ContextsSection can={can} />}
        {current.key === "databases" && <DatabasesSection can={can} />}
        {current.key === "connections" && <ToolsSection can={can} kind="connections" />}
        {current.key === "tools" && <ToolsSection can={can} kind="builtin" />}
        {current.key === "audit" && <AuditSection />}
        {current.key === "settings" && activeChild === "language" ? <LanguageSection /> : null}
        {current.key === "settings" && activeChild === "quotas" ? <QuotasSection can={can} /> : null}
        {current.key === "settings" && activeChild === "llm" ? <LlmSettingsSection can={can} /> : null}
        {current.key === "settings" && activeChild === "mcp" ? <McpAccessSection can={can} /> : null}
        {current.key === "settings" && activeChild === "directory" ? <DirectorySection can={can} /> : null}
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
  const t = useT();
  return (
    <Centered>
      <div className="anim-rise flex flex-col items-center gap-8 text-center" data-testid="login">
        <VideoWordmark />
        <p className="max-w-sm text-sm text-muted-foreground">{t("Консоль администратора. Вход через учётную запись организации.")}</p>
        {error ? (
          <p role="alert" className="text-sm text-destructive" data-testid="login-error">
            {t(LOGIN_ERRORS[error] ?? "Не удалось войти.")}
          </p>
        ) : null}
        <a href="/auth/login" data-testid="login-button" className="roll fill-hover inline-flex items-center rounded-full border border-white bg-white px-6 py-2 text-sm font-medium text-black [--fill:#000] [--fill-fg:#fff]">
          <RollingText text={t("Войти")} />
        </a>
      </div>
    </Centered>
  );
}
