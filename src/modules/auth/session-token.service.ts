import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { effectiveRoleNames } from '@departmentsModule/effective-roles';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { AllConfigType } from '@config/config.type';
import { KeysService } from '@modules/keys/keys.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { User } from '@usersModule/entities/user.entity';
import { userRef } from '@utils/ids/external-id';
import {
  SESSION_TOKEN_AUDIENCE,
  type SessionTokenClaims,
} from '@megabrain/contracts/cortex';

/** Claims сессионного токена cortex: контракт core плюс признак второго фактора для локального входа. */
export type CortexSessionClaims = SessionTokenClaims & { twofa?: boolean };

/**
 * Сессионный токен (identity-access, «Сессионный токен»; задача 3.6): ES256 ключом `session` из `keys`,
 * клиент установки, пользователь, роли, версия политики, сессия, устройство. Срок — настройка (1 час).
 */
@Injectable()
export class SessionTokenService {
  constructor(
    private readonly keys: KeysService,
    private readonly policy: PolicyVersionService,
    private readonly config: ConfigService<AllConfigType>,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  async issue(input: {
    user: Pick<User, 'id' | 'roles'>;
    sessionId: number;
    deviceId?: string | null;
    twofa?: boolean;
    /**
     * Время последнего отзыва устройства: шлюз отклоняет токены устройства с `iat` не позже него,
     * поэтому токен после восстановления выпускается строго позже (device-registry, «Отзыв и
     * немедленное восстановление»).
     */
    revokedAt?: Date | null;
    /** Аудитория: по умолчанию — сессионный токен; для MCP-клиента — адрес `/mcp`. */
    audience?: string;
    /** Срок жизни вместо настройки (внутренний токен ретрансляции MCP — 60 с). */
    ttlSec?: number;
  }): Promise<{ token: string; tokenExpires: number }> {
    const c = this.config.getOrThrow('cortex', { infer: true });
    const nowSec = Math.floor(Date.now() / 1000);
    const iat = input.revokedAt
      ? Math.max(nowSec, Math.floor(input.revokedAt.getTime() / 1000) + 1)
      : nowSec;
    const exp = iat + (input.ttlSec ?? c.sessionTokenTtlSec);
    const claims: Omit<CortexSessionClaims, 'aud'> & { aud: string } = {
      iss: c.issuer,
      iat,
      exp,
      jti: randomUUID(),
      aud: input.audience ?? SESSION_TOKEN_AUDIENCE,
      sub: userRef(input.user.id),
      tenant: c.tenant,
      // Итоговые роли из базы, а не загруженные с пользователем: так claim одинаков на любом пути выдачи.
      roles: await effectiveRoleNames(this.ds.manager, input.user.id),
      pv: await this.policy.current(),
      sid: String(input.sessionId),
      ...(input.deviceId ? { device_id: input.deviceId } : {}),
      ...(input.twofa ? { twofa: true } : {}),
    };
    return {
      token: await this.keys.sign('session', claims),
      tokenExpires: exp * 1000,
    };
  }
}
