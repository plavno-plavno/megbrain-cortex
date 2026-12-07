import { User } from '@usersModule/entities/user.entity';
import { hasPermission } from '@utils/has-permission';

const buildUser = (
  roleName: string | null,
  permissionDescriptions?: string[],
): User =>
  ({
    id: 1,
    role: roleName
      ? {
          id: 2,
          name: roleName,
          permission: permissionDescriptions?.map((description) => ({
            description,
          })),
        }
      : undefined,
  }) as unknown as User;

describe('hasPermission', () => {
  it('grants superuser anything, including permissions it does not carry', () => {
    const superuser = buildUser('superuser', []);

    expect(hasPermission(superuser, 'Access addresses of other users')).toBe(
      true,
    );
  });

  it('grants a role that holds the permission', () => {
    const user = buildUser('support', [
      'Get address by id',
      'Access addresses of other users',
    ]);

    expect(hasPermission(user, 'Access addresses of other users')).toBe(true);
  });

  it('refuses a role that does not hold the permission', () => {
    const user = buildUser('normal', ['Get address by id']);

    expect(hasPermission(user, 'Access addresses of other users')).toBe(false);
  });

  it('refuses when the permission relation was not loaded', () => {
    const user = buildUser('normal');

    expect(hasPermission(user, 'Access addresses of other users')).toBe(false);
  });

  it('refuses a user without a role, and an absent user', () => {
    expect(hasPermission(buildUser(null), 'anything')).toBe(false);
    expect(hasPermission(undefined, 'anything')).toBe(false);
  });
});
