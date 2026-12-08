"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils";

/** Видео-вордмарк megabrain — копия клиента (megabrain-client/renderer/components/app.tsx). */
export function VideoWordmark({ compact = false }: { compact?: boolean }) {
  const Tag = compact ? "span" : "h1";
  const busy = useRef(false);
  // Пересборка по клику: анимации букв проигрываются назад (буквы разлетаются), затем снова вперёд, быстрее первого раза.
  const reassemble = async (e: import("react").MouseEvent<HTMLElement>) => {
    if (busy.current) return;
    const anims = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(".fly-letter")).flatMap((el) => el.getAnimations());
    if (anims.length === 0) return;
    busy.current = true;
    try {
      // Пересборка на 40% быстрее первого появления.
      const speed = 1.4;
      for (const a of anims) {
        a.playbackRate = -speed;
        a.play();
      }
      await Promise.all(anims.map((a) => a.finished));
      for (const a of anims) {
        a.playbackRate = speed;
        a.play();
      }
      await Promise.all(anims.map((a) => a.finished));
    } catch {
      // анимацию отменили (экран сменился) — ничего не делаем
    } finally {
      busy.current = false;
    }
  };
  return (
    <Tag
      className={cn("relative isolate shrink-0 overflow-hidden select-none", compact ? "inline-block" : "w-fit cursor-pointer")}
      aria-label="megabrain"
      onClick={compact ? undefined : (e) => void reassemble(e)}
      data-testid={compact ? undefined : "wordmark"}
    >
      {/* Постоянная подложка: буквы видны и там, где кадр волны тёмный. */}
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-0",
          compact ? "bg-[linear-gradient(90deg,#2a1d6e_0%,#34207a_50%,#241a66_100%)]" : "bg-[linear-gradient(90deg,#1c1450_0%,#24145a_50%,#171246_100%)]",
        )}
      />
      <video
        className={cn("absolute inset-0 h-full w-full object-cover mix-blend-screen", compact ? "brightness-[1.4] contrast-[1.1]" : "scale-110 brightness-[1.2] contrast-[1.1]")}
        src="/media/login-wave.mp4"
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
      />
      <span
        aria-hidden="true"
        className={cn(
          "relative block font-black text-white mix-blend-multiply",
          compact
            ? "bg-black px-0.5 pb-[0.12em] text-[1.6rem] leading-[1.05] tracking-[-0.04em]"
            : "bg-black px-[0.06em] pt-[0.05em] pb-[0.22em] text-center whitespace-nowrap text-[clamp(3.5rem,12.5vw,9.5rem)] leading-[1] tracking-[-0.045em]",
        )}
      >
        {compact
          ? "megabrain"
          : Array.from("megabrain").map((ch, i) => (
              <span key={i} className="fly-letter">
                {ch}
              </span>
            ))}
      </span>
    </Tag>
  );
}
