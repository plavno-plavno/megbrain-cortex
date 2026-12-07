/**
 * Права `ресурс:действие[:уточнение]` (identity-access, «Формат прав»; design, решение 2).
 * Право выдано только при точном совпадении ресурса, действия и уточнения: шаблонов и наследования нет.
 */
export interface Permission {
  readonly resource: string;
  readonly action: string;
  readonly qualifier?: string;
}

const PART = /^[a-z][a-z0-9_-]*$/;
/** Уточнение — идентификатор ресурса: может содержать `:`, `.`, `/`, `@`, `-`, но не пробелы. */
const QUALIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/;

export class InvalidPermissionError extends Error {}

export function parsePermission(s: string): Permission {
  const i = s.indexOf(':');
  const j = i < 0 ? -1 : s.indexOf(':', i + 1);
  if (i < 0) throw new InvalidPermissionError(`invalid permission: ${s}`);
  const resource = s.slice(0, i);
  const action = j < 0 ? s.slice(i + 1) : s.slice(i + 1, j);
  const qualifier = j < 0 ? undefined : s.slice(j + 1);
  if (
    !PART.test(resource) ||
    !(PART.test(action) || action === '*') ||
    (qualifier !== undefined && !QUALIFIER.test(qualifier))
  ) {
    throw new InvalidPermissionError(`invalid permission: ${s}`);
  }
  return qualifier === undefined
    ? { resource, action }
    : { resource, action, qualifier };
}

export const formatPermission = (p: Permission): string =>
  p.qualifier === undefined
    ? `${p.resource}:${p.action}`
    : `${p.resource}:${p.action}:${p.qualifier}`;

/** Нормализованная запись права; бросает `InvalidPermissionError` для неверной. */
export const normalizePermission = (s: string): string =>
  formatPermission(parsePermission(s.trim()));

/** Совпадение права с требуемым: ресурс, действие и уточнение равны. */
export function permissionMatches(granted: string, required: string): boolean {
  try {
    const g = parsePermission(granted);
    const r = parsePermission(required);
    return (
      g.resource === r.resource &&
      g.action === r.action &&
      g.qualifier === r.qualifier
    );
  } catch {
    return false;
  }
}

export const hasGrant = (
  granted: Iterable<string>,
  required: string,
): boolean => {
  for (const g of granted) if (permissionMatches(g, required)) return true;
  return false;
};

/** Право запуска агента от имени пользователя. */
export const agentRunPermission = (agentId: string): string =>
  `agent:run:${agentId}`;

/**
 * Право на инструмент по его ключу из спеки (`specTools`):
 * - `mcp:{connection}/{tool}` → `connection:use:{connection}:{tool}`;
 * - встроенный `{tool}@{version}` → `tool:use:{tool}` (право не зависит от версии).
 */
export function toolPermission(toolKey: string): string {
  const mcp = /^mcp:([^/\s]+)\/(\S+)$/.exec(toolKey);
  if (mcp) return `connection:use:${mcp[1]}:${mcp[2]}`;
  const builtin = /^([^@\s]+)(?:@\S+)?$/.exec(toolKey);
  if (!builtin)
    throw new InvalidPermissionError(`invalid tool key: ${toolKey}`);
  return `tool:use:${builtin[1]}`;
}
