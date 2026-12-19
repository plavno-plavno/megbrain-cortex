import { UnauthorizedException } from '@nestjs/common';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import type { SessionService } from '@modules/session/session.service';
import type { UsersService } from '@usersModule/users.service';
import type { User } from '@usersModule/entities/user.entity';
import { userFromSessionToken } from './session-token';
import type { RequestWithSession } from './types/request-with-session.type';

describe('userFromSessionToken (lightweight single-row session verification)', () => {
  const activeMeta = {
    id: 55,
    userId: 7,
    channel: null,
    clientId: null,
    lastSeenAt: null,
  };

  const activeUser = {
    id: 7,
    email: 'alice@example.com',
    status: { id: StatusEnum.active },
  } as unknown as User;

  it('checks session via findActiveMeta without sessions.findOne and loads only status on User', async () => {
    const findActiveMeta = jest.fn().mockResolvedValue(activeMeta);
    const findOneSession = jest.fn();
    const sessions = {
      findActiveMeta,
      findOne: findOneSession,
    } as unknown as SessionService;

    const findOneUser = jest.fn().mockResolvedValue(activeUser);
    const attachEffectiveRoles = jest
      .fn()
      .mockImplementation((u: User) => Promise.resolve(u));
    const users = {
      findOne: findOneUser,
      attachEffectiveRoles,
    } as unknown as UsersService;

    const req: RequestWithSession = {};
    const out = await userFromSessionToken(
      req,
      { sub: 'user:7', sid: '55' } as never,
      users,
      sessions,
      ['roles', 'roles.permission'],
    );

    expect(out).toBe(activeUser);
    expect(findActiveMeta).toHaveBeenCalledTimes(1);
    expect(findActiveMeta).toHaveBeenCalledWith(55);
    expect(findOneSession).not.toHaveBeenCalled();
    expect(findOneUser).toHaveBeenCalledWith({ id: 7 }, ['status']);
    expect(attachEffectiveRoles).toHaveBeenCalledWith(activeUser);
    expect(req.sessionId).toBe(55);
    expect(req.sessionMeta).toEqual(activeMeta);
  });

  it('immediately rejects revoked session with 401 before querying User', async () => {
    const sessions = {
      findActiveMeta: jest.fn().mockResolvedValue(null),
    } as unknown as SessionService;
    const findOneUser = jest.fn();
    const users = { findOne: findOneUser } as unknown as UsersService;

    await expect(
      userFromSessionToken(
        {},
        { sub: 'user:7', sid: '55' } as never,
        users,
        sessions,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findOneUser).not.toHaveBeenCalled();
  });

  it('immediately rejects disabled user with 401', async () => {
    const sessions = {
      findActiveMeta: jest.fn().mockResolvedValue(activeMeta),
    } as unknown as SessionService;
    const users = {
      findOne: jest.fn().mockResolvedValue({
        id: 7,
        status: { id: StatusEnum.inactive },
      }),
    } as unknown as UsersService;

    await expect(
      userFromSessionToken(
        {},
        { sub: 'user:7', sid: '55' } as never,
        users,
        sessions,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
