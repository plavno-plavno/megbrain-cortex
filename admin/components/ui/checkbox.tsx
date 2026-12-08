"use client";

import { useEffect, useRef } from "react";
import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

/** Чекбокс в стиле консоли: белая заливка при выборе, «—» — выбрана часть группы. */
export function Checkbox({
  checked,
  indeterminate,
  onChange,
  disabled,
  testId,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  testId?: string;
  label?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate) && !checked;
  }, [indeterminate, checked]);
  const on = checked || indeterminate;
  return (
    <span className={cn("relative inline-flex h-[18px] w-[18px] shrink-0", disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer")}>
      <input
        ref={ref}
        type="checkbox"
        className="peer absolute inset-0 m-0 cursor-[inherit] opacity-0"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
        data-testid={testId}
      />
      <span
        className={cn(
          "pointer-events-none grid h-full w-full place-items-center rounded-[5px] border transition-colors duration-300 peer-focus-visible:ring-2 peer-focus-visible:ring-white/40",
          on ? "border-white bg-white text-black" : "border-input bg-transparent",
        )}
      >
        {checked ? <Check className="h-3 w-3" strokeWidth={3} /> : indeterminate ? <Minus className="h-3 w-3" strokeWidth={3} /> : null}
      </span>
    </span>
  );
}
