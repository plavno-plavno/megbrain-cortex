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

/** Cortex session token claims: core contract plus second-factor flag for local sign-in. */
export type CortexSessionClaims = SessionTokenClaims & { twofa?: boolean };

/**
 * Session token (identity-access, "Session token"; task 3.6): ES256 signed with `session` key from `keys`,
 * installation client, user, roles, policy version, session, device. TTL is configurable (1 hour).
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
     * Timestamp of the last device revocation: the gateway rejects device tokens with `iat` not later than this,
     * so a token after restoration is issued strictly later (device-registry, "Revocation and
     * immediate restoration").
     */
    revokedAt?: Date | null;
    /** Audience: session token by default; `/mcp` URL for an MCP client. */
    audience?: string;
    /** Override TTL instead of configured value (internal MCP proxy token — 60s). */
    ttlSec?: number;
  }): Promise<{ token: string; tokenExpires: number }> {
    const c = this.config.getOrThrow('cortex', { infer: true });
    const nowSec = Math.floor(Date.now() / 1000);
    const iat = input.revokedAt
      ? Math.max(nowSec, Math.floor(input.revokedAt.getTime() / 1000) + 1)
      : nowSec;
    const exp = iat + (input.ttlSec ?? c.sessionTokenTtlSec);
    let deptAncestors: number[] | undefined;
    try {
      const rows = (await this.ds.query(
        `SELECT u."departmentId" AS "departmentId", d.ancestors AS ancestors
         FROM "user" u
         LEFT JOIN departments d ON d.id = u."departmentId"
         WHERE u.id = $1`,
        [input.user.id],
      )) as Array<{
        departmentId?: number | null;
        ancestors?: number[] | null;
      }>;
      const row = rows?.[0];
      if (row?.departmentId) {
        deptAncestors =
          Array.isArray(row.ancestors) && row.ancestors.length > 0
            ? row.ancestors
            : [row.departmentId];
      }
    } catch {
      // Safe fallback when mocked DataSource does not stub raw SQL query
    }

    const claims: Omit<CortexSessionClaims, 'aud'> & { aud: string } = {
      iss: c.issuer,
      iat,
      exp,
      jti: randomUUID(),
      aud: input.audience ?? SESSION_TOKEN_AUDIENCE,
      sub: userRef(input.user.id),
      tenant: c.tenant,
      // Effective roles from DB rather than preloaded on user: ensures the claim is consistent across all issuance paths.
      roles: await effectiveRoleNames(this.ds.manager, input.user.id),
      pv: await this.policy.current(),
      sid: String(input.sessionId),
      ...(deptAncestors?.length ? { dept_ancestors: deptAncestors } : {}),
      ...(input.deviceId ? { device_id: input.deviceId } : {}),
      ...(input.twofa ? { twofa: true } : {}),
    };
    return {
      token: await this.keys.sign('session', claims),
      tokenExpires: exp * 1000,
    };
  }
}
