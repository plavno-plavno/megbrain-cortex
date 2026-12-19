import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { ConfigService } from '@nestjs/config';
import type { HttpAdapterHost } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { TOKEN_ALG } from '@megabrain/contracts/cortex';
import type { AllConfigType } from '@config/config.type';
import type { SessionTokenService } from '@modules/auth/session-token.service';
import type { KeysService } from '@modules/keys/keys.service';
import type { SessionService } from '@modules/session/session.service';
import type { DynamicClientsService } from '@modules/sso/dynamic-clients.service';
import { MCP_CHANNEL } from '@modules/sso/mcp-resource';
import type { McpSettingsService } from '@modules/sso/mcp-settings.service';
import { MCP_USE_PERMISSION } from '@modules/sso/sso.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import type { UsersService } from '@usersModule/users.service';
import type { User } from '@usersModule/entities/user.entity';
import { McpHttpError, McpService } from './mcp.service';

describe('McpService.authenticate (single-query session meta)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const publicPem = publicKey.export({ format: 'pem', type: 'spki' }) as string;

  function makeToken(claims: Record<string, unknown>) {
    return jwt.sign(claims, privateKey, {
      algorithm: TOKEN_ALG,
      keyid: 'session-kid-1',
    });
  }

  function makeService(overrides?: {
    sessionMeta?: {
      id: number;
      userId: number;
      channel: string | null;
      clientId: string | null;
      lastSeenAt: Date | null;
    } | null;
    userStatus?: StatusEnum;
  }) {
    const config = {
      getOrThrow: jest.fn((key: string) => {
        if (key === 'sso') return { publicUrl: 'https://cortex.example' };
        if (key === 'cortex') return { issuer: 'https://cortex.example' };
        return 'api';
      }),
    } as unknown as ConfigService<AllConfigType>;

    const keys = {
      publicPemFor: jest.fn().mockResolvedValue(publicPem),
    } as unknown as KeysService;

    const user = {
      id: 7,
      email: 'alice@example.com',
      status: { id: overrides?.userStatus ?? StatusEnum.active },
      effectiveRoles: [
        {
          id: 1,
          name: 'analyst',
          permission: [{ description: MCP_USE_PERMISSION }],
        },
      ],
    } as unknown as User;

    const users = {
      findOne: jest.fn().mockResolvedValue(user),
      attachEffectiveRoles: jest.fn().mockResolvedValue(user),
    } as unknown as UsersService;

    const findActiveMeta = jest.fn().mockResolvedValue(
      overrides && 'sessionMeta' in overrides
        ? overrides.sessionMeta
        : {
            id: 99,
            userId: 7,
            channel: MCP_CHANNEL,
            clientId: 'client-1',
            lastSeenAt: new Date(),
          },
    );
    const findOneSession = jest.fn();
    const sessions = {
      findActiveMeta,
      findOne: findOneSession,
    } as unknown as SessionService;

    const clients = {
      find: jest
        .fn()
        .mockResolvedValue({ id: 'client-1', name: 'Claude Desktop' }),
      touch: jest.fn().mockResolvedValue(undefined),
    } as unknown as DynamicClientsService;

    const settings = {
      enabled: jest.fn().mockResolvedValue(true),
    } as unknown as McpSettingsService;

    const ds = {
      getRepository: jest.fn(() => ({ update: jest.fn() })),
    } as unknown as DataSource;

    const svc = new McpService(
      config,
      keys,
      users,
      sessions,
      {} as SessionTokenService,
      clients,
      settings,
      {} as HttpAdapterHost,
      ds,
    );

    return { svc, findActiveMeta, findOneSession, users, keys };
  }

  it('authenticates an MCP caller with exactly 1 findActiveMeta call and 0 sessions.findOne calls', async () => {
    const { svc, findActiveMeta, findOneSession, users, keys } = makeService();
    const token = makeToken({
      sub: 'user:7',
      sid: '99',
      aud: 'https://cortex.example/mcp',
    });

    const caller = await svc.authenticate(`Bearer ${token}`);

    expect(caller.sessionId).toBe(99);
    expect(caller.clientId).toBe('client-1');
    expect(caller.clientName).toBe('Claude Desktop');
    expect(keys.publicPemFor).toHaveBeenCalledWith('session', 'session-kid-1');
    expect(findActiveMeta).toHaveBeenCalledTimes(1);
    expect(findActiveMeta).toHaveBeenCalledWith(99);
    expect(findOneSession).not.toHaveBeenCalled();
    expect(users.findOne).toHaveBeenCalledWith({ id: 7 }, ['status']);
  });

  it('rejects revoked session or non-MCP channel immediately with 401', async () => {
    const token = makeToken({
      sub: 'user:7',
      sid: '99',
      aud: 'https://cortex.example/mcp',
    });

    const revoked = makeService({ sessionMeta: null });
    await expect(revoked.svc.authenticate(`Bearer ${token}`)).rejects.toThrow(
      McpHttpError,
    );
    expect(revoked.findOneSession).not.toHaveBeenCalled();

    const wrongChannel = makeService({
      sessionMeta: {
        id: 99,
        userId: 7,
        channel: null,
        clientId: null,
        lastSeenAt: null,
      },
    });
    await expect(
      wrongChannel.svc.authenticate(`Bearer ${token}`),
    ).rejects.toMatchObject({ status: 401 });
  });
});
