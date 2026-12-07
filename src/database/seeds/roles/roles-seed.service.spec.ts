/* eslint-disable @typescript-eslint/require-await -- заглушки репозиториев TypeORM асинхронны по контракту */
import { RolesSeedService } from './roles-seed.service';

// Задача 3.4: сид досыпает типовым ролям права новых маршрутов и не возвращает снятые администратором.
type P = { id: number; description: string };
function repos(
  perms: P[],
  roles: Record<string, { permission: P[]; seededPermissions: string[] }>,
) {
  const saved: unknown[] = [];
  const roleRepo = {
    createQueryBuilder: () => ({
      insert: () => ({
        into: () => ({
          values: () => ({
            orIgnore: () => ({ execute: async () => undefined }),
          }),
        }),
      }),
    }),
    save: async (x: unknown) => void saved.push(x),
    create: (x: unknown) => x,
    findOne: async ({ where }: { where: { name: string } }) =>
      roles[where.name] ? { name: where.name, ...roles[where.name] } : null,
    update: async () => undefined,
    query: async () => undefined,
  };
  const permRepo = {
    find: async ({
      where,
    }: {
      where?: { isDefault?: boolean; description?: { _value: unknown } };
    } = {}) => {
      if (!where) return perms;
      if (where.isDefault) return [];
      const v = where.description?._value;
      if (typeof v === 'string')
        return perms.filter((p) => p.description.startsWith('admin:'));
      return perms.filter((p) => (v as string[]).includes(p.description));
    },
  };
  return {
    svc: new RolesSeedService(roleRepo as never, permRepo as never),
    saved,
  };
}

describe('сид типовых ролей', () => {
  const p = (id: number, description: string) => ({ id, description });
  it('новый маршрут: офицер безопасности получает его право, снятое администратором не возвращается', async () => {
    const perms = [
      p(1, 'admin:devices:revoke'),
      p(2, 'admin:users:disable'),
      p(3, 'admin:audit:read'),
    ];
    const roles = Object.fromEntries(
      ['employee', 'agent-author', 'unit-head', 'client-admin'].map((n) => [
        n,
        {
          permission: [] as P[],
          seededPermissions: perms.map((x) => x.description),
        },
      ]),
    );
    // Администратор снял admin:devices:revoke; admin:users:disable появился только сейчас.
    roles['security-officer'] = {
      permission: [p(3, 'admin:audit:read')],
      seededPermissions: ['admin:devices:revoke', 'admin:audit:read'],
    };
    const { svc, saved } = repos(perms, roles);
    await svc.run();
    const officer = saved.find(
      (x) => (x as { name?: string }).name === 'security-officer',
    ) as { permission: P[]; seededPermissions: string[] };
    expect(officer.permission.map((x) => x.description).sort()).toEqual([
      'admin:audit:read',
      'admin:users:disable',
    ]);
    expect(officer.seededPermissions).toContain('admin:users:disable');
  });
});
