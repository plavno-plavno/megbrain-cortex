"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Поле с плавающей подписью и растущим подчёркиванием — как в клиенте (notifications.tsx). */
export function Field({
  label,
  value,
  onChange,
  testId,
  type = "text",
  invalid,
  hint,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  testId: string;
  type?: string;
  invalid?: string | null;
  hint?: string;
  autoFocus?: boolean;
}) {
  return (
    <div>
      <label className={cn("underline-field block border-b pt-2 text-sm", invalid ? "border-destructive" : "border-input")} data-filled={String(value !== "")}>
        <span className="float-label pointer-events-none block text-muted-foreground">{label}</span>
        <input
          type={type}
          value={value}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid ? true : undefined}
          className="w-full bg-transparent py-2 outline-none"
          data-testid={testId}
        />
      </label>
      {invalid ? (
        <p className="mt-1 text-xs text-destructive" data-testid={`${testId}-error`}>
          {invalid}
        </p>
      ) : hint ? (
        <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

/** Многострочное поле в рамке — как поле ввода сообщения клиента. */
export function Area({ value, onChange, testId, rows = 8, placeholder, invalid, mono }: { value: string; onChange: (v: string) => void; testId: string; rows?: number; placeholder?: string; invalid?: boolean; mono?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-3xl border bg-card px-5 py-4 transition-[border-color,box-shadow] duration-500 focus-within:border-white/60 focus-within:shadow-[0_0_0_4px_rgb(255_255_255/0.04)]",
        invalid ? "border-destructive" : "border-input",
      )}
    >
      <textarea
        value={value}
        rows={rows}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid ? true : undefined}
        className={cn("w-full resize-y bg-transparent text-sm leading-6 outline-none placeholder:text-muted-foreground", mono && "font-mono text-xs")}
        data-testid={testId}
      />
    </div>
  );
}

/** Переключатель — копия клиента. */
export function Toggle({ checked, onChange, testId, disabled }: { checked: boolean; onChange: (v: boolean) => void; testId: string; disabled?: boolean }) {
  return (
    <label className={cn("relative inline-flex items-center", disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer")}>
      <input type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      <span className="h-5 w-9 rounded-full bg-secondary transition-colors duration-500 peer-checked:bg-white" />
      <span className="absolute left-0.5 h-4 w-4 rounded-full bg-foreground transition-[transform,background-color] duration-500 [transition-timing-function:var(--ease-snap)] peer-checked:translate-x-4 peer-checked:bg-black" />
    </label>
  );
}

/** Выбор из вариантов-«таблеток» (фильтры, класс риска). */
export function Pills<T extends string>({ value, options, onChange, testId, disabled }: { value: T | ""; options: { value: T | ""; label: string }[]; onChange: (v: T | "") => void; testId: string; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.value || "all"}
          type="button"
          disabled={disabled}
          onClick={() => onChange(o.value)}
          data-value={o.value}
          aria-pressed={value === o.value}
          className={cn(
            "rounded-full border px-3 py-1 text-xs transition-colors duration-500 disabled:opacity-40",
            value === o.value ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:border-white/60 hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Карточка-список в стиле клиента; разделителя после последней строки нет. */
export function List({ children, testId, empty }: { children: ReactNode; testId?: string; empty?: string }) {
  const has = Array.isArray(children) ? children.length > 0 : !!children;
  return (
    <ul className="overflow-hidden rounded-2xl border border-border bg-card" data-testid={testId}>
      {has ? children : <li className="px-5 py-6 text-center text-sm text-muted-foreground">{empty ?? "Пусто."}</li>}
    </ul>
  );
}

export function Row({ children, onClick, testId, className }: { children: ReactNode; onClick?: () => void; testId?: string; className?: string }) {
  return (
    <li
      onClick={onClick}
      data-testid={testId}
      className={cn("row-hover flex items-center gap-4 border-b border-border px-5 py-3 last:border-b-0", onClick && "cursor-pointer", className)}
    >
      {children}
    </li>
  );
}

export function Badge({ tone = "muted", children, testId }: { tone?: "muted" | "ok" | "bad" | "warn"; children: ReactNode; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] whitespace-nowrap",
        tone === "ok" && "border-emerald-400/30 text-emerald-300",
        tone === "bad" && "border-destructive/40 text-destructive",
        tone === "warn" && "border-amber-300/30 text-amber-200",
        tone === "muted" && "border-input text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** Карточка-блок с заголовком. */
export function Card({ title, children, actions, testId }: { title?: string; children: ReactNode; actions?: ReactNode; testId?: string }) {
  return (
    <section className="rounded-2xl border border-border bg-card px-5 py-4" data-testid={testId}>
      {title || actions ? (
        <div className="mb-3 flex items-center gap-3">
          {title ? <p className="flex-1 text-sm font-medium">{title}</p> : null}
          {actions}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function Notice({ tone = "muted", children, testId }: { tone?: "muted" | "bad" | "ok"; children: ReactNode; testId?: string }) {
  return (
    <p
      data-testid={testId}
      role={tone === "bad" ? "alert" : "status"}
      className={cn(
        "rounded-xl border px-4 py-3 text-sm",
        tone === "bad" ? "border-destructive/40 text-destructive" : tone === "ok" ? "border-emerald-400/30 text-emerald-200" : "border-border bg-muted/50 text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}
