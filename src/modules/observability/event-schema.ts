import {
  AGENT_EVENTS_TOPIC,
  AgentEvent as ContractAgentEvent,
} from '@megabrain/contracts';

export { AGENT_EVENTS_TOPIC };
export type Tier1AgentEvent = ContractAgentEvent;

/**
 * Forbidden keys for Tier-1 observability (conversation contents, tool arguments and results,
 * files, secrets). Duplicates the contract's `.strict()` as an explicit guard against accidental schema expansion.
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
 * Strict Tier-1 validation of an incoming `mb.agent.events` event.
 * Accepts current and legacy v1 events (without newer optional fields),
 * rejects any events containing content/argument fields or unknown keys.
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
 * Extracts the event sequence number from `${workflowId}@${runId}#${seq}` (concept 4.1).
 * Returns `fallbackSeq` if the `#N` suffix is missing or outside `int4`.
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
