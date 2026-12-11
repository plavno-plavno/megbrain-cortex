/**
 * Secrets never pass through MCP (cortex-mcp-server, "Secrets do not pass through MCP"): anything
 * entering an assistant conversation goes to an external model provider. Inputs with such fields are
 * rejected, and outputs have them stripped — a safeguard on top of the admin API, which does not
 * expose secrets anyway.
 */
const SECRET_KEYS = new Set(
  [
    'apikey',
    'api_key',
    'password',
    'passwd',
    'secret',
    'clientsecret',
    'client_secret',
    'token',
    'accesstoken',
    'access_token',
    'refreshtoken',
    'refresh_token',
    'privatekey',
    'private_key',
    'authorization',
    'bearer',
  ].map((k) => k.toLowerCase()),
);

export const isSecretKey = (k: string) => SECRET_KEYS.has(k.toLowerCase());

/** Secret field paths in input: `["apiKey", "auth.password"]`. */
export function secretPaths(v: unknown, at = ''): string[] {
  if (Array.isArray(v))
    return v.flatMap((x, i) => secretPaths(x, `${at}[${i}]`));
  if (!v || typeof v !== 'object') return [];
  return Object.entries(v).flatMap(([k, x]) => {
    const p = at ? `${at}.${k}` : k;
    return isSecretKey(k) && x !== undefined && x !== null && x !== ''
      ? [p]
      : secretPaths(x, p);
  });
}

/** Copy with secret fields removed at any nesting depth. */
export function stripSecrets<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripSecrets) as T;
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !isSecretKey(k))
      .map(([k, x]) => [k, stripSecrets(x)]),
  ) as T;
}
