"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils";

/** Meridian0 video wordmark — copied from the client (megabrain-client/renderer/components/ui/wordmark.tsx). */
export function VideoWordmark({ compact = false }: { compact?: boolean }) {
  const Tag = compact ? "span" : "h1";
  const busy = useRef(false);
  // Reassemble on click: letter animations play in reverse (letters scatter), then forward again faster than the first time.
  const reassemble = async (e: import("react").MouseEvent<HTMLElement>) => {
    if (busy.current) return;
    const anims = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(".fly-letter")).flatMap((el) => el.getAnimations());
    if (anims.length === 0) return;
    busy.current = true;
    try {
      // Reassembly is 40% faster than the initial reveal.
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
      // animation was cancelled (screen changed) — do nothing
    } finally {
      busy.current = false;
    }
  };
  return (
    <Tag
      className={cn("relative isolate shrink-0 overflow-hidden select-none", compact ? "inline-block" : "w-fit cursor-pointer")}
      dir="ltr"
      role={compact ? "img" : undefined}
      aria-label="Meridian0"
      onClick={compact ? undefined : (e) => void reassemble(e)}
      data-testid={compact ? undefined : "wordmark"}
    >
      {/* Constant backdrop: letters remain visible even where the wave frame is dark. */}
      <span aria-hidden="true" className={cn("absolute inset-0", compact ? "bg-[linear-gradient(90deg,#9a82ff_0%,#795bed_50%,#aa94ff_100%)]" : "bg-[linear-gradient(90deg,#785ae8_0%,#6945da_50%,#8c71fa_100%)]")} />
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
          "relative block whitespace-nowrap font-black text-white mix-blend-multiply",
          compact
            ? "bg-black px-0.5 pb-[0.12em] text-[1.92rem] leading-[1.05] tracking-[-0.04em]"
            : "bg-black px-[0.06em] pt-[0.05em] pb-[0.22em] text-center text-[min(12.5vw,9.5rem)] leading-[1] tracking-[-0.045em]",
        )}
      >
        {compact
          ? "Meridian"
          : Array.from("Meridian").map((ch, i) => (
              <span key={i} className="fly-letter">
                {ch}
              </span>
            ))}
        <span className={cn("wordmark-zero", !compact && "fly-letter")}>
          <span className="spring-logo block size-full bg-current" />
        </span>
      </span>
    </Tag>
  );
}
