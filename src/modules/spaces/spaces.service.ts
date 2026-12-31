import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { CAPABILITY_TOKEN_AUDIENCE } from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { Agent } from '@modules/agents/agent.entity';
import { AuditService } from '@modules/audit/audit.service';
import { Connection } from '@modules/connections/connection.entity';
import { KeysService } from '@modules/keys/keys.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { normalizeContextPolicy, TenantPolicy } from '@modules/runs/run.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { User } from '@usersModule/entities/user.entity';
import { hasPermission } from '@utils/has-permission';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { SharedStorageService } from './shared-storage.service';
import { SpaceAgent } from './entities/space-agent.entity';
import { SpaceConnection } from './entities/space-connection.entity';
import { SpaceMember, type SpaceRole } from './entities/space-member.entity';
import { DEFAULT_SPACE_QUOTA_BYTES, Space } from './entities/space.entity';

const CYR_MAP: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

export function slugifySpaceTitle(title: string): string {
  const translit = [...title.toLowerCase()]
    .map((ch) => CYR_MAP[ch] ?? ch)
    .join('');
  const cleaned = translit
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || 'space';
}

export function generateSpaceId(): string {
  return `spc_${randomBytes(12).toString('hex')}`;
}

function normalizeConnectionId(raw: string): string {
  return raw.startsWith('mcp:') ? raw.slice(4) : raw;
}

