"use client";

/** Ошибка админ-API: код, сообщение и (для спеки агента) ошибки полей. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly errors: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

export interface Page<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

const csrf = () => document.cookie.split("; ").find((c) => c.startsWith("mb_csrf="))?.slice(8) ?? "";

let onUnauthorized: () => void = () => undefined;
/** Что делать, когда сессия кончилась или отозвана (возврат на экран входа). */
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

/** Запрос к админ-API через прокси консоли: токен — в cookie HttpOnly, CSRF — в заголовке. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const r = await fetch(`/api${path}`, {
    method,
    headers: method === "GET" ? {} : { "content-type": "application/json", "x-csrf-token": csrf() },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
  });
  const text = await r.text();
  const json = (text ? JSON.parse(text) : null) as Record<string, unknown> | null;
  if (r.status === 401) {
    onUnauthorized();
    throw new ApiError(401, "unauthenticated", "Сессия закончилась");
  }
  if (!r.ok) {
    const code = String(json?.code ?? json?.error ?? r.status);
    const raw = json?.message;
    const message = Array.isArray(raw) ? raw.join("; ") : typeof raw === "string" ? raw : ERRORS[code] ?? `Ошибка ${r.status}`;
    throw new ApiError(r.status, code, ERRORS[code] ?? message, (json?.errors as ApiError["errors"]) ?? []);
  }
  return json as T;
}

const ERRORS: Record<string, string> = {
  forbidden: "Недостаточно прав для этого действия",
  "403": "Недостаточно прав для этого действия",
  not_found: "Объект не найден",
  conflict: "Действие недоступно в текущем состоянии",
  invalid_permission: "Право должно иметь вид «ресурс:действие»",
  invalid_spec: "Спецификация агента не прошла проверку",
  mcp_unavailable: "Сервер подключения недоступен",
  version_not_found: "Версия не найдена",
  unknown_role: "Роль не найдена",
};

export const fmt = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "—");
