/** DN parsing and comparison, `objectGUID`, LDAP filter escaping (active-directory-sync, task 2.1). */

export interface Rdn {
  type: string;
  value: string;
}

/**
 * DN -> list of RDNs from leaf to root. Handles escaping `\,` `\=` `\+` and `\XX` (RFC 4514); multi-valued
 * RDNs (`a=1+b=2`) are not parsed — AD does not use them for users or OUs.
 */
export function parseDn(dn: string): Rdn[] {
  const out: Rdn[] = [];
  let type = '';
  let value = '';
  let inValue = false;
  const bytes: number[] = [];
  const flushBytes = () => {
    if (bytes.length) {
      value += Buffer.from(bytes).toString('utf8');
      bytes.length = 0;
    }
  };
  for (let i = 0; i < dn.length; i++) {
    const c = dn[i];
    if (c === '\\' && i + 1 < dn.length) {
      const hex = dn.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
      } else {
        flushBytes();
        if (inValue) value += dn[i + 1];
        else type += dn[i + 1];
        i += 1;
      }
      continue;
    }
    flushBytes();
    if (!inValue && c === '=') {
      inValue = true;
    } else if (c === ',' || c === ';') {
      out.push({ type: type.trim(), value: value.trim() });
      type = '';
      value = '';
      inValue = false;
    } else if (inValue) value += c;
    else type += c;
  }
  flushBytes();
  if (type.trim() || value.trim())
    out.push({ type: type.trim(), value: value.trim() });
  return out;
}

/** Canonical DN form for comparison: types and values in lowercase, without extra whitespace. */
export function normalizeDn(dn: string | Rdn[]): string {
  const rdns = typeof dn === 'string' ? parseDn(dn) : dn;
  return rdns
    .map((r) => `${r.type.toLowerCase()}=${r.value.toLowerCase()}`)
    .join(',');
}

/** Parent DN (without the first RDN); empty string for the root. */
export function parentDn(dn: string): string {
  return normalizeDn(parseDn(dn).slice(1));
}

/** Whether `dn` is inside `root` (or equal to it). Both must be in canonical form. */
export function isUnder(dn: string, root: string): boolean {
  return dn === root || dn.endsWith(`,${root}`);
}

/**
 * `objectGUID` (16 bytes) -> GUID string in AD format: the first three groups are in little-endian byte order.
 */
export function guidToString(buf: Buffer): string {
  if (buf.length !== 16) throw new Error('objectGUID must be 16 bytes');
  const h = (i: number) => buf[i].toString(16).padStart(2, '0');
  const r = (...idx: number[]) => idx.map(h).join('');
  return `${r(3, 2, 1, 0)}-${r(5, 4)}-${r(7, 6)}-${r(8, 9)}-${r(10, 11, 12, 13, 14, 15)}`;
}

/** GUID string -> 16-byte `objectGUID` (for fixtures and GUID lookups). */
export function guidToBuffer(guid: string): Buffer {
  const hex = guid.replace(/-/g, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error('invalid GUID');
  const b = Buffer.from(hex, 'hex');
  const order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
  return Buffer.from(order.map((i) => b[i]));
}

/** Escape a value for an LDAP filter (RFC 4515): `*`, `(`, `)`, `\`, NUL, and non-ASCII bytes. */
export function escapeFilterValue(value: string): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const c = String.fromCharCode(byte);
    out +=
      byte < 0x20 || byte > 0x7e || '*()\\'.includes(c)
        ? `\\${byte.toString(16).padStart(2, '0')}`
        : c;
  }
  return out;
}

/** `userAccountControl`: ACCOUNTDISABLE flag (0x2). */
export const ACCOUNTDISABLE = 0x2;
export const isDisabledUac = (uac: number | null): boolean =>
  uac !== null && (uac & ACCOUNTDISABLE) !== 0;
