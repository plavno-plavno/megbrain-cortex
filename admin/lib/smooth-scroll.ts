"use client";

import Lenis from "lenis";
import { useEffect, useRef } from "react";

export type LenisMotionState = Pick<Lenis, "isScrolling" | "velocity" | "targetScroll" | "animatedScroll">;

/** Returns true when Lenis has settled and no further animation frames are needed. */
export function isLenisIdle(l: LenisMotionState): boolean {
  return (
    !l.isScrolling &&
    Math.abs(l.velocity) < 0.01 &&
    Math.abs(l.targetScroll - l.animatedScroll) < 0.5
  );
}

/**
 * Smooth scrolling (Lenis) for an `overflow-y-auto` container using an on-demand
 * `requestAnimationFrame` loop that stops completely when the container is idle
 * and wakes automatically on user scroll/input or programmatic `scrollTo`.
 * Falls back to native scrolling under `prefers-reduced-motion`.
 */
export function useSmoothScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const lenis = useRef<Lenis | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (
      !el ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    const l = new Lenis({
      wrapper: el,
      content: (el.firstElementChild as HTMLElement | null) ?? el,
      duration: 1.1,
      easing: (t) => 1 - Math.pow(1 - t, 4),
      smoothWheel: true,
    });
    lenis.current = l;

    let raf = 0;
    let destroyed = false;

    const loop = (time: number) => {
      raf = 0;
      if (destroyed) return;
      l.raf(time);
      if (!isLenisIdle(l)) {
        raf = requestAnimationFrame(loop);
      }
    };

    const wake = () => {
      if (destroyed || raf !== 0) return;
      raf = requestAnimationFrame(loop);
    };

    const origScrollTo = l.scrollTo.bind(l);
    l.scrollTo = ((...args: Parameters<Lenis["scrollTo"]>) => {
      origScrollTo(...args);
      wake();
    }) as Lenis["scrollTo"];

    const unsubScroll = l.on("scroll", wake);
    const unsubVirtual = l.on("virtual-scroll", wake);
    const passive: AddEventListenerOptions = { passive: true };
    el.addEventListener("wheel", wake, passive);
    el.addEventListener("touchstart", wake, passive);
    el.addEventListener("touchmove", wake, passive);
    el.addEventListener("scroll", wake, passive);
    el.addEventListener("keydown", wake);

    return () => {
      destroyed = true;
      if (raf !== 0) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      el.removeEventListener("wheel", wake, passive);
      el.removeEventListener("touchstart", wake, passive);
      el.removeEventListener("touchmove", wake, passive);
      el.removeEventListener("scroll", wake, passive);
      el.removeEventListener("keydown", wake);
      unsubScroll();
      unsubVirtual();
      l.destroy();
      lenis.current = null;
    };
  }, []);
  return { ref, lenis };
}
