"use client";
import { useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useOne } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/fields";

const endpoint = "/admin/connectors/mailgun";
const input = "mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground";
type Config = {
  configured: boolean;
  domain?: string;
  region?: string;
  from?: string;
  sandbox?: boolean;
  system?: boolean;
  approvals?: boolean;
};

export function MailgunSection() {
  const ru = useI18n().lang === "ru";
  const { data, error, setData } = useOne<Config>(endpoint);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  const [result, setResult] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>, send: boolean) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const fields = new FormData(form);
    const body = Object.fromEntries(fields);
    setBusy(true);
    try {
      if (send) {
        setResult("");
        await api(endpoint + "/send", { method: "POST", body });
        form.reset();
        setResult(ru ? "Mailgun принял письмо в очередь." : "Mailgun queued the message.");
      } else {
        setSaved("");
        const config = await api<Config>(endpoint, {
          method: "PUT",
          body: { ...body, approvals: fields.has("approvals"), system: fields.has("system") },
        });
        setData(config);
        (form.elements.namedItem("key") as HTMLInputElement).value = "";
        setSaved(ru ? "Домен проверен, настройки сохранены." : "Domain checked and settings saved.");
      }
    } catch {
      if (send)
        setResult(
          ru
            ? "Отправка не подтверждена. Проверьте получателя и журнал Mailgun перед повтором."
            : "Sending not confirmed. Check the recipient and Mailgun log before retrying.",
        );
      else
        setSaved(
          ru
            ? "Проверьте ключ, регион, активность домена и адрес отправителя."
            : "Check the API key, region, domain status and sender address.",
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page
      testId="mailgun"
      title="Mailgun"
      lead={ru ? "Исходящие письма от имени Meridian" : "Outgoing email from Meridian"}
    >
      {error && <p role="alert">{ru ? "Не удалось загрузить настройки" : "Could not load settings"}</p>}
      {data && (
        <div className="grid items-start gap-6 text-sm xl:grid-cols-2">
          <Card title={ru ? "Подключение" : "Connection"}>
            <form key={JSON.stringify(data)} className="space-y-4" onSubmit={(e) => void submit(e, false)}>
              <label className="block">
                {ru ? "Регион" : "Region"}
                <select className={input} name="region" defaultValue={data.region}>
                  <option value="us">US</option>
                  <option value="eu">EU</option>
                </select>
              </label>
              <label className="block">
                {ru ? "Домен отправки" : "Sending domain"}
                <input
                  className={input}
                  required
                  name="domain"
                  defaultValue={data.domain}
                  placeholder="mg.example.com"
                />
              </label>
              <label className="block">
                {ru ? "Адрес отправителя" : "Sender email"}
                <input
                  className={input}
                  required
                  name="from"
                  type="email"
                  defaultValue={data.from}
                  placeholder="meridian@mg.example.com"
                />
              </label>
              <label className="block">
                {ru ? "API-ключ Mailgun" : "Mailgun API key"}
                <input
                  className={input}
                  autoComplete="new-password"
                  type="password"
                  name="key"
                  required={!data.configured}
                  placeholder={
                    data.configured ? (ru ? "Сохранён. Заполните для замены" : "Saved. Enter to replace") : ""
                  }
                />
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="approvals" defaultChecked={data.approvals} />
                {ru
                  ? "Уведомлять о доступе после одобрения входа через Google"
                  : "Email users when Google access is approved"}
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="system" defaultChecked={data.system} />
                {ru ? "Отправлять системные письма через Mailgun" : "Use Mailgun for system email"}
              </label>
              <Button type="submit" disabled={busy}>
                {ru ? "Проверить и сохранить" : "Check and save"}
              </Button>
              {saved && <p role="status">{saved}</p>}
            </form>
          </Card>
          <Card title={ru ? "Новое письмо" : "New message"}>
            {data.configured ? (
              <form className="space-y-4" onSubmit={(e) => void submit(e, true)}>
                <p className="break-all text-muted-foreground">{data.from}</p>
                {data.sandbox && (
                  <p className="rounded-lg bg-muted p-3">
                    {ru
                      ? "Тестовый домен. Письма доступны только подтверждённым в Mailgun получателям."
                      : "Sandbox. Only recipients authorized in Mailgun can receive email."}
                  </p>
                )}
                <label className="block">
                  {ru ? "Кому" : "To"}
                  <input type="email" required name="to" className={input} />
                </label>
                <label className="block">
                  {ru ? "Тема" : "Subject"}
                  <input required maxLength={250} name="subject" className={input} />
                </label>
                <label className="block">
                  {ru ? "Сообщение" : "Message"}
                  <textarea className={input} required name="text" maxLength={30000} rows={6} />
                </label>
                <Button disabled={busy} type="submit">
                  {ru ? "Отправить письмо" : "Send email"}
                </Button>
                {result && <p role="status">{result}</p>}
              </form>
            ) : (
              <p>{ru ? "Сначала подключите домен." : "Connect a domain first."}</p>
            )}
          </Card>
        </div>
      )}
    </Page>
  );
}
