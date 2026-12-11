import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import { IsNull, Repository } from 'typeorm';
import { normalizePermission } from '@modules/authz/permission';
import { TechnicalAccount } from './technical-account.entity';

export const TECHNICAL_TOKEN_PREFIX = 'mbt_';

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

@Injectable()
export class TechnicalAccountsService {
  constructor(
    @InjectRepository(TechnicalAccount)
    private readonly repo: Repository<TechnicalAccount>,
  ) {}

  /** Service account by presented token; returns `null` if disabled or unknown. */
  async authenticate(token: string): Promise<TechnicalAccount | null> {
    if (!token.startsWith(TECHNICAL_TOKEN_PREFIX)) return null;
    return this.repo.findOne({
      where: { tokenHash: hash(token), disabledAt: IsNull() },
    });
  }

  /**
   * Create a service account or rotate its token and permissions. The token is returned once; a preset token
   * can be provided (environment setup), otherwise one is generated.
   */
  async upsert(
    name: string,
    permissions: readonly string[],
    token?: string,
  ): Promise<{ account: TechnicalAccount; token: string }> {
    const t =
      token ??
      `${TECHNICAL_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    if (!t.startsWith(TECHNICAL_TOKEN_PREFIX) || t.length < 36) {
      throw new Error(
        `technical token must start with ${TECHNICAL_TOKEN_PREFIX} and be long enough`,
      );
    }
    const perms = [...new Set(permissions.map(normalizePermission))].sort();
    const existing = await this.repo.findOne({ where: { name } });
    const account = await this.repo.save(
      this.repo.create({
        ...(existing ? { id: existing.id } : {}),
        name,
        tokenHash: hash(t),
        permissions: perms,
        disabledAt: null,
      }),
    );
    return { account, token: t };
  }

  async disable(name: string): Promise<void> {
    await this.repo.update({ name }, { disabledAt: new Date() });
  }
}