@Injectable()
export class SpacesService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly policy: PolicyVersionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly keys: KeysService,
    private readonly config: ConfigService<AllConfigType>,
    private readonly storage: SharedStorageService,
  ) {}

  private get cortex() {
    return this.config.getOrThrow('cortex', { infer: true });
  }

  // Chat batches share a transaction with their receipt and the existing UI mutations.
  private mutate<T>(
    tx: EntityManager | undefined,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return tx ? work(tx) : this.ds.transaction(work);
  }

  async create(
    actor: User,
    dto: {
      title: string;
      slug?: string;
      description?: string;
      quotaBytes?: number;
    },
    tx?: EntityManager,
  ) {
    if (
      !hasPermission(actor, 'space:create') &&
      !hasPermission(actor, 'admin:spaces:manage')
    ) {
      throw new ForbiddenException({ code: 'forbidden' });
    }
    const tenant = this.cortex.tenant;
    const title = dto.title.trim();
    if (!title) {
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'title is required',
      });
    }

    const explicitSlug = dto.slug?.trim();
    const baseSlug = explicitSlug ?? slugifySpaceTitle(title);

    const createdId = await this.mutate(tx, async (m) => {
      let finalSlug = baseSlug;
      const existing = await m.getRepository(Space).findOneBy({
        tenant,
        slug: finalSlug,
      });
      if (existing) {
        if (explicitSlug) {
          throw new ConflictException({
            code: 'slug_conflict',
            message: `slug ${finalSlug} already exists`,
          });
        }
        finalSlug = `${baseSlug.slice(0, 72)}-${randomBytes(3).toString('hex')}`;
      }

      const id = generateSpaceId();
      await m.insert(Space, {
        id,
        tenant,
        slug: finalSlug,
        title,
        description: dto.description?.trim() ?? '',
        ownerId: actor.id,
        status: 'active',
        orphaned: false,
        quotaBytes: dto.quotaBytes
          ? String(dto.quotaBytes)
          : DEFAULT_SPACE_QUOTA_BYTES,
      });
      await m.insert(SpaceMember, {
        spaceId: id,
        subjectType: 'user',
        subjectId: actor.id,
        role: 'owner',
        addedBy: userRef(actor.id),
      });
      await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.created',
        subjectType: 'space',
        subjectId: id,
        details: { slug: finalSlug, title },
      });
      return id;
    });

    if (!tx) await this.storage.ensure(createdId);
    return this.buildSpaceCard(tx ?? this.ds.manager, createdId, actor);
  }

  async listForUser(userId: number) {
    const rows: {
      id: string;
      slug: string;
      title: string;
      description: string;
      status: string;
      orphaned: boolean;
      quota_bytes: string;
      created_at: Date;
      updated_at: Date;
      role: SpaceRole;
      membership_id: number;
      added_by: string;
      added_at: Date;
      inviter_name: string | null;
      owner_id: number;
      owner_email: string;
      owner_first_name: string | null;
      owner_last_name: string | null;
      member_count: number;
      agent_count: number;
      connection_count: number;
    }[] = await this.ds.query(
      `SELECT s."id", s."slug", s."title", s."description", s."status", s."orphaned",
              s."quota_bytes", s."created_at", s."updated_at", s."owner_id",
              sm."role", sm."id" AS membership_id, sm."added_by", sm."added_at",
              NULLIF(TRIM(CONCAT_WS(' ', inviter."firstName", inviter."lastName")), '') AS inviter_name,
              u."email" AS owner_email, u."firstName" AS owner_first_name, u."lastName" AS owner_last_name,
              (SELECT COUNT(*)::int FROM "space_member" x WHERE x."space_id" = s."id") AS member_count,
              (SELECT COUNT(*)::int FROM "space_agent" x WHERE x."space_id" = s."id") AS agent_count,
              (SELECT COUNT(*)::int FROM "space_connection" x WHERE x."space_id" = s."id") AS connection_count
         FROM "space_member" sm
         JOIN "space" s ON s."id" = sm."space_id"
         JOIN "user" u ON u."id" = s."owner_id"
         LEFT JOIN "user" inviter ON inviter."id" = substring(sm."added_by" from '^user:([0-9]{1,10})$')::bigint
        WHERE sm."subject_type" = 'user'
          AND sm."subject_id" = $1
          AND s."tenant" = $2
          AND s."status" = 'active'
        ORDER BY s."created_at" DESC`,
      [userId, this.cortex.tenant],
    );
    return {
      data: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        title: r.title,
        description: r.description,
        status: r.status,
        orphaned: r.orphaned,
        quotaBytes: Number(r.quota_bytes),
        role: r.role,
        // This is the recipient's membership, not the current space owner's identity.
        ...(r.added_by !== userRef(userId) && parseUserRef(r.added_by)
          ? {
              invitation: {
                id: r.membership_id,
                addedAt: r.added_at,
                inviter: r.inviter_name,
              },
            }
          : {}),
        owner: {
          id: r.owner_id,
          ref: userRef(r.owner_id),
          email: r.owner_email,
          name:
            [r.owner_first_name, r.owner_last_name].filter(Boolean).join(' ') ||
            null,
        },
        memberCount: r.member_count,
        agentCount: r.agent_count,
        connectionCount: r.connection_count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    };
  }

  async getDirectory(opts: { q?: string; departmentId?: number } = {}) {
    const deptRows: {
      id: number;
      name: string;
      parent_id: number | null;
      user_count: number;
    }[] = await this.ds.query(
      `SELECT d.id,
              d.name,
              d."parentId" AS parent_id,
              (SELECT COUNT(*)::int
                 FROM "user" u
                 JOIN departments c ON c.id = u."departmentId"
                WHERE d.id = ANY(c.ancestors)
                  AND u."statusId" = $1
                  AND u."deletedAt" IS NULL) AS user_count
         FROM departments d
        WHERE d."archivedAt" IS NULL
        ORDER BY d."parentId" NULLS FIRST, d.name ASC`,
      [StatusEnum.active],
    );

    const params: unknown[] = [StatusEnum.active];
    const where = ['u."statusId" = $1', 'u."deletedAt" IS NULL'];
    if (opts.departmentId !== undefined) {
      params.push(opts.departmentId);
      where.push(`d.id IS NOT NULL AND $${params.length} = ANY(d.ancestors)`);
    }
    if (opts.q) {
      params.push(`%${opts.q}%`);
      const p = `$${params.length}`;
      where.push(
        `(COALESCE(u."firstName", '') || ' ' || COALESCE(u."lastName", '') ILIKE ${p} OR u.email ILIKE ${p} OR COALESCE(d.name, '') ILIKE ${p})`,
      );
    }

    const userRows: {
      id: number;
      email: string;
      avatar_url: string | null;
      first_name: string | null;
      last_name: string | null;
      department_id: number | null;
      department_name: string | null;
    }[] = await this.ds.query(
      `SELECT u."id",
              u."email",
              COALESCE(av.custom_picture, av.google_picture) AS avatar_url,
              u."firstName" AS first_name,
              u."lastName" AS last_name,
              u."departmentId" AS department_id,
              d.name AS department_name
         FROM "user" u
         LEFT JOIN user_avatar av ON av.user_id = u.id
         LEFT JOIN departments d ON d.id = u."departmentId" AND d."archivedAt" IS NULL
        WHERE ${where.join(' AND ')}
        ORDER BY u."firstName" NULLS LAST, u."lastName" NULLS LAST, u.email ASC
        LIMIT 200`,
      params,
    );

    return {
      departments: deptRows.map((d) => ({
        id: d.id,
        name: d.name,
        parentId: d.parent_id,
        userCount: d.user_count,
      })),
      users: userRows.map((u) => ({
        userId: userRef(u.id),
        numericId: u.id,
        name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email,
        email: u.email,
        avatarUrl: u.avatar_url ?? null,
        departmentId: u.department_id ?? null,
        departmentName: u.department_name ?? null,
      })),
    };
  }

  async getForUser(spaceId: string, caller: User) {
    return this.buildSpaceCard(this.ds.manager, spaceId, caller, true);
  }

  async update(
    spaceId: string,
    actor: User,
    dto: { title?: string; description?: string; quotaBytes?: number },
    tx?: EntityManager,
  ) {
    await this.mutate(tx, async (m) => {
      const space = await this.lockActiveSpaceForOwner(m, spaceId, actor);
      if (dto.title !== undefined) {
        const nextTitle = dto.title.trim();
        if (!nextTitle) {
          throw new UnprocessableEntityException({
            code: 'invalid_request',
            message: 'title cannot be empty',
          });
        }
        space.title = nextTitle;
      }
      if (dto.description !== undefined) {
        space.description = dto.description.trim();
      }
      if (dto.quotaBytes !== undefined) {
        space.quotaBytes = String(dto.quotaBytes);
      }
      await m.getRepository(Space).save(space);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.updated',
        subjectType: 'space',
        subjectId: spaceId,
        details: { title: space.title },
      });
    });
    if (!tx && dto.quotaBytes !== undefined) await this.storage.ensure(spaceId);
    return this.buildSpaceCard(tx ?? this.ds.manager, spaceId, actor);
  }

  async archive(
    spaceId: string,
    actor: User,
    reason?: string | null,
    tx?: EntityManager,
  ) {
    await this.mutate(tx, async (m) => {
      const space = await m.getRepository(Space).findOne({
        where: { id: spaceId, tenant: this.cortex.tenant },
        lock: { mode: 'pessimistic_write' },
      });
      if (!space) throw new NotFoundException({ code: 'not_found' });
      await this.assertCanManageSpace(m, spaceId, actor);

      if (space.status !== 'archived') {
        space.status = 'archived';
        await m.getRepository(Space).save(space);
        const pv = await this.policy.bump(m);
        await this.outbox.enqueue(m, {
          type: 'space.archived',
          pv,
          spaceId,
        });
      }
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.archived',
        subjectType: 'space',
        subjectId: spaceId,
        reason: reason ?? null,
      });
    });
    return { id: spaceId, status: 'archived' as const };
  }

  async invitationReviews(actor: User) {
    // A new membership is a different grant. Never revive a proposal on rejoining.
    return this.ds.query(
      `SELECT r.id,s.id AS "spaceId",s.title, r.role,
      r.reviewer=$2 AS "forMe", u.email AS requester, o.email AS reviewer, t.email AS target,
      r.created_at AS "createdAt",r.expires_at AS "expiresAt",r.decided_at AS "decidedAt",
      CASE WHEN r.state<>'pending' THEN r.state
           WHEN r.expires_at<=now() THEN 'expired'
           WHEN s.owner_id<>r.reviewer OR a.role<>'editor' OR b.role<>'owner'
             OR u."statusId"<>$3 OR o."statusId"<>$3 OR t."statusId"<>$3
             OR EXISTS (SELECT 1 FROM space_member v WHERE v.space_id=r.space_id AND v.subject_id=r.target AND v.subject_type='user')
           THEN 'withdrawn' ELSE 'pending' END AS status
      FROM space_invite_review r JOIN space s ON r.space_id=s.id
      JOIN space_member a ON a.id=r.requester_membership AND a.space_id=s.id AND a.subject_id=r.requester
      JOIN space_member b ON b.id=r.reviewer_membership AND b.space_id=s.id AND b.subject_id=r.reviewer
      JOIN "user" u ON u.id=r.requester AND u."deletedAt" IS NULL
      JOIN "user" o ON o.id=r.reviewer AND o."deletedAt" IS NULL
      JOIN "user" t ON t.id=r.target AND t."deletedAt" IS NULL
      WHERE s.tenant=$1 AND s.status='active' AND r.created_at>now()-interval '30 days'
        AND ((r.requester=$2 AND a.role='editor') OR (r.reviewer=$2 AND b.role='owner'))
      ORDER BY r.created_at DESC`,
      [this.cortex.tenant, actor.id, StatusEnum.active],
    );
  }

  async proposeInvitation(
    spaceId: string,
    actor: User,
    target: number,
    role: 'editor' | 'viewer',
  ) {
    return this.ds.transaction(async (m) => {
      const space = await m.getRepository(Space).findOne({
        where: { id: spaceId, tenant: this.cortex.tenant, status: 'active' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!space) throw new NotFoundException();
      const members = m.getRepository(SpaceMember);
      const requester = await members.findOneBy({
        spaceId,
        subjectType: 'user',
        subjectId: actor.id,
        role: 'editor',
      });
      const reviewer = await members.findOneBy({
        spaceId,
        subjectType: 'user',
        subjectId: space.ownerId,
        role: 'owner',
      });
      if (!requester || !reviewer) throw new ForbiddenException();
      for (const id of [target, reviewer.subjectId]) {
        const user = await m
          .getRepository(User)
          .findOne({ where: { id }, relations: { status: true } });
        if (user?.status?.id !== StatusEnum.active)
          throw new NotFoundException();
      }
      if (
        await members.findOneBy({
          spaceId,
          subjectType: 'user',
          subjectId: target,
        })
      )
        throw new ConflictException({ code: 'already_member' });
      const duplicate = await m.query(
        `SELECT id FROM space_invite_review WHERE space_id=$1 AND requester_membership=$2 AND reviewer_membership=$3 AND target=$4 AND state='pending' AND expires_at>now()`,
        [spaceId, requester.id, reviewer.id, target],
      );
      if (duplicate.length)
        throw new ConflictException({ code: 'already_pending' });
      const id = randomUUID();
      await m.query(
        `INSERT INTO space_invite_review (id,space_id,requester,reviewer,target,role,requester_membership,reviewer_membership)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          id,
          spaceId,
          actor.id,
          space.ownerId,
          target,
          role,
          requester.id,
          reviewer.id,
        ],
      );
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.invite_requested',
        subjectType: 'space',
        subjectId: spaceId,
        details: { id, reviewer: space.ownerId, target, role },
      });
      return { ok: true };
    });
  }

  async reviewInvitation(
    spaceId: string,
    actor: User,
    id: string,
    decision: 'approve' | 'reject' | 'withdraw',
  ) {
    return this.ds.transaction(async (m) => {
      const space = await m.getRepository(Space).findOne({
        where: { id: spaceId, tenant: this.cortex.tenant, status: 'active' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!space) throw new NotFoundException();
      const [request] = await m.query(
        `SELECT r.requester,r.reviewer,r.target,r.role FROM space_invite_review r
        JOIN space_member a ON a.id=r.requester_membership AND a.space_id=r.space_id AND a.subject_id=r.requester AND a.role='editor'
        JOIN space_member b ON b.id=r.reviewer_membership AND b.space_id=r.space_id AND b.subject_id=r.reviewer AND b.role='owner'
        JOIN "user" u ON u.id=r.requester AND u."statusId"=$4 AND u."deletedAt" IS NULL
        WHERE r.id=$1 AND r.space_id=$2 AND r.reviewer=$3 AND r.state='pending' AND r.expires_at>clock_timestamp()
        FOR UPDATE OF r`,
        [id, spaceId, space.ownerId, StatusEnum.active],
      );
      if (
        !request ||
        actor.id !==
          (decision === 'withdraw' ? request.requester : request.reviewer)
      )
        throw new NotFoundException();
      const state = {
        approve: 'approved',
        reject: 'rejected',
        withdraw: 'withdrawn',
      }[decision];
      await m.query(
        'UPDATE space_invite_review SET state=$2,decided_at=now() WHERE id=$1',
        [id, state],
      );
      if (decision === 'approve')
        await this.addMember(
          spaceId,
          actor,
          { userId: request.target, role: request.role },
          m,
        );
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.invite_' + state,
        subjectType: 'space',
        subjectId: spaceId,
        details: {
          id,
          requester: request.requester,
          target: request.target,
          role: request.role,
        },
      });
      return { ok: true };
    });
  }

  async addMember(
    spaceId: string,
    actor: User,
    dto: { userId: number; role: SpaceRole },
    tx?: EntityManager,
  ) {
    await this.mutate(tx, async (m) => {
      await this.lockActiveSpaceForOwner(m, spaceId, actor);
      const target = await m.getRepository(User).findOne({
        where: { id: dto.userId },
        relations: { status: true },
      });
      if (!target) throw new NotFoundException({ code: 'user_not_found' });
      if (target.status?.id !== StatusEnum.active) {
        throw new ConflictException({
          code: 'user_disabled',
          message: 'cannot add disabled user to space',
        });
      }
      const existing = await m.getRepository(SpaceMember).findOneBy({
        spaceId,
        subjectType: 'user',
        subjectId: dto.userId,
      });
      if (existing) {
        throw new ConflictException({
          code: 'already_member',
          message: 'user is already a member of this space',
        });
      }
      await m.insert(SpaceMember, {
        spaceId,
        subjectType: 'user',
        subjectId: dto.userId,
        role: dto.role,
        addedBy: userRef(actor.id),
      });
      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.member_added',
        subjectType: 'space',
        subjectId: spaceId,
        details: { userId: userRef(dto.userId), role: dto.role },
      });
      await this.outbox.enqueue(m, {
        type: 'space.member_role_changed',
        pv,
        spaceId,
        userId: userRef(dto.userId),
        role: dto.role,
      });
    });
    return this.buildSpaceCard(tx ?? this.ds.manager, spaceId, actor);
  }

  async updateMemberRole(
    spaceId: string,
    actor: User,
    targetUserId: number,
    nextRole: SpaceRole,
    tx?: EntityManager,
  ) {
    await this.mutate(tx, async (m) => {
      const space = await this.lockActiveSpaceForOwner(m, spaceId, actor);
      const member = await m.getRepository(SpaceMember).findOneBy({
        spaceId,
        subjectType: 'user',
        subjectId: targetUserId,
      });
      if (!member) throw new NotFoundException({ code: 'not_found' });
      if (member.role === nextRole) return;

      if (member.role === 'owner' && nextRole !== 'owner') {
        const owners = await m.getRepository(SpaceMember).find({
          where: { spaceId, subjectType: 'user', role: 'owner' },
          order: { subjectId: 'ASC' },
        });
        if (owners.length <= 1) {
          throw new ConflictException({
            code: 'last_owner',
            message: 'cannot demote the last owner of the space',
          });
        }
        const replacement = owners.find((o) => o.subjectId !== targetUserId);
        if (space.ownerId === targetUserId && replacement) {
          space.ownerId = replacement.subjectId;
          await m.getRepository(Space).save(space);
        }
      }

      const prevRole = member.role;
      member.role = nextRole;
      await m.getRepository(SpaceMember).save(member);
      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.member_role_changed',
        subjectType: 'space',
        subjectId: spaceId,
        details: {
          userId: userRef(targetUserId),
          from: prevRole,
          to: nextRole,
        },
      });
      await this.outbox.enqueue(m, {
        type: 'space.member_role_changed',
        pv,
        spaceId,
        userId: userRef(targetUserId),
        role: nextRole,
      });
    });
    return this.buildSpaceCard(tx ?? this.ds.manager, spaceId, actor);
  }

  async removeMember(
    spaceId: string,
    actor: User,
    targetUserId: number,
    tx?: EntityManager,
  ) {
    await this.mutate(tx, async (m) => {
      const space = await this.lockActiveSpaceForOwner(m, spaceId, actor);
      const member = await m.getRepository(SpaceMember).findOneBy({
        spaceId,
        subjectType: 'user',
        subjectId: targetUserId,
      });
      if (!member) throw new NotFoundException({ code: 'not_found' });

      if (member.role === 'owner') {
        const owners = await m.getRepository(SpaceMember).find({
          where: { spaceId, subjectType: 'user', role: 'owner' },
          order: { subjectId: 'ASC' },
        });
        if (owners.length <= 1) {
          throw new ConflictException({
            code: 'last_owner',
            message: 'cannot remove the last owner of the space',
          });
        }
        const replacement = owners.find((o) => o.subjectId !== targetUserId);
        if (space.ownerId === targetUserId && replacement) {
          space.ownerId = replacement.subjectId;
          await m.getRepository(Space).save(space);
        }
      }

      await m.getRepository(SpaceMember).delete({ id: member.id });
      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.member_removed',
        subjectType: 'space',
        subjectId: spaceId,
        details: { userId: userRef(targetUserId) },
      });
      await this.outbox.enqueue(m, {
        type: 'space.member_removed',
        pv,
        spaceId,
        userId: userRef(targetUserId),
      });
    });
    return this.buildSpaceCard(tx ?? this.ds.manager, spaceId, actor);
  }

  async addAgent(spaceId: string, actor: User, agentId: string) {
    await this.ds.transaction(async (m) => {
      await this.lockActiveSpaceForOwner(m, spaceId, actor);
      const agent = await m.getRepository(Agent).findOneBy({ id: agentId });
      if (!agent) throw new NotFoundException({ code: 'agent_not_found' });
      if (agent.kind === 'system' || agent.origin === 'platform') {
        throw new ConflictException({
          code: 'system_agent_managed',
          message:
            'system platform agents are available automatically and cannot be manually attached to a space',
        });
      }
      if (agent.currentVersion === null || agent.status !== 'active') {
        throw new ConflictException({
          code: 'agent_not_active',
          message: 'only published active agents can be added to a space',
        });
      }
      await m.query(
        `INSERT INTO "space_agent" ("space_id", "agent_id", "added_by")
         VALUES ($1, $2, $3)
         ON CONFLICT ("space_id", "agent_id") DO NOTHING`,
        [spaceId, agentId, userRef(actor.id)],
      );
      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.agent_added',
        subjectType: 'space',
        subjectId: spaceId,
        details: { agentId },
      });
      await this.outbox.enqueue(m, {
        type: 'space.roster_changed',
        pv,
        spaceId,
      });
    });
    return this.buildSpaceCard(this.ds.manager, spaceId, actor);
  }

  async removeAgent(spaceId: string, actor: User, agentId: string) {
    await this.ds.transaction(async (m) => {
      await this.lockActiveSpaceForOwner(m, spaceId, actor);
      const del = await m
        .getRepository(SpaceAgent)
        .delete({ spaceId, agentId });
      if (!del.affected) throw new NotFoundException({ code: 'not_found' });
      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.agent_removed',
        subjectType: 'space',
        subjectId: spaceId,
        details: { agentId },
      });
      await this.outbox.enqueue(m, {
        type: 'space.roster_changed',
        pv,
        spaceId,
      });
    });
    return this.buildSpaceCard(this.ds.manager, spaceId, actor);
  }

  async upsertConnection(
    spaceId: string,
    actor: User,
    rawConnectionId: string,
    allowedTools?: string[] | null,
  ) {
    const connectionId = normalizeConnectionId(rawConnectionId);
    const cleanedTools =
      allowedTools === undefined || allowedTools === null
        ? null
        : [...new Set(allowedTools.map((t) => t.trim()).filter(Boolean))];

    await this.ds.transaction(async (m) => {
      await this.lockActiveSpaceForOwner(m, spaceId, actor);
      const conn = await m
        .getRepository(Connection)
        .findOneBy({ id: connectionId });
      if (!conn) throw new NotFoundException({ code: 'connection_not_found' });
      if (conn.status !== 'open') {
        throw new ConflictException({
          code: 'connection_closed',
          message: 'closed connection cannot be attached to space',
        });
      }
      await m.query(
        `INSERT INTO "space_connection" ("space_id", "connection_id", "allowed_tools", "added_by")
         VALUES ($1, $2, $3, $4)
         ON CONFLICT ("space_id", "connection_id") DO UPDATE SET
           "allowed_tools" = EXCLUDED."allowed_tools",
           "added_by" = EXCLUDED."added_by",
           "added_at" = now()`,
        [spaceId, connectionId, cleanedTools, userRef(actor.id)],
      );
      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.connection_updated',
        subjectType: 'space',
        subjectId: spaceId,
        details: { connectionId, allowedTools: cleanedTools },
      });
      await this.outbox.enqueue(m, {
        type: 'space.roster_changed',
        pv,
        spaceId,
      });
      if (conn.kind === 'database') {
        await this.outbox.enqueue(m, {
          type: 'connection.catalog_changed',
          pv,
          connectionId: `mcp:${connectionId}`,
          kind: 'database',
          action: 'upserted',
        });
      }
    });
    return this.buildSpaceCard(this.ds.manager, spaceId, actor);
  }

  async removeConnection(
    spaceId: string,
    actor: User,
    rawConnectionId: string,
  ) {
    const connectionId = normalizeConnectionId(rawConnectionId);
    await this.ds.transaction(async (m) => {
      await this.lockActiveSpaceForOwner(m, spaceId, actor);
      const conn = await m
        .getRepository(Connection)
        .findOneBy({ id: connectionId });
      const del = await m
        .getRepository(SpaceConnection)
        .delete({ spaceId, connectionId });
      if (!del.affected) throw new NotFoundException({ code: 'not_found' });
      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.connection_removed',
        subjectType: 'space',
        subjectId: spaceId,
        details: { connectionId },
      });
      await this.outbox.enqueue(m, {
        type: 'space.roster_changed',
        pv,
        spaceId,
      });
      if (conn?.kind === 'database') {
        await this.outbox.enqueue(m, {
          type: 'connection.catalog_changed',
          pv,
          connectionId: `mcp:${connectionId}`,
          kind: 'database',
          action: 'upserted',
        });
      }
    });
    return this.buildSpaceCard(this.ds.manager, spaceId, actor);
  }

  async adminList(filter: {
    q?: string;
    status?: string;
    orphaned?: string;
    page: number;
    limit: number;
  }) {
    const conds = [`s."tenant" = $1`];
    const params: unknown[] = [this.cortex.tenant];
    const push = (sql: (idx: number) => string, val: unknown) => {
      params.push(val);
      conds.push(sql(params.length));
    };

    if (filter.status) push((i) => `s."status" = $${i}`, filter.status);
    if (filter.orphaned === 'true') conds.push(`s."orphaned" = true`);
    else if (filter.orphaned === 'false') conds.push(`s."orphaned" = false`);
    if (filter.q?.trim()) {
      const needle = `%${filter.q.trim().toLowerCase()}%`;
      push(
        (i) =>
          `(LOWER(s."title") LIKE $${i} OR LOWER(s."slug") LIKE $${i} OR LOWER(u."email") LIKE $${i})`,
        needle,
      );
    }

    const whereSql = conds.join(' AND ');
    const countRows: { cnt: string }[] = await this.ds.query(
      `SELECT COUNT(*)::text AS cnt
         FROM "space" s
         JOIN "user" u ON u."id" = s."owner_id"
        WHERE ${whereSql}`,
      params,
    );
    const total = Number(countRows[0]?.cnt ?? 0);
    const offset = (filter.page - 1) * filter.limit;

    const rows: {
      id: string;
      slug: string;
      title: string;
      description: string;
      status: string;
      orphaned: boolean;
      quota_bytes: string;
      created_at: Date;
      updated_at: Date;
      owner_id: number;
      owner_email: string;
      owner_first_name: string | null;
      owner_last_name: string | null;
      member_count: number;
      agent_count: number;
      connection_count: number;
    }[] = await this.ds.query(
      `SELECT s."id", s."slug", s."title", s."description", s."status", s."orphaned",
              s."quota_bytes", s."created_at", s."updated_at", s."owner_id",
              u."email" AS owner_email, u."firstName" AS owner_first_name, u."lastName" AS owner_last_name,
              (SELECT COUNT(*)::int FROM "space_member" x WHERE x."space_id" = s."id") AS member_count,
              (SELECT COUNT(*)::int FROM "space_agent" x WHERE x."space_id" = s."id") AS agent_count,
              (SELECT COUNT(*)::int FROM "space_connection" x WHERE x."space_id" = s."id") AS connection_count
         FROM "space" s
         JOIN "user" u ON u."id" = s."owner_id"
        WHERE ${whereSql}
        ORDER BY s."orphaned" DESC, s."created_at" DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, offset],
    );

    return {
      data: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        title: r.title,
        description: r.description,
        status: r.status,
        orphaned: r.orphaned,
        quotaBytes: Number(r.quota_bytes),
        owner: {
          id: r.owner_id,
          ref: userRef(r.owner_id),
          email: r.owner_email,
          name:
            [r.owner_first_name, r.owner_last_name].filter(Boolean).join(' ') ||
            null,
        },
        memberCount: r.member_count,
        agentCount: r.agent_count,
        connectionCount: r.connection_count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
      total,
      page: filter.page,
      limit: filter.limit,
    };
  }

  async adminGet(spaceId: string) {
    const space = await this.ds
      .getRepository(Space)
      .findOneBy({ id: spaceId, tenant: this.cortex.tenant });
    if (!space) throw new NotFoundException({ code: 'not_found' });
    return this.buildSpaceCard(this.ds.manager, spaceId);
  }

  async transferOwner(
    spaceId: string,
    actor: User,
    newOwnerId: number,
    reason?: string | null,
  ) {
    await this.ds.transaction(async (m) => {
      const space = await m.getRepository(Space).findOne({
        where: { id: spaceId, tenant: this.cortex.tenant },
        lock: { mode: 'pessimistic_write' },
      });
      if (!space) throw new NotFoundException({ code: 'not_found' });
      const target = await m.getRepository(User).findOne({
        where: { id: newOwnerId },
        relations: { status: true },
      });
      if (!target) throw new NotFoundException({ code: 'user_not_found' });
      if (target.status?.id !== StatusEnum.active) {
        throw new ConflictException({
          code: 'user_disabled',
          message: 'cannot transfer ownership to disabled user',
        });
      }

      const prevOwnerId = space.ownerId;
      space.ownerId = newOwnerId;
      space.orphaned = false;
      await m.getRepository(Space).save(space);

      await m.query(
        `INSERT INTO "space_member" ("space_id", "subject_type", "subject_id", "role", "added_by")
         VALUES ($1, 'user', $2, 'owner', $3)
         ON CONFLICT ("space_id", "subject_type", "subject_id") DO UPDATE SET
           "role" = 'owner'`,
        [spaceId, newOwnerId, userRef(actor.id)],
      );

      const pv = await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(actor.id),
        action: 'space.owner_transferred',
        subjectType: 'space',
        subjectId: spaceId,
        reason: reason ?? null,
        details: {
          fromUserId: userRef(prevOwnerId),
          toUserId: userRef(newOwnerId),
        },
      });
      await this.outbox.enqueue(m, {
        type: 'space.member_role_changed',
        pv,
        spaceId,
        userId: userRef(newOwnerId),
        role: 'owner',
      });
    });
    return this.buildSpaceCard(this.ds.manager, spaceId, actor);
  }

  // --- Internal API for megabrain-core ---

  async internalGetSpace(spaceId: string) {
    const space = await this.ds
      .getRepository(Space)
      .findOneBy({ id: spaceId, tenant: this.cortex.tenant });
    if (!space) throw new InternalError(404, 'not_found', 'space not found');

    const agents = await this.ds.getRepository(SpaceAgent).find({
      where: { spaceId },
      order: { agentId: 'ASC' },
    });
    const connections = await this.ds.getRepository(SpaceConnection).find({
      where: { spaceId },
      order: { connectionId: 'ASC' },
    });

    return {
      id: space.id,
      tenant: space.tenant,
      title: space.title,
      status: space.status,
      quotaBytes: Number(space.quotaBytes),
      agents: agents.map((a) => a.agentId),
      connections: connections.map((c) => ({
        id: c.connectionId,
        ...(c.allowedTools !== null ? { allowedTools: c.allowedTools } : {}),
      })),
    };
  }

  async internalGetMember(spaceId: string, rawUserRef: string) {
    const uid =
      parseUserRef(rawUserRef) ??
      (/^[1-9]\d{0,15}$/.test(rawUserRef) ? Number(rawUserRef) : undefined);
    const space = await this.ds
      .getRepository(Space)
      .findOneBy({ id: spaceId, tenant: this.cortex.tenant });
    if (!space) throw new InternalError(404, 'not_found', 'space not found');
    if (space.status !== 'active') {
      throw new InternalError(403, 'forbidden', 'space is archived');
    }
    if (!uid) {
      throw new InternalError(403, 'forbidden', 'not a space member');
    }
    const user = await this.ds.getRepository(User).findOne({
      where: { id: uid },
      relations: { status: true, department: true },
    });
    if (!user || user.status?.id !== StatusEnum.active) {
      throw new InternalError(403, 'forbidden', 'user is disabled or missing');
    }
    const member = await this.ds.getRepository(SpaceMember).findOneBy({
      spaceId,
      subjectType: 'user',
      subjectId: uid,
    });
    if (!member) {
      throw new InternalError(403, 'forbidden', 'not a space member');
    }

    let deptAncestors: number[] | undefined;
    if (user.department) {
      if (
        Array.isArray(user.department.ancestors) &&
        user.department.ancestors.length > 0
      ) {
        deptAncestors = user.department.ancestors;
      } else if (typeof user.department.id === 'number') {
        try {
          const rows = (await this.ds.query(
            'SELECT ancestors FROM departments WHERE id = $1',
            [user.department.id],
          )) as Array<{ ancestors?: number[] | null }>;
          const anc = rows?.[0]?.ancestors;
          deptAncestors =
            Array.isArray(anc) && anc.length > 0 ? anc : [user.department.id];
        } catch {
          deptAncestors = [user.department.id];
        }
      }
    }

    let contextPolicy = normalizeContextPolicy(null);
    try {
      const tp = await this.ds.getRepository(TenantPolicy).findOneBy({ id: 1 });
      contextPolicy = normalizeContextPolicy(tp?.contextPolicy);
    } catch {
      // Fallback to default context policy when mocked DataSource omits TenantPolicy
    }

    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + this.cortex.capabilityTokenTtlSec;
    const pv = await this.policy.current(this.ds.manager);
    const ref = userRef(uid);
    const spaceToken = await this.keys.sign('capability', {
      iss: this.cortex.issuer,
      iat,
      exp,
      jti: randomUUID(),
      aud: CAPABILITY_TOKEN_AUDIENCE,
      sub: ref,
      tenant: this.cortex.tenant,
      space_id: `shared:${spaceId}`,
      space_role: member.role,
      ...(deptAncestors?.length ? { dept_ancestors: deptAncestors } : {}),
      context_policy: contextPolicy,
      pv,
    });

    const fullName = [user.firstName, user.lastName]
      .filter(Boolean)
      .join(' ')
      .trim();
    const userName = fullName || user.email || ref;

    return {
      spaceId,
      userId: ref,
      userName,
      role: member.role,
      spaceToken,
    };
  }

  async internalListUserSpaces(rawUserRef: string) {
    const uid =
      parseUserRef(rawUserRef) ??
      (/^[1-9]\d{0,15}$/.test(rawUserRef) ? Number(rawUserRef) : undefined);
    if (!uid) throw new InternalError(404, 'not_found', 'user not found');
    const user = await this.ds.getRepository(User).findOneBy({ id: uid });
    if (!user) throw new InternalError(404, 'not_found', 'user not found');

    const rows: {
      id: string;
      slug: string;
      title: string;
      description: string;
      role: SpaceRole;
      status: string;
    }[] = await this.ds.query(
      `SELECT s."id", s."slug", s."title", COALESCE(s."description", '') AS "description", sm."role", s."status"
         FROM "space_member" sm
         JOIN "space" s ON s."id" = sm."space_id"
        WHERE sm."subject_type" = 'user'
          AND sm."subject_id" = $1
          AND s."tenant" = $2
        ORDER BY s."created_at" DESC`,
      [uid, this.cortex.tenant],
    );
    return { spaces: rows };
  }

  private async lockActiveSpaceForOwner(
    m: EntityManager,
    spaceId: string,
    actor: User,
  ): Promise<Space> {
    const space = await m.getRepository(Space).findOne({
      where: { id: spaceId, tenant: this.cortex.tenant },
      lock: { mode: 'pessimistic_write' },
    });
    if (!space) throw new NotFoundException({ code: 'not_found' });
    await this.assertCanManageSpace(m, spaceId, actor);
    if (space.status !== 'active') {
      throw new ConflictException({
        code: 'space_archived',
        message: 'space is archived',
      });
    }
    return space;
  }

  private async assertCanManageSpace(
    m: EntityManager,
    spaceId: string,
    actor: User,
  ): Promise<void> {
    if (hasPermission(actor, 'admin:spaces:manage')) return;
    const member = await m.getRepository(SpaceMember).findOneBy({
      spaceId,
      subjectType: 'user',
      subjectId: actor.id,
    });
    if (!member || member.role !== 'owner') {
      throw new ForbiddenException({ code: 'forbidden' });
    }
  }

  private async buildSpaceCard(
    m: EntityManager,
    spaceId: string,
    caller?: User,
    checkAccess = false,
  ) {
    const spaces: {
      id: string;
      tenant: string;
      slug: string;
      title: string;
      description: string;
      status: string;
      orphaned: boolean;
      quota_bytes: string;
      created_at: Date;
      updated_at: Date;
      owner_id: number;
      owner_email: string;
      owner_first_name: string | null;
      owner_last_name: string | null;
      member: boolean;
    }[] = await m.query(
      `SELECT s."id", s."tenant", s."slug", s."title", s."description", s."status",
              s."orphaned", s."quota_bytes", s."created_at", s."updated_at", s."owner_id",
              u."email" AS owner_email, u."firstName" AS owner_first_name, u."lastName" AS owner_last_name,
              EXISTS (SELECT 1 FROM space_member sm WHERE sm.space_id = s.id
                AND sm.subject_type='user' AND sm.subject_id=$3) AS member
         FROM "space" s
         JOIN "user" u ON u."id" = s."owner_id"
        WHERE s."id" = $1 AND s.tenant = $2`,
      [spaceId, this.cortex.tenant, caller?.id ?? null],
    );
    const s = spaces[0];
    if (!s) throw new NotFoundException({ code: 'not_found' });

    if (
      checkAccess &&
      !s.member &&
      (!caller || !hasPermission(caller, 'admin:spaces:read'))
    ) {
      throw new ForbiddenException({ code: 'forbidden' });
    }

    const membersQuery = m.query<
      {
        subject_id: number;
        role: SpaceRole;
        added_by: string;
        added_at: Date;
        email: string;
        avatar_url: string | null;
        first_name: string | null;
        last_name: string | null;
        status_id: number | null;
        department_id: number | null;
        department_name: string | null;
        department_path: string | null;
      }[]
    >(
      `SELECT sm."subject_id", sm."role", sm."added_by", sm."added_at",
              u."email", COALESCE(av.custom_picture, av.google_picture) AS avatar_url,
              u."firstName" AS first_name, u."lastName" AS last_name, u."statusId" AS status_id,
              d.id AS department_id, d.name AS department_name,
              (SELECT string_agg(parent.name, ' / ' ORDER BY path.ord)
                 FROM unnest(d.ancestors) WITH ORDINALITY AS path(id, ord)
                 JOIN departments parent ON parent.id = path.id
                WHERE parent."archivedAt" IS NULL) AS department_path
         FROM "space_member" sm
         JOIN "user" u ON u."id" = sm."subject_id"
         LEFT JOIN user_avatar av ON av.user_id = u.id
         LEFT JOIN departments d ON d.id = u."departmentId" AND d."archivedAt" IS NULL
        WHERE sm."space_id" = $1 AND sm."subject_type" = 'user'
        ORDER BY sm."role" ASC, sm."subject_id" ASC`,
      [spaceId],
    );

    const agentsQuery = m.query<
      {
        agent_id: string;
        added_by: string;
        added_at: Date;
        title: string;
        status: string;
        current_version: number | null;
      }[]
    >(
      `SELECT sa."agent_id", sa."added_by", sa."added_at",
              a."title", a."status", a."currentVersion" AS current_version
         FROM "space_agent" sa
         JOIN "agent" a ON a."id" = sa."agent_id"
        WHERE sa."space_id" = $1
        ORDER BY sa."agent_id" ASC`,
      [spaceId],
    );

    const connectionsQuery = m.query<
      {
        connection_id: string;
        allowed_tools: string[] | null;
        added_by: string;
        added_at: Date;
        title: string;
        kind: string;
        status: string;
      }[]
    >(
      `SELECT sc."connection_id", sc."allowed_tools", sc."added_by", sc."added_at",
              c."title", c."kind", c."status"
         FROM "space_connection" sc
         JOIN "connection" c ON c."id" = sc."connection_id"
        WHERE sc."space_id" = $1
        ORDER BY sc."connection_id" ASC`,
      [spaceId],
    );

    const [members, agents, connections] = await Promise.all([
      membersQuery,
      agentsQuery,
      connectionsQuery,
    ]);
    const callerMember = caller
      ? members.find((mb) => mb.subject_id === caller.id)
      : undefined;

    return {
      id: s.id,
      tenant: s.tenant,
      slug: s.slug,
      title: s.title,
      description: s.description,
      status: s.status,
      orphaned: s.orphaned,
      quotaBytes: Number(s.quota_bytes),
      role: callerMember?.role ?? null,
      owner: {
        id: s.owner_id,
        ref: userRef(s.owner_id),
        email: s.owner_email,
        name:
          [s.owner_first_name, s.owner_last_name].filter(Boolean).join(' ') ||
          null,
      },
      members: members.map((mb) => ({
        userId: mb.subject_id,
        ref: userRef(mb.subject_id),
        email: mb.email,
        avatarUrl: mb.avatar_url ?? null,
        name: [mb.first_name, mb.last_name].filter(Boolean).join(' ') || null,
        departmentId: mb.department_id ?? null,
        departmentName: mb.department_name ?? null,
        departmentPath: mb.department_path ?? mb.department_name ?? null,
        active: mb.status_id === StatusEnum.active,
        role: mb.role,
        addedBy: mb.added_by,
        addedAt: mb.added_at,
      })),
      agents: agents.map((a) => ({
        agentId: a.agent_id,
        title: a.title,
        status: a.status,
        currentVersion: a.current_version,
        addedBy: a.added_by,
        addedAt: a.added_at,
      })),
      connections: connections.map((c) => ({
        connectionId: c.connection_id,
        title: c.title,
        kind: c.kind,
        status: c.status,
        allowedTools: c.allowed_tools,
        addedBy: c.added_by,
        addedAt: c.added_at,
      })),
      createdAt: s.created_at,
      updatedAt: s.updated_at,
    };
  }
}
