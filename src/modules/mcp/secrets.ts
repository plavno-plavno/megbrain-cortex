/**
 * Секреты не проходят через MCP (cortex-mcp-server, «Секреты не проходят через MCP»): всё, что попадает в
 * разговор с ассистентом, уходит внешнему поставщику модели. Вход с такими полями отклоняется, на выходе
 * такие поля вырезаются — страховка поверх admin API, который секретов и так не отдаёт.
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

/** Пути полей-секретов во входе: `["apiKey", "auth.password"]`. */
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

/** Копия без полей-секретов на любой глубине. */
export function stripSecrets<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripSecrets) as T;
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !isSecretKey(k))
      .map(([k, x]) => [k, stripSecrets(x)]),
  ) as T;
}
