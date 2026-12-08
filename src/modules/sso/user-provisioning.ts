import { PLACEHOLDER_EMAIL_DOMAIN } from '@modules/profile/contacts';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AllConfigType } from '@config/config.type';
import { User } from '@usersModule/entities/user.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { AuthProvidersEnum } from '@modules/auth/auth-providers.enum';
import { installationOrganization } from '@modules/organizations/installation-organization';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { userRef } from '@utils/ids/external-id';
import { IdentityClaims } from './oidc-client';

/** Пользователь отключён администратором: вход не выдаёт токенов. */
export class UserDisabledError extends Error {}

/**
 * Заведение пользователя при первом входе через OIDC и роли по группам (задача 3.3).
 * Роли из отображения групп пересчитываются при каждом входе (до SCIM другого способа узнать
 * об изменении групп нет); роли, назначенные администратором вне отображения, сохраняются.
 * Если ни одной роли не осталось — роль по умолчанию.
 */
@Injectable()
export class UserProvisioning {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly policy: PolicyVersionService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<AllConfigType>,
  ) {}

  async fromIdentity(
    id: IdentityClaims,
  ): Promise<{ user: User; created: boolean }> {
    const sso = this.config.getOrThrow('sso', { infer: true });
    const groupsRaw = id[sso.oidc?.groupsClaim ?? 'groups'];
    const groups = Array.isArray(groupsRaw)
      ? groupsRaw.filter((g): g is string => typeof g === 'string')
      : [];
    const mappedNames = new Set(Object.values(sso.groupRoles).flat());
    const wantedNames = new Set(groups.flatMap((g) => sso.groupRoles[g] ?? []));

    return this.ds.transaction(async (m) => {
      // Два одновременных первых входа одного сотрудника не создают двух пользователей.
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `sso:${id.sub}`,
      ]);
      const email =
        typeof id.email === 'string' ? id.email.toLowerCase() : undefined;
      let user =
        (await m.findOne(User, {
          where: { ssoSubject: id.sub },
          withDeleted: true,
        })) ??
        (email
          ? await m.findOne(User, { where: { email }, withDeleted: true })
          : null);
      const created = !user;
      if (user && (user.deletedAt || user.status?.id !== StatusEnum.active)) {
        throw new UserDisabledError();
      }

      const allRoles = await m.find(RoleEntity, {
        where: { name: In([...mappedNames, ...wantedNames, sso.defaultRole]) },
      });
      const byName = new Map(allRoles.map((r) => [r.name, r]));
      const kept = (user?.roles ?? []).filter((r) => !mappedNames.has(r.name));
      let roles = [
        ...kept,
        ...[...wantedNames]
          .map((n) => byName.get(n))
          .filter((r): r is RoleEntity => !!r),
      ];
      if (roles.length === 0 && byName.get(sso.defaultRole)) {
        roles = [byName.get(sso.defaultRole) as RoleEntity];
      }
      const before = (user?.roles ?? [])
        .map((r) => r.id)
        .sort()
        .join(',');
      const after = [...new Set(roles.map((r) => r.id))].sort().join(',');

      if (!user) {
        user = m.create(User, {
          email: email ?? `${id.sub}${PLACEHOLDER_EMAIL_DOMAIN}`,
          provider: AuthProvidersEnum.oidc,
          ssoSubject: id.sub,
          firstName: (id.given_name as string) ?? (id.name as string) ?? null,
          lastName: (id.family_name as string) ?? null,
          organization: await installationOrganization(m),
          status: { id: StatusEnum.active },
        });
      }
      user.ssoSubject = id.sub;
      user.roles = roles;
      user = await m.save(User, user);
      if (!created && before !== after) {
        const pv = await this.policy.bump(m);
        // Группы провайдера дали другие роли — runtime пересчитывает права запусков (задача 9.5).
        await this.outbox.enqueue(m, {
          type: 'user.roles_changed',
          pv,
          userId: userRef(user.id),
        });
      }
      return { user, created };
    });
  }
}
