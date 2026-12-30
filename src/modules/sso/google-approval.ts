import {
  ConflictException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { MailgunService } from '@modules/mailer/mailgun';
import { isEmail } from 'class-validator';
import { DataSource } from 'typeorm';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import type { IdentityClaims } from './oidc-client';

export const GOOGLE_ISSUER = 'https://accounts.google.com';
export class GoogleAccessRequired extends Error {
  constructor(readonly pending: boolean) {
    super('Google access requires approval');
  }
}

// Run outside the user creation transaction so a denied sign-in retains its request.
export async function approvedGoogleIdentity(
  ds: DataSource,
  claims: IdentityClaims,
  policy?: { domain: string; audit: AuditService },
): Promise<IdentityClaims> {
  const email = claims.email?.trim().toLowerCase();
  if (
    claims.iss !== GOOGLE_ISSUER ||
    claims.email_verified !== true ||
    !email ||
    !isEmail(email) ||
    !claims.sub ||
    claims.sub.length > 255
  )
    throw new GoogleAccessRequired(false);
  await ds.query(
    'INSERT INTO google_access_request(subject,email) VALUES ($1,$2) ON CONFLICT(subject) DO NOTHING',
    [claims.sub, email],
  );
  // A verified address alone does not prove current Workspace membership.
  const eligible =
    !!policy?.domain &&
    typeof claims.hd === 'string' &&
    claims.hd.toLowerCase() === policy.domain &&
    email.split('@').length === 2 &&
    email.endsWith('@' + policy.domain);
  if (eligible && policy) {
    await ds.transaction(async (m) => {
      const [changed] = await m.query(
        "WITH approved AS (UPDATE google_access_request SET state='approved',decided_at=now() WHERE subject=$1 AND email=$2 AND state='pending' RETURNING id) SELECT id FROM approved",
        [claims.sub, email],
      );
      if (changed)
        await policy.audit.record(m, {
          actor: 'account:google-workspace',
          action: 'google_access.auto_approved',
          subjectType: 'google_access_request',
          subjectId: changed.id,
          details: { domain: policy.domain },
        });
    });
  }
  const [row] = await ds.query(
    'SELECT email,state,decided_by FROM google_access_request WHERE subject=$1',
    [claims.sub],
  );
  if (!row || row.email !== email || row.state !== 'approved')
    throw new GoogleAccessRequired(
      row?.email === email && row?.state === 'pending',
    );
  const automatic = row.decided_by === null;
  if (automatic && !eligible) throw new GoogleAccessRequired(false);
  return { ...claims, email, automatic, sub: 'google:' + claims.sub };
}

const review = () =>
  Permission({
    name: 'admin:users:update',
    description: 'Update users',
    resource: 'admin',
  });

@Controller({ path: 'admin/google-requests', version: '1' })
export class GoogleRequestsController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService<AllConfigType>,
    private readonly audit: AuditService,
    private readonly mail: MailgunService,
  ) {}

  @Get()
  @review()
  async list() {
    const sso = this.config.getOrThrow('sso', { infer: true });
    return {
      enabled: sso.oidc?.issuer === GOOGLE_ISSUER,
      autoApproveDomain: sso.googleAutoApproveDomain,
      callback: sso.publicUrl + '/oauth/callback',
      items: await this.ds.query(
        'SELECT id,email,requested_at AS "requestedAt" FROM google_access_request WHERE state=\'pending\' ORDER BY requested_at LIMIT 100',
      ),
    };
  }

  @Post(':id/:decision')
  @review()
  async decide(
    @Request() req: { user: { id: number } },
    @Param('id', ParseUUIDPipe) id: string,
    @Param('decision') decision: string,
  ) {
    if (decision !== 'approved' && decision !== 'rejected')
      throw new BadRequestException();
    const email: string = await this.ds.transaction(async (m) => {
      const rows = await m.query(
        "WITH changed AS (UPDATE google_access_request SET state=$2,decided_at=now(),decided_by=$3 WHERE id=$1 AND state='pending' RETURNING email) SELECT email FROM changed",
        [id, decision, req.user.id],
      );
      if (!rows.length) throw new ConflictException('Request already decided');
      await this.audit.record(m, {
        actor: userRef(req.user.id),
        action: 'google_access.' + decision,
        subjectType: 'google_access_request',
        subjectId: id,
      });
      return rows[0].email;
    });
    if (decision === 'rejected') return { state: decision };
    const { publicUrl } = this.config.getOrThrow('sso', { infer: true });
    const notification = await this.mail.notifyApproval(email, publicUrl);
    return { state: decision, notification };
  }
}
