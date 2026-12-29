"use client";
import { useState } from "react";
import { useI18n } from "@/lib/i18n";
import { api } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/fields";

type Policy = {
  account: boolean;
  bot: boolean;
  allowAccountSharing: boolean;
  externalModels: boolean;
  historyDays: number;
};
type Source = {
  id: string;
  chat: string;
  mode: "account" | "bot";
  owner: string;
  audience: string;
  days: number;
  state: string;
  until?: string;
  media: string[];
  externalModels: boolean;
};
const controls = {
  account: "Серверная синхронизация через аккаунт",
  bot: "Бот в группах",
  allowAccountSharing: "Доступ пространства к чатам из аккаунта",
  externalModels: "Разрешать внешние модели для отдельно одобренных источников",
};
const states: Record<string, string> = {
  pending: "Требуется проверка",
  active: "Активен",
  paused: "На паузе",
  revoked: "Доступ отозван",
};
const kinds: Record<string, string> = { document: "документы", image: "фото и OCR", voice: "голосовые" };
const input = "block rounded-lg border border-border px-3 py-2 bg-background";
const base = "/admin/connectors";
export function sourceAllowed(policy: Policy, source: Pick<Source, "mode" | "audience" | "days">) {
  return (
    policy[source.mode] &&
    (source.mode === "bot" || !source.audience.startsWith("shared:") || policy.allowAccountSharing) &&
    source.days <= policy.historyDays
  );
}
export function ConnectorsSection() {
  const { t, locale } = useI18n();
  const { data, error, reload } = useOne<{ locked?: boolean; policy: Policy; sources: Source[] }>(base);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState("");
  async function save(path: string, method: string, body?: unknown) {
    setBusy(true);
    setMessage("");
    try {
      await api(base + path, { method, body });
      setSelected("");
      setMessage("Изменения сохранены");
      await reload();
    } catch {
      setMessage("Изменения не сохранены. Проверьте права, политику и сроки.");
    } finally {
      setBusy(false);
    }
  }
  const policy = data?.policy;
  return (
    <Page
      testId="connectors"
      title="Telegram"
      lead={t("Управляйте источниками Meridian Connectors. Содержимое переписки здесь не отображается.")}
      actions={
        <Button disabled={busy} onClick={() => void reload()}>
          {t("Обновить")}
        </Button>
      }
    >
      {error && <p role="alert">{t("Не удалось загрузить настройки")}</p>}
      {message && <p role="status">{t(message)}</p>}
      {data && policy && (
        <>
          <Card>
            <form
              key={JSON.stringify(policy)}
              className="space-y-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void save("/policy", "PUT", {
                  ...Object.fromEntries(Object.keys(controls).map((key) => [key, f.has(key)])),
                  historyDays: Number(f.get("historyDays")),
                });
              }}
            >
              <h2 className="font-semibold">{t("Политика организации")}</h2>
              {data.locked && (
                <p role="status">{t("Подключение реальных чатов заблокировано на сервере до допуска к пилоту.")}</p>
              )}
              <fieldset className="space-y-4" disabled={data.locked}>
                {Object.entries(controls).map(([key, label]) => (
                  <label className="block" key={key}>
                    <input type="checkbox" name={key} defaultChecked={policy[key as keyof typeof controls]} /> {t(label)}
                  </label>
                ))}
                <label className="block">
                  {t("Максимальная глубина истории в днях")}
                  <input
                    className={input}
                    type="number"
                    name="historyDays"
                    min={0}
                    max={3650}
                    required
                    defaultValue={policy.historyDays}
                  />
                </label>
                <Button type="submit" disabled={busy}>
                  {t("Сохранить политику")}
                </Button>
              </fieldset>
            </form>
          </Card>
          <h2 className="font-semibold">{t("Заявки и подключения")}</h2>
          {!data.sources.some((s) => s.state !== "deleted") && <p>{t("Активных заявок и подключений нет.")}</p>}
          {data.sources
            .filter((s) => s.state !== "deleted")
            .map((s) => {
              const allowed = sourceAllowed(policy, s);
              const expired = s.state !== "revoked" && s.until && Date.parse(s.until) <= Date.now();
              return (
                <Card key={s.id}>
                  <div className="space-y-3 text-sm">
                    <h3 className="font-semibold">
                      {t(s.mode === "bot" ? "Бот" : "Аккаунт")} · {s.chat} ·{" "}
                      {t(expired ? "Разрешение истекло" : states[s.state] ?? s.state)}
                    </h3>
                    <p>
                      {t("Владелец")} {s.owner} · {t("Аудитория")} {s.audience} ·{" "}
                      {s.days ? t("Дней истории: {days}", { days: s.days }) : t("Только новые сообщения")}
                    </p>
                    <p>
                      {t("Текст")}{s.media.map((m) => ", " + t(kinds[m] ?? m))} · {t("Внешние модели")}{" "}
                      {allowed && !expired && s.state !== "revoked" && policy.externalModels && s.externalModels
                        ? t("разрешены")
                        : t("запрещены")}
                    </p>
                    {s.until && <p>{t("Срок разрешения до")} {new Date(s.until).toLocaleString(locale)}</p>}
                    {!allowed && <p>{t("Политика блокирует это подключение.")}</p>}
                    {s.state !== "revoked" && (
                      <Button disabled={busy} onClick={() => setSelected(selected === s.id ? "" : s.id)}>
                        {t(selected === s.id ? "Свернуть" : "Проверить доступ")}
                      </Button>
                    )}
                    {selected === s.id && (
                      <>
                        {allowed && (s.state === "pending" || expired) && (
                          <form
                            className="space-y-3"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const f = new FormData(e.currentTarget);
                              void save("/" + s.id + "/approve", "POST", {
                                chat: s.chat,
                                audience: s.audience,
                                media: s.media,
                                provider: f.get("provider"),
                                participants: f.get("participants"),
                                purpose: "telegram-context",
                                externalModels: policy.externalModels && f.has("externalModels"),
                                until: new Date(String(f.get("until"))).toISOString(),
                              });
                            }}
                          >
                            <p>
                              {t("Укажите идентификаторы подтверждений для использования чата в контексте Meridian. Проверьте аудиторию, вложения и срок действия согласий.")}
                            </p>
                            <label className="block">
                              {t("Разрешение провайдера")}
                              <input className={input} required pattern={"[A-Za-z0-9_\\-]{1,120}"} name="provider" />
                            </label>
                            <label className="block">
                              {t("Согласия участников")}
                              <input
                                className={input}
                                required
                                pattern={"[A-Za-z0-9_\\-]{1,120}"}
                                name="participants"
                              />
                            </label>
                            <label className="block">
                              {t("Действует до, местное время")}
                              <input className={input} type="datetime-local" required name="until" />
                            </label>
                            <label className="block">
                              <input type="checkbox" name="externalModels" disabled={!policy.externalModels} />{" "}
                              {t("Разрешить передачу внешним моделям")}
                            </label>
                            <Button type="submit" disabled={busy}>
                              {t("Одобрить источник")}
                            </Button>
                          </form>
                        )}
                        <Button disabled={busy} onClick={() => void save("/" + s.id + "/permit", "DELETE")}>
                          {t("Отозвать доступ")}
                        </Button>
                      </>
                    )}
                  </div>
                </Card>
              );
            })}
        </>
      )}
    </Page>
  );
}
