import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Cleanup = () => void;

const { reactState, FakeLenis } = vi.hoisted(() => {
  const reactState = {
    cursor: 0,
    refs: [] as { current: unknown }[],
    cleanups: [] as Cleanup[],
    pending: [] as (() => void)[],
  };

  class FakeLenis {
    static instances: FakeLenis[] = [];
    isScrolling: false | "smooth" | "native" = false;
    velocity = 0;
    targetScroll = 0;
    animatedScroll = 0;
    destroyed = false;
    rafCalls = 0;
    scrollToCalls = 0;
    private listeners = new Map<string, Set<() => void>>();

    constructor() {
      FakeLenis.instances.push(this);
    }

    raf() {
      this.rafCalls += 1;
      // Simulate convergence to rest on subsequent animation frames
      if (this.targetScroll !== this.animatedScroll) {
        this.animatedScroll += (this.targetScroll - this.animatedScroll) * 0.6;
        if (Math.abs(this.targetScroll - this.animatedScroll) < 0.5) {
          this.animatedScroll = this.targetScroll;
          this.velocity = 0;
          this.isScrolling = false;
        }
      } else {
        this.velocity = 0;
        this.isScrolling = false;
      }
    }

    scrollTo(target: number) {
      this.scrollToCalls += 1;
      this.targetScroll = target;
      this.isScrolling = "smooth";
      this.velocity = 5;
    }

    on(event: string, cb: () => void) {
      const set = this.listeners.get(event) ?? new Set<() => void>();
      set.add(cb);
      this.listeners.set(event, set);
      return () => set.delete(cb);
    }

    emit(event: string) {
      for (const cb of this.listeners.get(event) ?? []) cb();
    }

    destroy() {
      this.destroyed = true;
      this.listeners.clear();
    }
  }

  return { reactState, FakeLenis };
});

function resetReact() {
  for (const fn of reactState.cleanups) fn();
  reactState.cursor = 0;
  reactState.refs = [];
  reactState.cleanups = [];
  reactState.pending = [];
}

vi.mock("react", () => ({
  useRef<T>(initial: T) {
    const idx = reactState.cursor++;
    if (!(idx in reactState.refs)) reactState.refs[idx] = { current: initial };
    return reactState.refs[idx] as { current: T };
  },
  useEffect(effect: () => void | Cleanup) {
    reactState.pending.push(() => {
      const cleanup = effect();
      if (typeof cleanup === "function") reactState.cleanups.push(cleanup);
    });
  },
}));

vi.mock("lenis", () => ({
  default: FakeLenis,
}));

import { isLenisIdle, useSmoothScroll } from "./smooth-scroll";

describe("useSmoothScroll on-demand RAF", () => {
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId: number;
  let rafScheduledCount: number;
  let reducedMotion = false;

  const makeFakeEl = () => {
    const handlers = new Map<string, Set<() => void>>();
    return {
      firstElementChild: null,
      addEventListener(type: string, cb: () => void) {
        const set = handlers.get(type) ?? new Set();
        set.add(cb);
        handlers.set(type, set);
      },
      removeEventListener(type: string, cb: () => void) {
        handlers.get(type)?.delete(cb);
      },
      dispatch(type: string) {
        for (const cb of handlers.get(type) ?? []) cb();
      },
      listenerCount(type: string) {
        return handlers.get(type)?.size ?? 0;
      },
    };
  };

  const runNextFrame = (time: number) => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(time);
  };

  beforeEach(() => {
    resetReact();
    FakeLenis.instances = [];
    rafQueue = new Map();
    nextRafId = 1;
    rafScheduledCount = 0;
    reducedMotion = false;

    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: reducedMotion }),
    });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafScheduledCount += 1;
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });
  });

  afterEach(() => {
    resetReact();
    vi.unstubAllGlobals();
  });

  it("isLenisIdle accurately detects settled vs active scroll state", () => {
    expect(isLenisIdle({ isScrolling: false, velocity: 0, targetScroll: 100, animatedScroll: 100 })).toBe(true);
    expect(isLenisIdle({ isScrolling: "smooth", velocity: 0, targetScroll: 100, animatedScroll: 100 })).toBe(false);
    expect(isLenisIdle({ isScrolling: false, velocity: 0.5, targetScroll: 100, animatedScroll: 100 })).toBe(false);
    expect(isLenisIdle({ isScrolling: false, velocity: 0, targetScroll: 105, animatedScroll: 100 })).toBe(false);
  });

  it("schedules 0 idle RAF frames at rest, stops after scroll settles, and wakes on new input or scrollTo", () => {
    const fakeEl = makeFakeEl();
    const { ref, lenis } = useSmoothScroll<HTMLElement>();
    (ref as { current: unknown }).current = fakeEl;
    for (const eff of reactState.pending) eff();
    reactState.pending = [];

    const inst = FakeLenis.instances[0]!;
    expect(inst).toBeDefined();
    expect(lenis.current).toBe(inst);
    // Zero idle RAF frames on mount!
    expect(rafScheduledCount).toBe(0);
    expect(rafQueue.size).toBe(0);

    // User wheels -> starts RAF loop until inertia settles
    inst.isScrolling = "smooth";
    inst.velocity = 10;
    inst.targetScroll = 10;
    inst.animatedScroll = 0;
    fakeEl.dispatch("wheel");
    expect(rafQueue.size).toBe(1);

    let time = 16;
    while (rafQueue.size > 0 && time < 1000) {
      runNextFrame(time);
      time += 16;
    }
    expect(isLenisIdle(inst)).toBe(true);
    expect(rafQueue.size).toBe(0);

    const callsAtRest = rafScheduledCount;
    // Further frames are NOT scheduled while idle
    expect(rafQueue.size).toBe(0);
    expect(rafScheduledCount).toBe(callsAtRest);

    // Programmatic scrollTo wakes RAF again
    (lenis.current as unknown as InstanceType<typeof FakeLenis>).scrollTo(200);
    expect(rafQueue.size).toBe(1);
    expect(rafScheduledCount).toBe(callsAtRest + 1);

    // Cleanup cancels pending RAF, removes listeners, and destroys Lenis
    resetReact();
    expect(rafQueue.size).toBe(0);
    expect(inst.destroyed).toBe(true);
    expect(fakeEl.listenerCount("wheel")).toBe(0);
  });

  it("falls back to native scroll under prefers-reduced-motion", () => {
    reducedMotion = true;
    const fakeEl = makeFakeEl();
    const { ref } = useSmoothScroll<HTMLElement>();
    (ref as { current: unknown }).current = fakeEl;
    for (const eff of reactState.pending) eff();

    expect(FakeLenis.instances).toHaveLength(0);
    expect(rafScheduledCount).toBe(0);
  });
});
