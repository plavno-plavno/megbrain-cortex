import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { guidToBuffer, normalizeDn } from '../../src/modules/directory/ldap';

/**
 * LDAP-сервер (отдельный процесс node, `fake-ad-server.cjs`) с атрибутами Active Directory (active-directory-sync, тест-план «Данные и
 * стенды»): bind учётной записью чтения и пользователями, поиск по фильтру, бинарный `objectGUID`,
 * `userAccountControl`. Тест меняет каталог между запусками.
 */
export interface FakeAdEntry {
  dn: string;
  attrs: Record<string, string | string[] | Buffer>;
  password?: string;
}

export interface FakeAd {
  readonly url: string;
  readonly bindDn: string;
  readonly password: string;
  readonly baseDn: string;
  readonly entries: Map<string, FakeAdEntry>;
  /** Отправить текущий каталог серверу: вызывать после изменений, перед синхронизацией. */
  flush(): Promise<void>;
  /** Сколько раз пользователи (не учётная запись чтения) делали bind — проверка входа. */
  userBinds(): Promise<number>;
  addOu(path: string[]): FakeAdEntry;
  addUser(
    cn: string,
    ouPath: string[] | null,
    o?: Partial<{
      mail: string | null;
      upn: string | null;
      sam: string;
      givenName: string;
      sn: string;
      department: string;
      disabled: boolean;
      password: string;
    }>,
  ): FakeAdEntry;
  move(dn: string, ouPath: string[] | null): FakeAdEntry;
  remove(dn: string): void;
  close(): Promise<void>;
}

const BASE = 'DC=corp,DC=local';

export async function startFakeAd(): Promise<FakeAd> {
  const bindDn = `CN=svc-cortex,CN=Users,${BASE}`;
  const password = `svc-${randomUUID()}`;
  const entries = new Map<string, FakeAdEntry>();
  const child = spawn(
    process.execPath,
    [join(__dirname, 'fake-ad-server.cjs')],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: child.stdout! });
  const waiters = new Map<number, (m: { userBinds: number }) => void>();
  let seq = 0;
  const port = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    lines.on('line', (l) => {
      const m = JSON.parse(l) as {
        ready?: boolean;
        port?: number;
        id?: number;
        userBinds: number;
      };
      if (m.ready) return resolve(m.port!);
      waiters.get(m.id!)?.(m);
      waiters.delete(m.id!);
    });
  });
  const send = (op: string) =>
    new Promise<{ userBinds: number }>((resolve) => {
      const id = ++seq;
      waiters.set(id, resolve);
      const list = [...entries.values()].map((e) => ({
        key: normalizeDn(e.dn),
        dn: e.dn,
        password: e.password,
        attrs: Object.fromEntries(
          Object.entries(e.attrs).map(([k, v]) => [
            k,
            Buffer.isBuffer(v) ? { $hex: v.toString('hex') } : v,
          ]),
        ),
      }));
      child.stdin!.write(
        JSON.stringify({ id, op, entries: list, bindDn, password }) + '\n',
      );
    });

  const find = (dn: string) => entries.get(normalizeDn(dn));
  const ouDn = (path: string[]) =>
    [...path]
      .reverse()
      .map((p) => `OU=${p}`)
      .concat(BASE)
      .join(',');
  const put = (e: FakeAdEntry) => {
    entries.set(normalizeDn(e.dn), e);
    return e;
  };

  const ad: FakeAd = {
    url: `ldap://127.0.0.1:${port}`,
    bindDn,
    password,
    baseDn: BASE,
    entries,
    flush: async () => {
      await send('set');
    },
    userBinds: async () => (await send('stats')).userBinds,
    addOu(path) {
      const dn = ouDn(path);
      const existing = find(dn);
      if (existing) return existing;
      return put({
        dn,
        attrs: {
          objectClass: ['top', 'organizationalUnit'],
          ou: path[path.length - 1],
          name: path[path.length - 1],
          objectGUID: guidToBuffer(randomUUID()),
        },
      });
    },
    addUser(cn, ouPath, o = {}) {
      if (ouPath)
        for (let i = 1; i <= ouPath.length; i++) ad.addOu(ouPath.slice(0, i));
      const dn = `CN=${cn},${ouPath ? ouDn(ouPath) : `CN=Users,${BASE}`}`;
      const sam = o.sam ?? cn.toLowerCase();
      const attrs: FakeAdEntry['attrs'] = {
        objectClass: ['top', 'person', 'organizationalPerson', 'user'],
        objectCategory: 'person',
        cn,
        sAMAccountName: sam,
        givenName: o.givenName ?? 'Имя',
        sn: o.sn ?? cn,
        userAccountControl: String(o.disabled ? 514 : 512),
        objectGUID: guidToBuffer(randomUUID()),
      };
      const mail = o.mail === undefined ? `${sam}@corp.local` : o.mail;
      const upn = o.upn === undefined ? `${sam}@corp.local` : o.upn;
      if (mail) attrs.mail = mail;
      if (upn) attrs.userPrincipalName = upn;
      if (o.department) attrs.department = o.department;
      return put({ dn, attrs, password: o.password ?? `pw-${sam}` });
    },
    move(dn, ouPath) {
      const e = find(dn);
      if (!e) throw new Error(`no entry ${dn}`);
      entries.delete(normalizeDn(dn));
      if (ouPath)
        for (let i = 1; i <= ouPath.length; i++) ad.addOu(ouPath.slice(0, i));
      e.dn = `CN=${e.attrs.cn as string},${ouPath ? ouDn(ouPath) : `CN=Users,${BASE}`}`;
      return put(e);
    },
    remove(dn) {
      entries.delete(normalizeDn(dn));
    },
    close: () =>
      new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.stdin!.end();
      }),
  };
  await ad.flush();
  return ad;
}
