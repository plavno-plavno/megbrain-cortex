"use client";

/** Admin API error: code, message, and (for agent spec) field errors. */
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

const csrf = () =>
  document.cookie
    .split("; ")
    .find((c) => c.startsWith("mb_csrf="))
    ?.slice(8) ?? "";

let onUnauthorized: () => void = () => undefined;
/** Handler for when the session expires or is revoked (redirect to login screen). */
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

/** Returns true when an error represents a cancelled fetch (`AbortController.abort()`). */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { name?: unknown }).name === "AbortError";
}

/** Admin API request via console proxy: token in HttpOnly cookie, CSRF token in header. */
export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const r = await fetch(`/api${path}`, {
    method,
    headers: method === "GET" ? {} : { "content-type": "application/json", "x-csrf-token": csrf() },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
    signal: init.signal,
  });
  const text = await r.text();
  const json = (text ? JSON.parse(text) : null) as Record<string, unknown> | null;
  if (r.status === 401) {
    onUnauthorized();
    throw new ApiError(401, "unauthenticated", tr("Сессия закончилась"));
  }
  if (!r.ok) {
    const code = String(json?.code ?? (typeof json?.error === "string" && /^[a-z_]+$/.test(json.error) ? json.error : r.status));
    const raw = json?.message;
    const detail = Array.isArray(raw) ? raw.join("; ") : typeof raw === "string" ? raw : "";
    const params = (json?.params ?? {}) as Record<string, string | number>;
    const known = (params.variant && ERRORS[`${code}.${params.variant}`]) || ERRORS[code] || ERRORS[String(r.status)];
    // Message comes from the console dictionary; server technical details are only attached to input validation errors.
    const message = known ? tr(known, { detail, ...params }) + (WITH_DETAIL.has(code) && detail && !known.includes("{detail}") ? ` (${detail})` : "") : tr("Ошибка {status}", { status: r.status }) + (detail ? ` (${detail})` : "");
    throw new ApiError(r.status, code, message, (json?.errors as ApiError["errors"]) ?? []);
  }
  return json as T;
}

/**
 * Error messages by server code (server sends code and params; console builds the human-readable text).
 * `code.variant` is used when the server specifies a variant in `params.variant`. Placeholders come from `params`.
 */
