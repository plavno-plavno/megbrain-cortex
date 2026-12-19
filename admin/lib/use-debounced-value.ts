"use client";

import { useEffect, useState } from "react";

export const DEFAULT_DEBOUNCE_MS = 250;

/**
 * Returns a debounced copy of `value` that updates only after `delayMs` milliseconds
 * without changes (defaults to 250 ms).
 */
export function useDebouncedValue<T>(value: T, delayMs: number = DEFAULT_DEBOUNCE_MS): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
