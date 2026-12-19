import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "./api";

type Cleanup = () => void;
interface HookHarness {
  reset(): void;
  render<R>(fn: () => R): R;
  unmount(): void;
}

const harnessState = {
  cursor: 0,
  states: [] as unknown[],
  refs: [] as { current: unknown }[],
  callbacks: [] as { fn: unknown; deps: readonly unknown[] | undefined }[],
  effects: [] as { deps: readonly unknown[] | undefined; cleanup?: Cleanup }[],
  pendingEffects: [] as (() => void)[],
};

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

const harness: HookHarness = {
  reset() {
    harnessState.cursor = 0;
    harnessState.states = [];
    harnessState.refs = [];
    harnessState.callbacks = [];
    harnessState.effects = [];
    harnessState.pendingEffects = [];
  },
  render<R>(fn: () => R): R {
    harnessState.cursor = 0;
    harnessState.pendingEffects = [];
    const result = fn();
    const toRun = harnessState.pendingEffects;
    harnessState.pendingEffects = [];
    for (const eff of toRun) eff();
    return result;
  },
  unmount() {
    for (const e of harnessState.effects) {
      e?.cleanup?.();
    }
    this.reset();
  },
};

vi.mock("react", () => ({
  useState<T>(initial: T | (() => T)) {
    const idx = harnessState.cursor++;
    if (!(idx in harnessState.states)) {
      harnessState.states[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
    }
    const setState = (next: T | ((prev: T) => T)) => {
      const prev = harnessState.states[idx] as T;
      harnessState.states[idx] = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
    };
    return [harnessState.states[idx] as T, setState] as const;
  },
  useRef<T>(initial: T) {
    const idx = harnessState.cursor++;
    if (!(idx in harnessState.refs)) {
      harnessState.refs[idx] = { current: initial };
    }
    return harnessState.refs[idx] as { current: T };
  },
  useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]) {
    const idx = harnessState.cursor++;
    const prev = harnessState.callbacks[idx];
    if (!prev || depsChanged(prev.deps, deps)) {
      harnessState.callbacks[idx] = { fn, deps };
    }
    return harnessState.callbacks[idx].fn as T;
  },
  useEffect(effect: () => void | Cleanup, deps?: readonly unknown[]) {
    const idx = harnessState.cursor++;
    const prev = harnessState.effects[idx];
    if (!prev || depsChanged(prev.deps, deps)) {
      harnessState.pendingEffects.push(() => {
        prev?.cleanup?.();
        const cleanup = effect();
        harnessState.effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
      });
    }
  },
}));

let currentT = (s: string) => s;
vi.mock("./i18n", () => ({
  useT: () => currentT,
}));

const apiMock = vi.fn();
vi.mock("./api", async (orig) => {
  const actual = await orig<typeof import("./api")>();
  return {
    ...actual,
    api: (...args: unknown[]) => apiMock(...args),
  };
});

import { useList, useOne } from "./use-list";

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("useList & useOne stability and AbortController", () => {
  beforeEach(() => {
    harness.reset();
    apiMock.mockReset();
    currentT = (s) => s;
  });

  it("does not refetch when locale translation function t changes, and re-translates fallback error on render", async () => {
    apiMock.mockRejectedValueOnce(new TypeError("network down"));

    harness.render(() => useList("/admin/users", { q: "alice" }));
    await flush();

    expect(apiMock).toHaveBeenCalledTimes(1);
    const firstRender = harness.render(() => useList("/admin/users", { q: "alice" }));
    expect(firstRender.error).toBe("Не удалось загрузить список");

    // Simulate non-Russian dictionary finishing async load -> new `t` function reference
    currentT = (s) => (s === "Не удалось загрузить список" ? "Failed to load list" : s);
    const secondRender = harness.render(() => useList("/admin/users", { q: "alice" }));

    expect(apiMock).toHaveBeenCalledTimes(1); // Zero extra HTTP requests!
    expect(secondRender.error).toBe("Failed to load list");
    harness.unmount();
  });

  it("aborts in-flight stale request on param change and ignores AbortError / stale resolution", async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<(v: Page<string>) => void> = [];
    const rejectors: Array<(e: unknown) => void> = [];

    apiMock.mockImplementation((_path: string, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return new Promise<Page<string>>((resolve, reject) => {
        resolvers.push(resolve);
        rejectors.push(reject);
      });
    });

    harness.render(() => useList<string>("/admin/users", { q: "a" }));
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Filter changes -> first request aborted, second request issued
    harness.render(() => useList<string>("/admin/users", { q: "alice" }));
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Second request finishes first with fresh data
    resolvers[1]?.({ data: ["alice"], total: 1, page: 1, limit: 25 });
    await flush();

    // First (aborted) request subsequently rejects with AbortError -> must NOT set error or clobber data
    const abortErr = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    rejectors[0]?.(abortErr);
    await flush();

    const state = harness.render(() => useList<string>("/admin/users", { q: "alice" }));
    expect(state.page?.data).toEqual(["alice"]);
    expect(state.error).toBeNull();

    // Unmount aborts active signal cleanly
    harness.unmount();
    expect(signals[1]?.aborted).toBe(true);
  });

  it("useOne does not refetch on t change and aborts stale request when path changes", async () => {
    const signals: AbortSignal[] = [];
    apiMock.mockImplementation((_path: string, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return Promise.resolve({ id: 1 });
    });

    harness.render(() => useOne<{ id: number }>("/admin/users/1"));
    await flush();
    expect(apiMock).toHaveBeenCalledTimes(1);

    currentT = (s) => `EN:${s}`;
    const afterLocale = harness.render(() => useOne<{ id: number }>("/admin/users/1"));
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(afterLocale.data).toEqual({ id: 1 });

    harness.render(() => useOne<{ id: number }>("/admin/users/2"));
    expect(signals[0]?.aborted).toBe(true);
    expect(apiMock).toHaveBeenCalledTimes(2);
    harness.unmount();
  });
});
