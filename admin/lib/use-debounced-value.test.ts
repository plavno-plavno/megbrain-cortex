import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Cleanup = () => void;

const state = {
  cursor: 0,
  values: [] as unknown[],
  effects: [] as { deps: readonly unknown[] | undefined; cleanup?: Cleanup }[],
  pending: [] as (() => void)[],
};

function changed(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return true;
  }
  return false;
}

function render<R>(fn: () => R): R {
  state.cursor = 0;
  state.pending = [];
  const out = fn();
  const pending = state.pending;
  state.pending = [];
  for (const run of pending) run();
  return out;
}

function unmount() {
  for (const e of state.effects) e?.cleanup?.();
  state.cursor = 0;
  state.values = [];
  state.effects = [];
  state.pending = [];
}

vi.mock("react", () => ({
  useState<T>(initial: T) {
    const idx = state.cursor++;
    if (!(idx in state.values)) state.values[idx] = initial;
    const set = (next: T | ((prev: T) => T)) => {
      const prev = state.values[idx] as T;
      state.values[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
    };
    return [state.values[idx] as T, set] as const;
  },
  useEffect(effect: () => void | Cleanup, deps?: readonly unknown[]) {
    const idx = state.cursor++;
    const prev = state.effects[idx];
    if (!prev || changed(prev.deps, deps)) {
      state.pending.push(() => {
        prev?.cleanup?.();
        const cleanup = effect();
        state.effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
      });
    }
  },
}));

import { DEFAULT_DEBOUNCE_MS, useDebouncedValue } from "./use-debounced-value";

describe("useDebouncedValue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    unmount();
  });

  afterEach(() => {
    unmount();
    vi.useRealTimers();
  });

  it("collapses a rapid sequence of 10 keystrokes into a single update after 250 ms", () => {
    const commits: string[] = [];
    let current = "";
    const pushRender = (val: string) => {
      current = val;
      const out = render(() => useDebouncedValue(current));
      if (commits[commits.length - 1] !== out) commits.push(out);
      return out;
    };

    expect(DEFAULT_DEBOUNCE_MS).toBe(250);
    expect(pushRender("")).toBe("");

    const word = "telemetry1";
    for (let i = 1; i <= word.length; i++) {
      vi.advanceTimersByTime(30);
      expect(pushRender(word.slice(0, i))).toBe("");
    }

    // Just before 250 ms after the last keystroke -> still old value
    vi.advanceTimersByTime(249);
    expect(pushRender(word)).toBe("");

    // At 250 ms -> commits final value once
    vi.advanceTimersByTime(1);
    expect(pushRender(word)).toBe(word);
    expect(commits).toEqual(["", word]);
  });

  it("clears pending timer on unmount without updating", () => {
    let val = "a";
    render(() => useDebouncedValue(val, 250));
    val = "ab";
    render(() => useDebouncedValue(val, 250));
    unmount();
    vi.advanceTimersByTime(500);
    expect(state.values).toEqual([]);
  });
});
