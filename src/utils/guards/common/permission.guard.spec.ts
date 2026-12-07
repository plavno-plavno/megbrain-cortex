import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionGuard } from '@utils/guards/common/permission.guard';
import { User } from '@usersModule/entities/user.entity';

const buildUser = (roleName: string, permissionDescriptions: string[]): User =>
  ({
    id: 1,
    roles: [
      {
        id: 2,
        name: roleName,
        permission: permissionDescriptions.map((description) => ({
          description,
        })),
      },
    ],
  }) as unknown as User;

const buildContext = (
  user: User | undefined,
  type: 'http' | 'rpc' = 'http',
): ExecutionContext =>
  ({
    getType: () => type,
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

describe('PermissionGuard', () => {
  let reflector: Reflector;
  let guard: PermissionGuard;

  // The guard reads @Public() first and @Permission() second, in that order.
  const declareRoute = (isPublic: boolean | undefined, permission: unknown) => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce(isPublic as never)
      .mockReturnValueOnce(permission as never);
  };

  beforeEach(() => {
    reflector = new Reflector();
    guard = new PermissionGuard(reflector);
  });

  it('allows a route whose permission the role holds', () => {
    declareRoute(undefined, { name: 'Get address by id' });

    expect(
      guard.canActivate(
        buildContext(buildUser('normal', ['Get address by id'])),
      ),
    ).toBe(true);
  });

  it('refuses a route whose permission the role lacks', () => {
    declareRoute(undefined, { name: 'Delete address by id' });

    expect(
      guard.canActivate(
        buildContext(buildUser('normal', ['Get address by id'])),
      ),
    ).toBe(false);
  });

  it('allows superuser even without the permission on its role', () => {
    declareRoute(undefined, { name: 'Delete address by id' });

    expect(guard.canActivate(buildContext(buildUser('superuser', [])))).toBe(
      true,
    );
  });

  it('refuses when there is no authenticated user', () => {
    declareRoute(undefined, { name: 'Get address by id' });

    expect(guard.canActivate(buildContext(undefined))).toBe(false);
  });

  it('allows a public route without looking at permissions', () => {
    declareRoute(true, undefined);

    expect(guard.canActivate(buildContext(undefined))).toBe(true);
  });

  it('allows a route that declares no permission', () => {
    declareRoute(undefined, undefined);

    expect(guard.canActivate(buildContext(undefined))).toBe(true);
  });

  it('lets non-http contexts through — they carry no user', () => {
    expect(guard.canActivate(buildContext(undefined, 'rpc'))).toBe(true);
  });
});
