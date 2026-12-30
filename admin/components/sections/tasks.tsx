"use client";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import type { Can } from "../console";

interface Task {
  id: string;
  owner: string;
  agentId: string;
  context: string;
  spaceId?: string;
  revision: number;
  mode: string;
  sourceName?: string;
  action: string;
  status: string;
  stale: boolean;
  checks: number;
  skipped: number;
  calls: number;
  tokens: number;
  maxCalls: number;
  matches: number;
  updatedAt: string;
  nextAt?: number;
  lastAt?: number;
  expiresAt: string;
  fault?: string;
  trigger: { kind: string };
  history: Array<{ at: number; check: number; status: string; fault?: string; tokens: number }>;
}
const name: Record<string, string> = {
  running: "Выполняется",
  waiting: "Ожидание",
  waiting_approval: "Ждёт решения владельца",
  paused: "Пауза",
  failed: "Сбой",
  completed: "Выполнено",
  expired: "Истёк срок",
  cancelled: "Отменено",
  notify: "Уведомление",
  transfer: "Перенос",
  analyze: "Анализ",
  event: "Событие",
  interval: "Интервал",
  daily: "Расписание",
  at: "Однократно",
  agent: "Агент",
  hybrid: "Код и агент",
  code: "Код",
  dialog: "Диалог",
  space: "Пространство",
  thread: "Тред",
  none: "Без переписки",
  access: "Права отозваны или недостаточны",
  source: "Проверить источник",
  delivery: "Ошибка доставки",
  runtime: "Исполнитель не ответил",
  verify: "Нужна сверка записи",
  conflict: "Конфликт значений",
  budget: "Лимит расходов",
  model: "Ошибка модели или учёта",
  schedule: "Проверить расписание",
  restart: "Перезапустить",
  pause: "Приостановить",
  resume: "Продолжить",
  cancel: "Остановить",
};
const date = (v: string | number) => new Date(v).toLocaleString();
const complete = (r: Task) => ["completed", "expired", "cancelled"].includes(r.status);
const attention = (r: Task) => r.stale || r.status === "failed" || r.status === "waiting_approval";
export function TasksSection({ can }: { can: Can }) {
  const t = useT(),
    label = (s: string) => t(name[s] ?? s);
  const [rows, setRows] = useState<Task[]>();
  const [owner, setOwner] = useState("");
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("Все");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{ id: string; revision: number; command: string }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const data = await api<Task[]>("/admin/tasks?page=" + page + "&owner=" + owner, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setRows(data);
          setError("");
        }
      } catch {
        if (!controller.signal.aborted) setError("Не удалось получить поручения");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void load(), 15000);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [page, owner, refresh]);
  async function submit() {
    setBusy(true);
    try {
      await api("/admin/tasks/control", { method: "POST", body: pending });
      setPending(undefined);
      setTimeout(() => setRefresh((n) => n + 1), 800);
    } catch {
      setError("Не удалось выполнить команду. Обновите данные.");
    } finally {
      setBusy(false);
    }
  }
  const filters: Record<string, (r: Task) => boolean> = {
    Все: () => true,
    "Требуют внимания": attention,
    Активные: (r) => !complete(r) && !attention(r),
    Завершённые: complete,
  };
  return (
    <div className="space-y-5 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="me-auto text-2xl font-semibold">{t("Фоновые поручения")}</h1>
        <input
          aria-label={t("ID пользователя")}
          inputMode="numeric"
          value={owner}
          onChange={(e) => {
            setOwner(e.target.value.replace(/\D/g, "").slice(0, 9));
            setPage(0);
            setRows(undefined);
          }}
          placeholder={t("ID пользователя")}
          className="w-44 rounded-full border border-input bg-transparent px-4 py-2"
        />
        <Button variant="outline" onClick={() => setRefresh((n) => n + 1)}>
          <RefreshCw size={14} />
          {t("Обновить")}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {Object.entries(filters).map(([k, p]) => (
          <Button key={k} variant={k === filter ? "default" : "ghost"} onClick={() => setFilter(k)}>
            {t(k)} {rows?.filter(p).length}
          </Button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {t(error)}
        </p>
      )}
      {!rows && !error && <p>{t("Загрузка…")}</p>}
      {rows && !rows.some(filters[filter]!) && <p className="rounded-2xl border p-6 text-muted-foreground">{t("Поручений нет")}</p>}
      <div className="divide-y rounded-2xl border">
        {rows?.filter(filters[filter]!).map((r) => {
          const button = (cmd: string) => (
            <Button variant="outline" disabled={busy} onClick={() => setPending({ command: cmd, id: r.id, revision: r.revision })}>
              {label(cmd)}
            </Button>
          );
          return (
            <details key={r.id} className="p-4">
              <summary className="cursor-pointer">
                <span className="inline-grid w-[95%] grid-cols-2 items-center gap-3 align-middle xl:grid-cols-4">
                  <span className="break-all font-medium">
                    {r.owner} · {r.agentId}
                    <small className="block text-muted-foreground">
                      {label(r.action)} · {label(r.trigger.kind)}
                    </small>
                  </span>
                  <span className={attention(r) ? "text-amber-500" : ""}>
                    {r.stale ? t("Задержка") : label(r.status)}
                    <small className="block">{r.fault && label(r.fault)}</small>
                  </span>
                  <span>
                    {label(r.mode)} · {label(r.context)}
                    <small className="block text-muted-foreground">
                      {r.calls}/{r.maxCalls} {t("вызовов")} · {r.tokens} {t("токенов")}
                    </small>
                  </span>
                  <span>
                    {t("Обновлено")}
                    <small className="block text-muted-foreground">{date(r.updatedAt)}</small>
                  </span>
                </span>
              </summary>
              <div className="mt-4 space-y-2 break-words rounded-xl bg-muted/40 p-4">
                <p>
                  {r.id} · {r.sourceName} {r.spaceId}
                </p>
                <p>
                  {t("Проверок")} {r.checks} · {t("Пропущено")} {r.skipped} · {t("Результатов")} {r.matches}
                </p>
                <p>
                  {t("Срок")} {date(r.expiresAt)} {r.status === "waiting" && r.nextAt && " · " + t("Следующая проверка") + " " + date(r.nextAt)}
                </p>
                {can("admin:runs:stop") && !complete(r) && (
                  <div className="flex flex-wrap gap-2">
                    {pending?.id === r.id && pending.revision === r.revision ? (
                      <>
                        <Button disabled={busy} onClick={() => void submit()}>
                          {t("Подтвердить")} · {label(pending.command)}
                        </Button>
                        <Button variant="ghost" onClick={() => setPending(undefined)}>
                          {t("Назад")}
                        </Button>
                      </>
                    ) : (
                      <>
                        {r.status === "waiting" && button("pause")}
                        {can("admin:agents:publish") && r.status === "failed" && button("restart")}
                        {can("admin:agents:publish") && r.status === "paused" && button("resume")}
                        {button("cancel")}
                      </>
                    )}
                  </div>
                )}
                {r.history
                  .slice()
                  .reverse()
                  .map((h, i) => (
                    <p key={i} className="text-xs text-muted-foreground">
                      {date(h.at)} · #{h.check} · {label(h.status)} {h.fault && label(h.fault)} · {h.tokens} {t("токенов")}
                    </p>
                  ))}
              </div>
            </details>
          );
        })}
      </div>
      <div className="flex gap-3">
        {page > 0 && <Button onClick={() => setPage(page - 1)}>{t("Назад")}</Button>}
        {rows?.length === 100 && <Button onClick={() => setPage(page + 1)}>{t("Далее")}</Button>}
      </div>
    </div>
  );
}
