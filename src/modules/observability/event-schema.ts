import {
  AGENT_EVENTS_TOPIC,
  AgentEvent as ContractAgentEvent,
} from '@megabrain/contracts';

export { AGENT_EVENTS_TOPIC };
export type Tier1AgentEvent = ContractAgentEvent;

/**
 * Запрещённые для Tier-1 наблюдаемости ключи (содержимое диалогов, аргументы и результаты инструментов,
 * файлы, секреты). Дублирует `.strict()` контракта как явная защита от случайного расширения схемы.
 */
const FORBIDDEN_TIER1_KEYS = new Set([
  'prompt',
  'prompts',
  'message',
  'messages',
  'reply',
  'response',
  'content',
  'text',
  'args',
  'arguments',
  'input',
  'output',
  'result',
  'body',
  'draft',
  'secret',
  'token',
  'password',
  'files',
]);

export type ParseEventResult =
  | { ok: true; event: Tier1AgentEvent }
  | { ok: false; code: 'not_an_object' | 'forbidden_field' | 'invalid_schema' };

/**
 * Строгая Tier-1 валидация входящего события `mb.agent.events`.
 * Принимает актуальные и legacy v1 события (без новых опциональных полей),
 * отклоняет любые события с полями содержимого/аргументов или неизвестными ключами.
 */
export function parseTier1AgentEvent(raw: unknown): ParseEventResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'not_an_object' };
  }
  const obj = raw as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_TIER1_KEYS.has(k)) {
      return { ok: false, code: 'forbidden_field' };
    }
  }
  const parsed = ContractAgentEvent.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, code: 'invalid_schema' };
  }
  return { ok: true, event: parsed.data };
}

/**
 * Извлекает порядковый номер события из формата `${workflowId}@${runId}#${seq}` (концепт 4.1).
 * Если суффикса `#N` нет или он вне `int4`, возвращает `fallbackSeq`.
 */
export function extractEventSeq(eventId: string, fallbackSeq: number): number {
  const m = /#(\d+)$/.exec(eventId);
  if (!m) return fallbackSeq;
  const n = Number.parseInt(m[1], 10);
  if (!Number.isSafeInteger(n) || n < 0 || n > 2_147_483_647) {
    return fallbackSeq;
  }
  return n;
}
