import { Injectable } from '@nestjs/common';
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
  ) {}

  async issue(input: {
    user: Pick<User, 'id' | 'roles'>;
    sessionId: number;
    deviceId?: string | null;
    twofa?: boolean;
  }): Promise<{ token: string; tokenExpires: number }> {
    const c = this.config.getOrThrow('cortex', { infer: true });
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + c.sessionTokenTtlSec;
    const claims: CortexSessionClaims = {
      iss: c.issuer,
      iat,
      exp,
      jti: randomUUID(),
      aud: SESSION_TOKEN_AUDIENCE,
      sub: userRef(input.user.id),
      tenant: c.tenant,
      roles: (input.user.roles ?? []).map((r) => r.name).sort(),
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