const ERRORS: Record<string, string> = {
  forbidden: "Недостаточно прав для этого действия",
  "403": "Недостаточно прав для этого действия",
  unauthorized: "Нужно войти заново",
  session_revoked: "Сессия отозвана. Войдите заново",
  user_disabled: "Учётная запись отключена",
  not_found: "Объект не найден",
  "404": "Объект не найден",
  conflict: "Действие недоступно в текущем состоянии",
  "409": "Действие недоступно в текущем состоянии",
  "500": "Внутренняя ошибка сервера",
  "502": "Сервер недоступен",
  "503": "Сервер недоступен",
  invalid_request: "Запрос не прошёл проверку",
  "422": "Запрос не прошёл проверку",
  "400": "Запрос не прошёл проверку",
  invalid_sort: "Неверный порядок сортировки",
  invalid_permission: "Право должно иметь вид «ресурс:действие»",
  unknown_permission: "Неизвестное право консоли",
  unknown_role: "Роль не найдена",
  protected_role: "Системную роль удалить нельзя",
  role_in_use: "Роль используется и не может быть удалена",
  self_lockout: "Нельзя снять у себя права администратора — вы потеряете доступ к консоли",
  invalid_policy: "Политика роли заполнена неверно",
  invalid_spec: "Спецификация агента не прошла проверку",
  invalid_agent_id: "Идентификатор агента: латинские буквы, цифры и дефис",
  invalid_owner: "Владелец должен быть активным пользователем",
  agent_exists: "Агент с таким идентификатором уже есть",
  agent_id_immutable: "Идентификатор агента не меняется после первой публикации",
  agent_managed_by_ci: "Агента загружает CI — правка только в репозитории или после перевода в конструктор",
  agent_managed_by_builder: "Агента ведут в конструкторе — загрузка из CI отключена",
  agent_stopped: "Агент остановлен",
  agent_in_use: "Агента используют опубликованные агенты",
  version_not_found: "Версия не найдена",
  version_immutable: "Опубликованная версия не меняется",
  no_current_version: "У агента нет действующей версии",
  draft_not_found: "Черновик не найден",
  draft_conflict: "Черновик изменил другой автор",
  invalid_draft: "Черновик не прошёл проверку",
  note_required: "Нужна заметка о том, что изменилось",
  reason_required: "Нужно указать причину",
  not_in_review: "Черновик не на проверке",
  own_draft: "Свой черновик проверяет другой человек",
  storage_disabled: "Хранилище версий не настроено",
  storage_failed: "Не удалось записать в хранилище",
  connection_exists: "Подключение с таким идентификатором уже есть",
  connection_in_use: "Подключение используют опубликованные агенты",
  invalid_connection: "Подключение заполнено неверно",
  invalid_risk_class: "Неизвестный класс риска",
  mcp_unavailable: "Сервер не ответил как MCP (streamable HTTP): {detail}",
  "mcp_needs_auth.key_rejected": "Сервер отклонил ключ доступа. Проверьте ключ и его права.",
  "mcp_needs_auth.login_required": "Серверу нужен вход: ключ доступа или вход каждого сотрудника (OAuth). Укажите ключ на шаге «Доступ»; вход сотрудников через OAuth появится с подключениями пользователей.",
  mcp_needs_auth: "Серверу нужен вход",
  toolbox_not_configured: "MCP Toolbox не настроен на стенде",
  not_in_toolbox: "Подключения нет в настройках MCP Toolbox",
  engine_not_supported: "Этот вид базы мастер пока не подключает",
  invalid_database: "Параметры базы заполнены неверно",
  unknown_database: "База не найдена",
  unknown_source: "Источник не относится к этому подключению",
  "database_unreachable.create": "MCP Toolbox не смог подключиться к базе: проверьте адрес, порт, имя базы, логин и пароль. Адрес должен быть доступен из контейнера toolbox.",
  "database_unreachable.update": "MCP Toolbox не смог подключиться с новыми параметрами ({name}): проверьте адрес, порт, имя базы, логин и пароль. Подключение не изменено.",
  database_unreachable: "MCP Toolbox не смог подключиться к базе",
  password_from_env: "Пароль источника {name} задаётся переменной окружения стенда {env}; он меняется в infra/stand/.env.",
  secret_store_disabled: "Хранилище секретов не настроено",
  secret_ref_not_found: "По ссылке нет секрета",
  llm_connection_exists: "Подключение LLM с таким идентификатором уже есть",
  invalid_llm_connection: "Подключение LLM заполнено неверно",
  invalid_language: "Язык не поддерживается",
  harness_model_not_configured: "Модель помощника cortex не выбрана: задайте её в «Настройки системы → Подключения LLM»",
  assistant_model_failed: "Модель помощника не ответила: {detail}",
  invalid_phone: "Неверный номер телефона",
  phone_requires_verification: "Номер нужно подтвердить",
  too_soon: "Подождите перед следующей попыткой",
  provisioning_disabled: "Подготовка пользователей отключена",
  device_conflict: "Устройство привязано к другой учётной записи",
  device_mismatch: "Устройство не совпадает с сессией",
  device_revoked: "Доступ устройства отозван",
  department_cycle: "Нельзя перенести департамент внутрь него самого",
  department_name_taken: "Департамент с таким названием уже есть на этом уровне",
  department_not_empty: "В департаменте есть сотрудники или вложенные департаменты",
  department_managed_by_directory: "Департамент ведёт Active Directory — название и место меняются только синхронизацией",
  user_managed_by_directory: "Департамент сотрудника задаёт Active Directory",
  directory_insecure: "Соединение без шифрования: используйте ldaps:// или включите StartTLS",
  directory_incomplete: "Заполните адрес, учётную запись, пароль и корень поиска",
  directory_not_configured: "Подключение к Active Directory не настроено",
  directory_disabled: "Синхронизация с Active Directory выключена",
  directory_bind_failed: "Контроллер домена отклонил учётную запись или пароль",
  directory_unreachable: "Контроллер домена недоступен: проверьте адрес и порт",
  directory_search_failed: "Поиск в каталоге не удался: проверьте корень поиска и фильтр",
  directory_sync_running: "Синхронизация уже идёт",
  vault_not_configured: "Хранилище секретов не настроено",
  space_unavailable: "Сервис пространств сейчас недоступен",
  space_error: "Сервис пространств вернул ошибку",
  out_of_scope: "Действие ограничено вашим подразделением",
  invalid_embedding_settings: "Настройка модели заполнена неверно",
  invalid_reranker_settings: "Настройка модели переранжирования заполнена неверно",
};
/** Codes where appending technical details from the server to the message is useful. */
const WITH_DETAIL = new Set(["invalid_request", "invalid_policy", "unknown_permission", "connection_in_use", "agent_in_use", "invalid_connection", "invalid_database", "invalid_llm_connection", "invalid_spec", "400", "422"]);

/**
 * Translation and date formatting outside components (API error messages, dates in lists): updated by
 * `I18nProvider` on language change. Defaults to Russian.
 */
let tr: (text: string, vars?: Record<string, string | number>) => string = (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m)) : s);
let dateLocale = "ru-RU";
export function setApiLocale(t: typeof tr, locale: string) {
  tr = t;
  dateLocale = locale;
}

export const fmt = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString(dateLocale, { dateStyle: "short", timeStyle: "short" }) : "—");
