"use client";

import { useState } from "react";
import { Dialog } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Area } from "@/components/ui/fields";
import type { Danger } from "@/lib/builder/diff";

/**
 * Публикация черновика (концепт конструктора 7): заметка обязательна. Если стало опаснее —
 * черновик уходит на проверку другому человеку с правом публикации.
 */
export function PublishDialog({
  open,
  onOpenChange,
  dangers,
  nextVersion,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  dangers: Danger[];
  nextVersion: number;
  onSubmit: (note: string) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const review = dangers.length > 0;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(note.trim());
      setNote("");
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-fade fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Content className="anim-scale fixed top-1/2 left-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 space-y-5 rounded-3xl border border-input bg-card p-6 outline-none" data-testid="publish-dialog">
          <div>
            <Dialog.Title className="text-lg font-semibold">{review ? "Отправить на проверку" : `Опубликовать версию ${nextVersion}`}</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-muted-foreground">
              {review
                ? "Версия стала опаснее — её публикует другой человек с правом публикации. Проверяющий увидит отличия и этот список."
                : "Новые запуски получат эту версию. Идущие запуски остаются на своей. Откат — включением прежней версии."}
            </Dialog.Description>
          </div>
          {review ? (
            <ul className="space-y-1 rounded-xl border border-amber-300/30 bg-amber-300/5 px-4 py-3 text-sm text-amber-100">
              {dangers.map((d, i) => (
                <li key={i}>{d.text}</li>
              ))}
            </ul>
          ) : null}
          <Area value={note} onChange={setNote} testId="publish-note" rows={3} placeholder="Что изменилось — обязательно" />
          {error ? (
            <p role="alert" className="text-sm text-destructive" data-testid="publish-error">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button variant="ghost">Отмена</Button>
            </Dialog.Close>
            <Button disabled={busy || !note.trim()} onClick={() => void go()} data-testid="publish-ok">
              {review ? "Отправить на проверку" : "Опубликовать"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
