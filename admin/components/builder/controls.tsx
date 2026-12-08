"use client";

import { useState, type ReactNode } from "react";
import { Popover, Select } from "radix-ui";
import { Command } from "cmdk";
import { Check, ChevronDown, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";

/** Выпадающий выбор из коротких вариантов (политика согласования, уровень рассуждения). */
export function Choice<T extends string>({
  value,
  options,
  onChange,
  testId,
  disabled,
  className,
}: {
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (v: T) => void;
  testId: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Select.Root value={value} onValueChange={(v) => onChange(v as T)} disabled={disabled}>
      <Select.Trigger
        data-testid={testId}
        className={cn(
          "inline-flex h-8 items-center gap-2 rounded-full border border-input px-3 text-xs text-foreground/85 outline-none transition-colors duration-500 hover:border-white/60 focus-visible:border-white/60 disabled:opacity-50 data-[disabled]:hover:border-input",
          className,
        )}
      >
        <Select.Value />
        <Select.Icon>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content position="popper" sideOffset={6} className="anim-scale z-50 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-2xl border border-input bg-popover p-1 shadow-2xl">
          <Select.Viewport>
            {options.map((o) => (
              <Select.Item
                key={o.value}
                value={o.value}
                data-testid={`${testId}-option`}
                data-value={o.value}
                className="relative flex cursor-pointer items-center gap-2 rounded-xl py-2 pr-3 pl-8 text-sm outline-none select-none data-[highlighted]:bg-accent"
              >
                <Select.ItemIndicator className="absolute left-2.5">
                  <Check className="h-3.5 w-3.5" />
                </Select.ItemIndicator>
                <div>
                  <Select.ItemText>{o.label}</Select.ItemText>
                  {o.hint ? <p className="text-xs text-muted-foreground">{o.hint}</p> : null}
                </div>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

/** Выбор с поиском (cmdk в Popover): модель, роли. `multiple` — набор значков с удалением. */
export function Combo({
  value,
  options,
  onChange,
  testId,
  placeholder,
  multiple,
  disabled,
}: {
  value: string[];
  options: { value: string; label: string; hint?: string }[];
  onChange: (v: string[]) => void;
  testId: string;
  placeholder: string;
  multiple?: boolean;
  disabled?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  const toggle = (v: string) => {
    if (!multiple) {
      onChange([v]);
      setOpen(false);
      return;
    }
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      {multiple
        ? value.map((v) => (
            <span key={v} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-input pr-1.5 pl-3 text-xs" data-testid={`${testId}-chip`}>
              {label(v)}
              {disabled ? null : (
                <button type="button" aria-label={t("Убрать {name}", { name: label(v) })} onClick={() => toggle(v)} className="grid h-5 w-5 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          ))
        : null}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild disabled={disabled}>
          <button
            type="button"
            data-testid={`${testId}-open`}
            className="inline-flex h-8 items-center gap-2 rounded-full border border-input px-3 text-xs text-foreground/85 transition-colors duration-500 hover:border-white/60 disabled:opacity-50 disabled:hover:border-input"
          >
            {multiple || !value[0] ? placeholder : label(value[0])}
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={6} className="anim-scale z-50 w-72 overflow-hidden rounded-2xl border border-input bg-popover shadow-2xl">
            <Command>
              <Command.Input placeholder={t("Поиск")} className="w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none placeholder:text-muted-foreground" data-testid={`${testId}-search`} />
              <Command.List className="max-h-64 overflow-y-auto p-1">
                <Command.Empty className="px-3 py-4 text-center text-sm text-muted-foreground">{t("Ничего не найдено")}</Command.Empty>
                {options.map((o) => (
                  <Command.Item
                    key={o.value}
                    value={`${o.label} ${o.value}`}
                    onSelect={() => toggle(o.value)}
                    data-testid={`${testId}-option`}
                    className="flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm data-[selected=true]:bg-accent"
                  >
                    <Check className={cn("h-3.5 w-3.5 shrink-0", value.includes(o.value) ? "opacity-100" : "opacity-0")} />
                    <div className="min-w-0">
                      <p className="truncate">{o.label}</p>
                      {o.hint ? <p className="truncate text-xs text-muted-foreground">{o.hint}</p> : null}
                    </div>
                  </Command.Item>
                ))}
              </Command.List>
            </Command>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

/** Подпись блока внутри раздела. */
export function Label({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-2">
      <p className="text-sm font-medium">{children}</p>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Пометка «следующий этап» у частей макета, которых нет в текущей спеке. */
export function Later({ children }: { children?: ReactNode }) {
  const t = useT();
  return <span className="inline-flex items-center rounded-full border border-dashed border-input px-2 py-0.5 text-[13px] whitespace-nowrap text-muted-foreground">{children ?? t("следующий этап")}</span>;
}
