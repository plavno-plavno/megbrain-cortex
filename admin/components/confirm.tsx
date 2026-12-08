"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/fields";
import { ApiError } from "@/lib/api";

/**
 * Подтверждение останавливающего действия (задача 11.10): называет объект и последствия, просит основание.
 * Ошибка API показывается в диалоге; состояние на экране обновляет вызывающий только по ответу сервера.
 */
export function Confirm({
  title,
  object,
  consequences,
  action,
  onConfirm,
  onClose,
}: {
  title: string;
  object: string;
  consequences: string;
  action: string;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Не удалось выполнить действие");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="anim-fade fixed inset-0 z-50 grid place-items-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        data-testid="confirm"
        onClick={(e) => e.stopPropagation()}
        className="anim-scale w-full max-w-md space-y-5 rounded-3xl border border-input bg-card p-6"
      >
        <div>
          <h2 id="confirm-title" className="text-lg font-semibold">
            {title}
          </h2>
          <p className="mt-1 text-sm font-medium" data-testid="confirm-object">
            {object}
          </p>
          <p className="mt-2 text-sm text-muted-foreground" data-testid="confirm-consequences">
            {consequences}
          </p>
        </div>
        <Field label="Основание (попадёт в журнал)" value={reason} onChange={setReason} testId="confirm-reason" autoFocus />
        {error ? (
          <p role="alert" className="text-sm text-destructive" data-testid="confirm-error">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void go()} data-testid="confirm-ok">
            {action}
          </Button>
        </div>
      </div>
    </div>
  );
}
