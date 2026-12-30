"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useOne } from "@/lib/use-list";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/fields";

const endpoint = "/admin/google-requests";
interface Queue {
  enabled: boolean;
  callback: string;
  autoApproveDomain?: string;
  items: { id: string; email: string; requestedAt: string }[];
}

export function GoogleRequests() {
  const { lang, locale } = useI18n();
  const ru = lang === "ru";
  const { data, error, reload } = useOne<Queue>(endpoint);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function review(id: string, decision: "approved" | "rejected") {
    setBusy(true);
    try {
      const result = await api<{ notification?: "queued" | "disabled" | "unconfirmed" }>(
        endpoint + "/" + id + "/" + decision,
        { method: "POST", body: {} },
      );
      if (decision === "rejected") setMessage(ru ? "Заявка отклонена." : "Request rejected.");
      else if (result.notification === "queued")
        setMessage(ru ? "Доступ одобрен. Mailgun принял письмо в очередь." : "Approved. Mailgun queued the email.");
      else if (result.notification === "unconfirmed")
        setMessage(
          ru
            ? "Доступ одобрен. Отправка не подтверждена. Проверьте журнал Mailgun."
            : "Approved. Sending was not confirmed. Check the Mailgun log.",
        );
      else
        setMessage(
          ru
            ? "Доступ одобрен. Уведомления выключены. Попросите пользователя войти снова."
            : "Approved. Notifications are off. Ask the user to sign in again.",
        );
      await reload();
    } catch {
      setMessage(
        ru ? "Не удалось принять решение. Обновите список." : "Could not review this request. Refresh the list.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title={ru ? "Заявки на вход через Google" : "Google sign-in requests"} testId="google-requests">
      <div className="flex items-center gap-4 text-sm">
        <div className="min-w-0 flex-1 text-muted-foreground">
          {data?.enabled && data.autoApproveDomain && (
            <p className="mb-2 text-foreground">
              {ru
                ? "Автоматический вход для подтверждённых аккаунтов Google Workspace"
                : "Automatic sign-in for verified Google Workspace accounts"}{" "}
              <strong dir="ltr">@{data.autoApproveDomain}</strong>
            </p>
          )}
          {error ? (
            <p role="alert">{ru ? "Не удалось загрузить заявки" : "Could not load requests"}</p>
          ) : (
            data &&
            (!data.enabled ? (
              <p>{ru ? "Вход через Google ещё не настроен." : "Google sign-in is not configured."}</p>
            ) : (
              <p>
                {data.items.length
                  ? ru
                    ? "Одобряйте только знакомые адреса. Аккаунт создаётся при следующем входе."
                    : "Approve only recognized addresses. Accounts are created at the next sign-in."
                  : ru
                    ? "Новых заявок нет"
                    : "No pending requests"}
              </p>
            ))
          )}
          {message && <p role="status">{message}</p>}
        </div>
        <Button variant="outline" disabled={busy} onClick={() => void reload()}>
          {ru ? "Обновить" : "Refresh"}
        </Button>
      </div>
      {data?.items.map((row) => (
        <div key={row.id} className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-3 text-sm">
          <div className="min-w-0 flex-1">
            <p className="break-all">{row.email}</p>
            <p className="text-xs text-muted-foreground">{new Date(row.requestedAt).toLocaleString(locale)}</p>
          </div>
          <Button disabled={busy} onClick={() => void review(row.id, "approved")}>
            {ru ? "Одобрить" : "Approve"}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void review(row.id, "rejected")}>
            {ru ? "Отклонить" : "Reject"}
          </Button>
        </div>
      ))}
    </Card>
  );
}
