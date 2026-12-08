"use client";

import type { ReactNode } from "react";
import { Tabs } from "radix-ui";
import { ArrowLeft, Check, CircleAlert, TriangleAlert } from "lucide-react";
import { SECTIONS, type SectionKey } from "@/lib/builder/diff";
import type { SectionState } from "@/lib/builder/states";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";

const STATE_ICON: Record<SectionState, ReactNode> = {
  ok: <Check className="h-3.5 w-3.5 text-emerald-300" />,
  warn: <TriangleAlert className="h-3.5 w-3.5 text-amber-300" />,
  error: <CircleAlert className="h-3.5 w-3.5 text-destructive" />,
  none: <span className="h-3.5 w-3.5" />,
};
/** Подписи состояний — ключи перевода. */
const STATE_LABEL: Record<SectionState, string> = { ok: "готов", warn: "предупреждение", error: "ошибка", none: "" };

/**
 * Экран конструктора (концепт конструктора 4): разделы с состоянием слева, форма раздела в центре,
 * панель справа, строка внизу с состоянием черновика и публикацией.
 */
export function BuilderShell({
  title,
  badges,
  onBack,
  states,
  counts,
  active,
  onSelect,
  hidden = [],
  children,
  panel,
  bar,
}: {
  title: string;
  badges: ReactNode;
  onBack: () => void;
  states: Record<SectionKey, SectionState>;
  counts: Partial<Record<SectionKey, number>>;
  active: SectionKey;
  onSelect: (k: SectionKey) => void;
  hidden?: SectionKey[];
  children: ReactNode;
  panel: ReactNode;
  bar: ReactNode;
}) {
  const t = useT();
  const section = SECTIONS.find((s) => s.key === active);
  const label = section ? t(section.label) : undefined;
  return (
    <div className="anim-enter flex h-full flex-col" data-testid="builder">
      <header className="flex items-center gap-3 border-b border-border px-6 py-3">
        <button type="button" onClick={onBack} aria-label={t("К агентам")} className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground" data-testid="builder-back">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <p className="truncate text-base font-semibold" data-testid="builder-title">
          {title}
        </p>
        <div className="flex flex-1 flex-wrap items-center justify-end gap-2">{badges}</div>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[13.5rem_minmax(0,1fr)_minmax(22rem,28rem)]">
        <nav className="overflow-y-auto border-r border-border px-2 py-4" data-testid="builder-sections">
          {SECTIONS.filter((s) => !hidden.includes(s.key)).map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => onSelect(s.key)}
              data-testid={`bs-${s.key}`}
              data-state={states[s.key]}
              aria-current={active === s.key ? "page" : undefined}
              title={STATE_LABEL[states[s.key]] ? t(STATE_LABEL[states[s.key]]) : undefined}
              className={cn("flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm transition-colors duration-500", active === s.key ? "bg-accent text-white" : "text-foreground/65 hover:text-foreground")}
            >
              {STATE_ICON[states[s.key]]}
              <span className="flex-1 truncate">{t(s.label)}</span>
              {counts[s.key] ? <span className="text-xs text-muted-foreground">{counts[s.key]}</span> : null}
            </button>
          ))}
        </nav>
        <section className="min-w-0 overflow-y-auto px-8 py-6" data-testid="builder-form">
          <h2 className="mb-5 text-xl font-semibold tracking-tight">{label}</h2>
          {children}
        </section>
        <aside className="flex min-h-0 flex-col border-l border-border">{panel}</aside>
      </div>
      <footer className="flex items-center gap-3 border-t border-border px-6 py-3" data-testid="builder-bar">
        {bar}
      </footer>
    </div>
  );
}

/** Вкладки правой колонки. */
export function PanelTabs({ value, onChange, tabs }: { value: string; onChange: (v: string) => void; tabs: { key: string; label: string; content: ReactNode; keep?: boolean }[] }) {
  const t = useT();
  return (
    <Tabs.Root value={value} onValueChange={onChange} className="flex min-h-0 flex-1 flex-col">
      <Tabs.List className="flex gap-1.5 border-b border-border px-4 py-3" aria-label={t("Панель конструктора")}>
        {tabs.map((tab) => (
          <Tabs.Trigger
            key={tab.key}
            value={tab.key}
            data-testid={`bt-${tab.key}`}
            className="rounded-full border border-input px-3 py-1 text-xs text-foreground/70 transition-colors duration-500 hover:border-white/60 hover:text-foreground data-[state=active]:border-white data-[state=active]:bg-white data-[state=active]:text-black"
          >
            {tab.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {tabs.map((tab) => (
        // keep — вкладка не размонтируется при переключении (разговор с помощником не теряется).
        <Tabs.Content
          key={tab.key}
          value={tab.key}
          forceMount={tab.keep ? true : undefined}
          className={cn("min-h-0 flex-1 overflow-y-auto px-5 py-4 outline-none data-[state=inactive]:hidden", tab.keep && "overflow-hidden")}
          data-testid={`bp-${tab.key}`}
        >
          {tab.content}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
