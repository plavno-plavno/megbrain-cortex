/**
 * `resource:action[:qualifier]` permissions (identity-access, "Permission format"; design, decision 2).
 * A permission is granted only on an exact match of resource, action, and qualifier: there are no wildcards or inheritance.
 */
export interface Permission {
  readonly resource: string;
  readonly action: string;
  readonly qualifier?: string;
}

const PART = /^[a-z][a-z0-9_-]*$/;
/** Qualifier is a resource identifier: may contain `:`, `.`, `/`, `@`, `-`, but no spaces. */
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

/** Normalized permission entry; throws `InvalidPermissionError` if invalid. */
export const normalizePermission = (s: string): string =>
  formatPermission(parsePermission(s.trim()));

/** Permission match against the required one: resource, action, and qualifier are equal. */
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

/** Permission to run an agent on behalf of the user. */
export const agentRunPermission = (agentId: string): string =>
  `agent:run:${agentId}`;

/**
 * Permission for a tool by its key from the spec (`specTools`):
 * - `mcp:{connection}/{tool}` → `connection:use:{connection}:{tool}`;
 * - built-in `{tool}@{version}` → `tool:use:{tool}` (permission does not depend on version).
 */
export function toolPermission(toolKey: string): string {
  const mcp = /^mcp:([^/\s]+)\/(\S+)$/.exec(toolKey);
  if (mcp) return `connection:use:${mcp[1]}:${mcp[2]}`;
  const builtin = /^([^@\s]+)(?:@\S+)?$/.exec(toolKey);
  if (!builtin)
    throw new InvalidPermissionError(`invalid tool key: ${toolKey}`);
  return `tool:use:${builtin[1]}`;
}
