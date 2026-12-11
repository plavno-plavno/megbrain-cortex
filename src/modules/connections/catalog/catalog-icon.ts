import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);
const MAX = 256 * 1024;

/** Address from a private, reserved, or local network: cortex does not fetch icons from there. */
export function privateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return privateAddress(v.slice(7));
    return (
      v === '::1' ||
      v === '::' ||
      v.startsWith('fc') ||
      v.startsWith('fd') ||
      v.startsWith('fe8') ||
      v.startsWith('fe9') ||
      v.startsWith('fea') ||
      v.startsWith('feb')
    );
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export interface Icon {
  type: string;
  body: Buffer;
}

/**
 * Catalog server icon: https only, public addresses only, no redirects, up to 256 KB,
 * images only. Registry URLs are provided by server authors — cortex must not follow them into the internal network.
 */
export async function fetchIcon(
  src: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Icon | null> {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host)
    ? [host]
    : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length || addrs.some(privateAddress)) return null;
  const r = await fetchImpl(u, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (!r || !r.ok || !r.body) return null;
  const type = (r.headers.get('content-type') ?? '').split(';')[0].trim();
  if (!TYPES.has(type)) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return { type, body: Buffer.concat(chunks) };
}
