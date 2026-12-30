import {
  GOOGLE_ISSUER,
  GoogleAccessRequired,
  approvedGoogleIdentity,
} from './google-approval';
import { MailgunService } from '@modules/mailer/mailgun';
import { AuditService } from '@modules/audit/audit.service';
import { saveGoogleAvatar } from '@modules/profile/avatar';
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

/** User is disabled by an administrator: login issues no tokens. */
export class UserDisabledError extends Error {}

/**
 * User provisioning on first OIDC login and group-based role mapping (task 3.3).
 * Mapped roles from groups are recomputed on every login (prior to SCIM there is no other way to detect
 * group changes); roles assigned by an administrator outside the mapping are preserved.
 * If no roles remain, the default role is assigned.
 */
@Injectable()
export class UserProvisioning {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly policy: PolicyVersionService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<AllConfigType>,
    private readonly audit: AuditService,
    private readonly mail: MailgunService,
  ) {}

  async fromIdentity(
    id: IdentityClaims,
  ): Promise<{ user: User; created: boolean }> {
    const sso = this.config.getOrThrow('sso', { infer: true });
    const google = sso.oidc?.issuer === GOOGLE_ISSUER;
    if (google)
      id = await approvedGoogleIdentity(
        this.ds,
        id,
        sso.googleAutoApproveDomain
          ? { domain: sso.googleAutoApproveDomain, audit: this.audit }
          : undefined,
      );
    const groupsRaw = id[sso.oidc?.groupsClaim ?? 'groups'];
    const groups = Array.isArray(groupsRaw)
      ? groupsRaw.filter((g): g is string => typeof g === 'string')
      : [];
    const mappedNames = new Set(Object.values(sso.groupRoles).flat());
    const wantedNames = new Set(groups.flatMap((g) => sso.groupRoles[g] ?? []));

    const result = await this.ds.transaction(async (m) => {
      // Two concurrent first logins for the same employee do not create two users.
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `sso:${id.sub}`,
      ]);
      const email =
        typeof id.email === 'string' ? id.email.toLowerCase() : undefined;
      let user =
        (await m.findOne(User, {
          where: { ssoSubject: id.sub },
          relations: { status: true, roles: true },
          withDeleted: true,
        })) ??
        (email
          ? await m.findOne(User, {
              where: { email },
              relations: { status: true, roles: true },
              withDeleted: true,
            })
          : null);
      if (
        google &&
        user &&
        (user.ssoSubject !== id.sub ||
          user.provider !== AuthProvidersEnum.oidc ||
          user.email?.toLowerCase() !== email)
      )
        throw new GoogleAccessRequired(false);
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
        // Provider groups yielded different roles — runtime recomputes run permissions (task 9.5).
        await this.outbox.enqueue(m, {
          type: 'user.roles_changed',
          pv,
          userId: userRef(user.id),
        });
      }
      return { user, created };
    });
    if (google && id.picture) {
      // A provider image outage must never deny a verified login.
      await saveGoogleAvatar(this.ds, result.user.id, id.picture).catch(
        () => undefined,
      );
    }
    if (google && result.created && id.automatic === true && id.email) {
      // Sending a welcome message must not hold up OAuth or workspace provisioning.
      void this.mail.notifyApproval(id.email, sso.publicUrl, true);
    }
    return result;
  }
}
