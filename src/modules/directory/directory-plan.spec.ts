import {
  DirUser,
  isEmptyPlan,
  KnownUser,
  planSync,
  PlanOptions,
  DirectorySnapshot,
  KnownDepartment,
} from './directory-plan';
import {
  escapeFilterValue,
  guidToBuffer,
  guidToString,
  isDisabledUac,
  normalizeDn,
  parseDn,
} from './ldap';

const BASE = 'DC=corp,DC=local';
const opts = (o: Partial<PlanOptions> = {}): PlanOptions => ({
  source: 'ou',
  baseDn: BASE,
  searchOus: [],
  disableThreshold: 0.2,
  confirmed: false,
  ...o,
});
let n = 0;
const guid = () => `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
const user = (dn: string, o: Partial<DirUser> = {}): DirUser => ({
  guid: guid(),
  dn,
  mail: `${parseDn(dn)[0].value.toLowerCase()}@corp.local`,
  upn: null,
  sam: parseDn(dn)[0].value.toLowerCase(),
  firstName: 'Имя',
  lastName: parseDn(dn)[0].value,
  displayName: null,
  disabled: false,
  department: null,
  ...o,
});
const ou = (dn: string) => ({ guid: guid(), dn, name: parseDn(dn)[0].value });
const known = (
  o: Partial<KnownUser> & { id: number; email: string },
): KnownUser => ({
  directoryId: null,
  directorySource: null,
  active: true,
  disabledByDirectory: false,
  firstName: null,
  lastName: null,
  departmentId: null,
  directoryDn: null,
  directoryLogins: [],
  ...o,
});

describe('ldap', () => {
  it('разбор DN с экранированием и сравнение без учёта регистра', () => {
    expect(parseDn('CN=Иванов\\, Иван,OU=Продажи,DC=corp')).toEqual([
      { type: 'CN', value: 'Иванов, Иван' },
      { type: 'OU', value: 'Продажи' },
      { type: 'DC', value: 'corp' },
    ]);
    expect(parseDn('CN=\\D0\\98\\D0\\B2,DC=x')[0].value).toBe('Ив');
    expect(normalizeDn('OU=A, DC=Corp')).toBe(normalizeDn('ou=a,dc=corp'));
  });

  it('objectGUID туда и обратно, порядок байтов AD', () => {
    const g = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
    const b = guidToBuffer(g);
    expect(b.subarray(0, 4).toString('hex')).toBe('ba284e1b');
    expect(guidToString(b)).toBe(g);
  });

  it('экранирование значения фильтра (RFC 4515)', () => {
    expect(escapeFilterValue('a*b(c)\\d')).toBe('a\\2ab\\28c\\29\\5cd');
    expect(escapeFilterValue('*)(uid=*')).toBe('\\2a\\29\\28uid=\\2a');
    expect(escapeFilterValue('Ив')).toBe('\\d0\\98\\d0\\b2');
  });

  it('userAccountControl: ACCOUNTDISABLE', () => {
    expect(isDisabledUac(514)).toBe(true);
    expect(isDisabledUac(512)).toBe(false);
    expect(isDisabledUac(null)).toBe(false);
  });
});

describe('план синхронизации', () => {
  const msk = ou(`OU=Москва,${BASE}`);
  const sales = ou(`OU=Продажи,OU=Москва,${BASE}`);
  const snap = (users: DirUser[]): DirectorySnapshot => ({
    users,
    ous: [msk, sales],
  });

  it('Дерево из подразделений: Москва → Продажи, пользователь в Продажи', () => {
    const u = user(`CN=Ivanov,OU=Продажи,OU=Москва,${BASE}`);
    const p = planSync(snap([u]), opts(), { departments: [], users: [] });
    expect(p.departments.create).toEqual([
      { key: msk.guid, name: 'Москва', parent: null, depth: 0 },
      { key: sales.guid, name: 'Продажи', parent: { key: msk.guid }, depth: 1 },
    ]);
    expect(p.users.create[0]).toMatchObject({
      email: 'ivanov@corp.local',
      directoryId: u.guid,
      department: { key: sales.guid },
      directoryLogins: ['ivanov'],
    });
  });

  it('контейнер CN=Users — не департамент', () => {
    const p = planSync(snap([user(`CN=Petrov,CN=Users,${BASE}`)]), opts(), {
      departments: [],
      users: [],
    });
    expect(p.users.create[0].department).toBeNull();
    expect(p.counts.withoutDepartment).toBe(1);
  });

  it('подразделения поиска — корневые департаменты', () => {
    const u = user(`CN=Ivanov,OU=Продажи,OU=Москва,${BASE}`);
    const p = planSync(snap([u]), opts({ searchOus: [`OU=Москва,${BASE}`] }), {
      departments: [],
      users: [],
    });
    expect(p.departments.create.map((d) => d.name)).toEqual([
      'Москва',
      'Продажи',
    ]);
    const outside = planSync(
      snap([user(`CN=X,OU=Казань,${BASE}`)]),
      opts({ searchOus: [`OU=Москва,${BASE}`] }),
      {
        departments: [],
        users: [],
      },
    );
    expect(outside.users.create[0].department).toBeNull();
  });

  it('Плоский список из атрибута; Пустой атрибут', () => {
    const a = user(`CN=A,CN=Users,${BASE}`, { department: 'Бухгалтерия' });
    const b = user(`CN=B,CN=Users,${BASE}`, { department: ' ' });
    const p = planSync(snap([a, b]), opts({ source: 'attribute' }), {
      departments: [],
      users: [],
    });
    expect(p.departments.create).toEqual([
      { key: 'attr:бухгалтерия', name: 'Бухгалтерия', parent: null, depth: 0 },
    ]);
    expect(p.users.create.map((u) => u.department)).toEqual([
      { key: 'attr:бухгалтерия' },
      null,
    ]);
    expect(p.counts.withoutDepartment).toBe(1);
  });

  it('Учётная запись без e-mail — ошибка, остальные обрабатываются; e-mail из UPN', () => {
    const none = user(`CN=None,CN=Users,${BASE}`, { mail: null, upn: null });
    const upn = user(`CN=Upn,CN=Users,${BASE}`, {
      mail: null,
      upn: 'Upn@Corp.Local',
    });
    const p = planSync(snap([none, upn]), opts(), {
      departments: [],
      users: [],
    });
    expect(p.errors).toEqual([
      expect.objectContaining({ dn: none.dn, code: 'no_email' }),
    ]);
    expect(p.users.create.map((u) => u.email)).toEqual(['upn@corp.local']);
    expect(p.users.create[0].directoryLogins).toEqual([
      'upn',
      'upn@corp.local',
    ]);
  });

  it('Переименование и перенос: тот же пользователь и департамент по GUID', () => {
    const u = user(`CN=Ivanov,OU=Продажи,OU=Москва,${BASE}`, {
      lastName: 'Иванов-Петров',
    });
    const depts: KnownDepartment[] = [
      {
        id: 1,
        externalId: msk.guid,
        name: 'Москва',
        parentId: null,
        archived: false,
      },
      {
        id: 2,
        externalId: sales.guid,
        name: 'Sales',
        parentId: null,
        archived: false,
      },
    ];
    const p = planSync(snap([u]), opts(), {
      departments: depts,
      users: [
        known({
          id: 7,
          email: 'ivanov@corp.local',
          directoryId: u.guid,
          directorySource: 'ad',
          lastName: 'Иванов',
          departmentId: 1,
        }),
      ],
    });
    expect(p.departments.create).toEqual([]);
    expect(p.departments.update).toEqual([
      { id: 2, name: 'Продажи', parent: { id: 1 }, depth: 1 },
    ]);
    expect(p.users.update).toEqual([
      expect.objectContaining({
        id: 7,
        lastName: 'Иванов-Петров',
        department: { id: 2 },
        moved: true,
      }),
    ]);
    expect(p.users.create).toEqual([]);
  });

  it('Привязка существующего пользователя по e-mail', () => {
    const u = user(`CN=Ivanov,CN=Users,${BASE}`);
    const p = planSync(snap([u]), opts(), {
      departments: [],
      users: [known({ id: 3, email: 'ivanov@corp.local' })],
    });
    expect(p.users.link).toEqual([
      expect.objectContaining({ id: 3, directoryId: u.guid }),
    ]);
    expect(p.users.create).toEqual([]);
  });

  it('e-mail занят другим пользователем каталога — ошибка записи', () => {
    const u = user(`CN=Ivanov,CN=Users,${BASE}`);
    const p = planSync(snap([u]), opts(), {
      departments: [],
      users: [
        known({
          id: 3,
          email: 'ivanov@corp.local',
          directoryId: 'other',
          directorySource: 'ad',
        }),
      ],
    });
    expect(p.errors[0].code).toBe('email_taken');
  });

  it('Сотрудник уволен; пропал из каталога; возвращён; отключён администратором', () => {
    const a = user(`CN=A,CN=Users,${BASE}`, { disabled: true });
    const c = user(`CN=C,CN=Users,${BASE}`);
    const d = user(`CN=D,CN=Users,${BASE}`);
    const base = { directorySource: 'ad', directoryDn: '', firstName: 'Имя' };
    const users = [
      known({
        ...base,
        id: 1,
        email: 'a@corp.local',
        directoryId: a.guid,
        lastName: 'A',
        directoryDn: a.dn,
        directoryLogins: ['a'],
      }),
      known({ ...base, id: 2, email: 'b@corp.local', directoryId: 'gone' }),
      known({
        ...base,
        id: 3,
        email: 'c@corp.local',
        directoryId: c.guid,
        active: false,
        disabledByDirectory: true,
        lastName: 'C',
        directoryDn: c.dn,
        directoryLogins: ['c'],
      }),
      known({
        ...base,
        id: 4,
        email: 'd@corp.local',
        directoryId: d.guid,
        active: false,
        lastName: 'D',
        directoryDn: d.dn,
        directoryLogins: ['d'],
      }),
      ...Array.from({ length: 10 }, (_, i) =>
        known({
          ...base,
          id: 100 + i,
          email: `x${i}@corp.local`,
          directoryId: `x${i}`,
        }),
      ),
    ];
    const extra = Array.from({ length: 10 }, (_, i) => ({
      ...user(`CN=x${i},CN=Users,${BASE}`),
      guid: `x${i}`,
    }));
    const p = planSync(snap([a, c, d, ...extra]), opts(), {
      departments: [],
      users,
    });
    expect(p.users.disable).toEqual([
      { id: 1, email: 'a@corp.local', reason: 'disabled' },
      { id: 2, email: 'b@corp.local', reason: 'missing' },
    ]);
    expect(p.users.enable).toEqual([{ id: 3, email: 'c@corp.local' }]);
    expect(p.abort).toBeNull();
  });

  it('Ошибочный фильтр: пустой каталог — стоп; доля отключений — стоп, подтверждение снимает порог', () => {
    expect(
      planSync(snap([]), opts({ confirmed: true }), {
        departments: [],
        users: [],
      }).abort?.reason,
    ).toBe('directory_empty');
    const users = Array.from({ length: 5 }, (_, i) =>
      known({
        id: i + 1,
        email: `u${i}@corp.local`,
        directoryId: `g${i}`,
        directorySource: 'ad',
      }),
    );
    const only = { ...user(`CN=u0,CN=Users,${BASE}`), guid: 'g0' };
    const p = planSync(snap([only]), opts(), { departments: [], users });
    expect(p.abort?.reason).toBe('directory_mass_disable');
    expect(
      planSync(snap([only]), opts({ confirmed: true }), {
        departments: [],
        users,
      }).abort,
    ).toBeNull();
  });

  it('Подразделение удалено в AD: департамент архивируется; вернулось — восстанавливается', () => {
    const u = user(`CN=Ivanov,OU=Москва,${BASE}`);
    const depts: KnownDepartment[] = [
      {
        id: 1,
        externalId: msk.guid,
        name: 'Москва',
        parentId: null,
        archived: true,
      },
      {
        id: 2,
        externalId: sales.guid,
        name: 'Продажи',
        parentId: 1,
        archived: false,
      },
    ];
    const p = planSync(snap([u]), opts(), { departments: depts, users: [] });
    expect(p.departments.archive).toEqual([{ id: 2, name: 'Продажи' }]);
    expect(p.departments.restore).toEqual([
      { id: 1, name: 'Москва', parent: null, depth: 0 },
    ]);
  });

  it('повторный план без изменений пуст', () => {
    const u = user(`CN=Ivanov,OU=Продажи,OU=Москва,${BASE}`);
    const p = planSync(snap([u]), opts(), {
      departments: [
        {
          id: 1,
          externalId: msk.guid,
          name: 'Москва',
          parentId: null,
          archived: false,
        },
        {
          id: 2,
          externalId: sales.guid,
          name: 'Продажи',
          parentId: 1,
          archived: false,
        },
      ],
      users: [
        known({
          id: 7,
          email: 'ivanov@corp.local',
          directoryId: u.guid,
          directorySource: 'ad',
          firstName: 'Имя',
          lastName: 'Ivanov',
          departmentId: 2,
          directoryDn: u.dn,
          directoryLogins: ['ivanov'],
        }),
      ],
    });
    expect(isEmptyPlan(p)).toBe(true);
    expect(p.errors).toEqual([]);
  });
});
