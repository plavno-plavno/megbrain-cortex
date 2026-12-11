import { Client, Entry, InvalidCredentialsError } from 'ldapts';
import { DirOu, DirUser, DirectorySnapshot } from './directory-plan';
import { guidToString, isDisabledUac, normalizeDn } from './ldap';

/** Directory connection parameters: settings plus password from vault (kept in memory for the operation). */
export interface DirectoryConnection {
  url: string;
  startTls: boolean;
  tlsCaPem: string | null;
  bindDn: string;
  password: string;
  baseDn: string;
  userFilter: string;
  searchOus: string[];
  departmentAttribute: string;
  /** Organizational units are only required when using the OU source. */
  readOus: boolean;
}

/** Directory error with an API code; message does not contain the password. */
export class DirectoryError extends Error {
  constructor(
    readonly code:
      | 'directory_bind_failed'
      | 'directory_unreachable'
      | 'directory_search_failed',
    message: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 15_000;
const PAGE = 500;

const str = (e: Entry, attr: string): string | null => {
  const v = e[attr];
  const first = Array.isArray(v) ? v[0] : v;
  if (first === undefined || first === null) return null;
  const s =
    typeof first === 'string'
      ? first
      : ArrayBuffer.isView(first)
        ? Buffer.from(
            first.buffer,
            first.byteOffset,
            first.byteLength,
          ).toString('utf8')
        : String(first);
  return s.trim() ? s.trim() : null;
};

const guidOf = (e: Entry): string | null => {
  const v = e.objectGUID;
  const b = Array.isArray(v) ? v[0] : v;
  // ArrayBuffer.isView rather than Buffer.isBuffer: the buffer may come from another realm (as happens under jest).
  if (!b || typeof b === 'string' || !ArrayBuffer.isView(b)) return null;
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  return buf.length === 16 ? guidToString(buf) : null;
};

function client(c: DirectoryConnection): Client {
  return new Client({
    url: c.url,
    timeout: TIMEOUT_MS,
    connectTimeout: TIMEOUT_MS,
    ...(c.tlsCaPem ? { tlsOptions: { ca: [c.tlsCaPem] } } : {}),
  });
}

async function open(
  c: DirectoryConnection,
  dn: string,
  password: string,
): Promise<Client> {
  const ldap = client(c);
  try {
    if (c.startTls) await ldap.startTLS(c.tlsCaPem ? { ca: [c.tlsCaPem] } : {});
    await ldap.bind(dn, password);
    return ldap;
  } catch (e) {
    await ldap.unbind().catch(() => undefined);
    if (e instanceof InvalidCredentialsError)
      throw new DirectoryError(
        'directory_bind_failed',
        'the directory rejected the credentials',
      );
    throw new DirectoryError(
      'directory_unreachable',
      `cannot connect to the directory: ${(e as Error).message ?? 'error'}`,
    );
  }
}

/** Directory snapshot: users matching the filter and (for the OU source) OUs under the search roots. */
export async function readDirectory(
  c: DirectoryConnection,
): Promise<DirectorySnapshot> {
  const ldap = await open(c, c.bindDn, c.password);
  try {
    const roots = c.searchOus.length ? c.searchOus : [c.baseDn];
    const users = new Map<string, DirUser>();
    const ous = new Map<string, DirOu>();
    const attributes = [
      'objectGUID',
      'distinguishedName',
      'mail',
      'userPrincipalName',
      'sAMAccountName',
      'givenName',
      'sn',
      'displayName',
      'userAccountControl',
      c.departmentAttribute,
    ];
    for (const root of roots) {
      const { searchEntries } = await ldap.search(root, {
        scope: 'sub',
        filter: c.userFilter,
        attributes,
        explicitBufferAttributes: ['objectGUID'],
        paged: { pageSize: PAGE },
      });
      for (const e of searchEntries) {
        const guid = guidOf(e);
        if (!guid) continue;
        const uac = str(e, 'userAccountControl');
        users.set(guid, {
          guid,
          dn: e.dn,
          mail: str(e, 'mail'),
          upn: str(e, 'userPrincipalName'),
          sam: str(e, 'sAMAccountName'),
          firstName: str(e, 'givenName'),
          lastName: str(e, 'sn'),
          displayName: str(e, 'displayName'),
          disabled: isDisabledUac(uac === null ? null : Number(uac)),
          department: str(e, c.departmentAttribute),
        });
      }
      if (!c.readOus) continue;
      const { searchEntries: ouEntries } = await ldap.search(root, {
        scope: 'sub',
        filter: '(objectClass=organizationalUnit)',
        attributes: ['objectGUID', 'ou', 'name'],
        explicitBufferAttributes: ['objectGUID'],
        paged: { pageSize: PAGE },
      });
      for (const e of ouEntries) {
        const guid = guidOf(e);
        if (!guid) continue;
        ous.set(normalizeDn(e.dn), {
          guid,
          dn: e.dn,
          name: str(e, 'ou') ?? str(e, 'name') ?? e.dn,
        });
      }
    }
    return { users: [...users.values()], ous: [...ous.values()] };
  } catch (e) {
    if (e instanceof DirectoryError) throw e;
    throw new DirectoryError(
      'directory_search_failed',
      `directory search failed: ${(e as Error).message ?? 'error'}`,
    );
  } finally {
    await ldap.unbind().catch(() => undefined);
  }
}

/** Verify employee password by binding with their account. Password is never stored or logged. */
export async function verifyPassword(
  c: Omit<DirectoryConnection, 'password'>,
  userDn: string,
  password: string,
): Promise<boolean> {
  // An empty password in LDAP triggers an anonymous bind that "succeeds": not allowed.
  if (!password) return false;
  try {
    const ldap = await open({ ...c, password: '' }, userDn, password);
    await ldap.unbind().catch(() => undefined);
    return true;
  } catch (e) {
    if (e instanceof DirectoryError && e.code === 'directory_bind_failed')
      return false;
    throw e;
  }
}
