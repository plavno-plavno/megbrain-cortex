import { DEFAULT_LANGUAGE, isLanguage } from '@modules/profile/language';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DataSource, In } from 'typeorm';
import { Permission } from '@utils/decorators/permission.decorator';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import { UsersService } from '@usersModule/users.service';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { AuthzService } from '@modules/authz/authz.service';
import { Device } from '@modules/devices/device.entity';
import { deviceView } from '@modules/devices/devices.service';
import { Agent, AgentVersion } from '@modules/agents/agent.entity';
import { AgentsService } from '@modules/agents/agents.service';
import { ToolsService } from '@modules/tools/tools.service';
import { RoleAccessController } from './role-access.controller';
import { Connection } from '@modules/connections/connection.entity';
import { ProvisioningService } from '@modules/provisioning/provisioning.service';
import {
  escapeLikePattern,
  ListQuery,
  paginate,
  parseSqlPagination,
} from './list-query';
import {
  effectiveRoleNames,
  effectiveRolesWithOrigin,
} from '@departmentsModule/effective-roles';
import { DepartmentsAdminService } from '@departmentsModule/departments-admin.service';
import { UserScopeService } from '@departmentsModule/user-scope.service';
import { parseBigIntNullable } from '@modules/quotas/quota-calc';

const userRow = (u: User) => ({
  id: u.id,
  ref: userRef(u.id),
  email: u.email,
  name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
  status:
    u.status?.id === StatusEnum.active
      ? ('active' as const)
      : ('disabled' as const),
  roles: (u.roles ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
  })),
  department: u.department
    ? { id: u.department.id, name: u.department.name }
    : null,
  directorySource: u.directorySource ?? null,
  createdAt: u.createdAt,
});

/** What the current console user can see and do (task 11.3): the menu is built from route permissions. */
@ApiBearerAuth()
@ApiTags('Console')
@Controller({ path: 'me/access', version: '1' })
export class MyAccessController {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  @Get()
  async access(@Request() req: { user: User }) {
    const rows: { description: string }[] = await this.ds.query(
      `SELECT DISTINCT p.description FROM effective_user_role ur
         JOIN role_permission rp ON rp."roleId" = ur."roleId"
         JOIN permission p ON p.id = rp."permissionId"
        WHERE ur."userId" = $1 AND p.description LIKE 'admin:%'
        ORDER BY p.description`,
      [req.user.id],
    );
    const u = await this.ds.getRepository(User).findOneOrFail({
      where: { id: req.user.id },
    });
    return {
      user: {
        id: userRef(u.id),
        email: u.email,
        name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
        language: isLanguage(u.language) ? u.language : DEFAULT_LANGUAGE,
      },
      roles: await effectiveRoleNames(this.ds.manager, u.id),
      permissions: rows.map((r) => r.description),
    };
  }
}

/** Lists and detail cards for the admin console (tasks 11.4–11.9): `{data,total,page,limit}`. */
@ApiBearerAuth()
@ApiTags('Console')
@Controller({ path: 'admin', version: '1' })
export class ConsoleController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly users: UsersService,
    private readonly authz: AuthzService,
    private readonly agents: AgentsService,
    private readonly tools: ToolsService,
    private readonly provisioning: ProvisioningService,
    private readonly departments: DepartmentsAdminService,
    private readonly userScope: UserScopeService,
  ) {}

  @Get('users')
  @Permission({
    name: 'admin:users:read',
    description: 'View users',
    resource: 'admin',
  })
  async userList(@Query() q: ListQuery, @Request() req: { user: User }) {
    const p = parseSqlPagination(q, {
      sortable: {
        email: 'u."email"',
        createdAt: 'u."createdAt"',
        name: `COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u."firstName", u."lastName")), ''), u."email")`,
      },
      defaultSort: 'email',
    });
    const scope = await this.userScope.resolveScope(req.user);
    if (scope.kind === 'departments' && scope.departmentIds.length === 0) {
      return { data: [], total: 0, page: p.page, limit: p.limit };
    }

    const where: string[] = ['u."deletedAt" IS NULL'];
    const params: unknown[] = [];
    const bind = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (scope.kind === 'departments') {
      where.push(`u."departmentId" = ANY(${bind(scope.departmentIds)}::int[])`);
    }

    if (p.search) {
      const pattern = bind(`%${escapeLikePattern(p.search)}%`);
      where.push(
        `(u."email" ILIKE ${pattern} ESCAPE '\\' OR CONCAT_WS(' ', u."firstName", u."lastName") ILIKE ${pattern} ESCAPE '\\' OR ('user:' || u."id"::text) ILIKE ${pattern} ESCAPE '\\' OR COALESCE(d."name", '') ILIKE ${pattern} ESCAPE '\\')`,
      );
    }

    if (q.status) {
      if (q.status === 'active') {
        where.push(`u."statusId" = ${bind(StatusEnum.active)}`);
      } else if (q.status === 'disabled') {
        where.push(
          `(u."statusId" IS NULL OR u."statusId" <> ${bind(StatusEnum.active)})`,
        );
      } else {
        return { data: [], total: 0, page: p.page, limit: p.limit };
      }
    }

    if (q.role) {
      const roleParam = bind(q.role);
      where.push(
        `EXISTS (SELECT 1 FROM effective_user_role eur JOIN "role" r ON r."id" = eur."roleId" WHERE eur."userId" = u."id" AND r."name" = ${roleParam})`,
      );
    }

    if (q.department) {
      if (q.department === 'none') {
        where.push('u."departmentId" IS NULL');
      } else {
        const deptId = Number(q.department);
        if (!Number.isInteger(deptId)) {
          return { data: [], total: 0, page: p.page, limit: p.limit };
        }
        const deptParam = bind(deptId);
        if (q.nested === 'false') {
          where.push(`u."departmentId" = ${deptParam}`);
        } else {
          where.push(`${deptParam} = ANY(d."ancestors")`);
        }
      }
    }

    const whereSql = where.join(' AND ');
    const countRows: { total: number }[] = await this.ds.query(
      `SELECT COUNT(*)::int AS total
         FROM "user" u
         LEFT JOIN "departments" d ON d."id" = u."departmentId"
        WHERE ${whereSql}`,
      params,
    );
    const total = Number(countRows[0]?.total ?? 0);
    if (total === 0 || p.offset >= total) {
      return { data: [], total, page: p.page, limit: p.limit };
    }

    const pageParams = [...params, p.limit, p.offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    const rows: {
      id: number;
      email: string;
      firstName: string | null;
      lastName: string | null;
      statusId: number | null;
      departmentId: number | null;
      departmentName: string | null;
      directorySource: string | null;
      createdAt: Date | string;
    }[] = await this.ds.query(
      `SELECT u."id", u."email", u."firstName", u."lastName", u."statusId",
              u."departmentId", d."name" AS "departmentName",
              u."directorySource", u."createdAt"
         FROM "user" u
         LEFT JOIN "departments" d ON d."id" = u."departmentId"
        WHERE ${whereSql}
        ORDER BY ${p.sortColumn} ${p.sortDir}, u."id" ASC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      pageParams,
    );

    const userIds = rows.map((r) => Number(r.id));
    const rolesByUser = new Map<
      number,
      { id: number; name: string; description: string }[]
    >();
    if (userIds.length > 0) {
      const roleRows: {
        userId: number;
        id: number;
        name: string;
        description: string;
      }[] = await this.ds.query(
        `SELECT ur."userId", r."id", r."name", r."description"
           FROM "user_role" ur
           JOIN "role" r ON r."id" = ur."roleId"
          WHERE ur."userId" = ANY($1::int[])
          ORDER BY r."id" ASC`,
        [userIds],
      );
      for (const rr of roleRows) {
        const uid = Number(rr.userId);
        const list = rolesByUser.get(uid) ?? [];
        list.push({
          id: Number(rr.id),
          name: rr.name,
          description: rr.description,
        });
        rolesByUser.set(uid, list);
      }
    }

    return {
      data: rows.map((u) => {
        const id = Number(u.id);
        return {
          id,
          ref: userRef(id),
          email: u.email,
          name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
          status:
            u.statusId === StatusEnum.active
              ? ('active' as const)
              : ('disabled' as const),
          roles: rolesByUser.get(id) ?? [],
          department:
            u.departmentId !== null && u.departmentId !== undefined
              ? { id: Number(u.departmentId), name: u.departmentName ?? '' }
              : null,
          directorySource: u.directorySource ?? null,
          createdAt:
            u.createdAt instanceof Date ? u.createdAt : new Date(u.createdAt),
        };
      }),
      total,
      page: p.page,
      limit: p.limit,
    };
  }

  @Get('users/:id')
  @Permission({
    name: 'admin:users:read-one',
    description: 'View one user',
    resource: 'admin',
  })
  async userCard(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
  ) {
    await this.userScope.assertUserInScope(req.user, id);
    return this.buildUserCard(id);
  }

  private async buildUserCard(id: number) {
    const u = await this.ds.getRepository(User).findOne({
      where: { id },
      relations: { roles: true, status: true, department: true },
    });
    if (!u) throw new NotFoundException({ code: 'not_found' });
    const devices = await this.ds.getRepository(Device).find({
      where: { user: { id } },
      relations: { user: true },
      order: { registeredAt: 'DESC' },
    });
    // Roles with source: "direct" or "from department {path}" (org-structure, "Role provenance").
    const roles = await effectiveRolesWithOrigin(this.ds.manager, id);
    const paths = new Map<number, string>();
    for (const s of roles.flatMap((r) => r.sources))
      if (s.departmentId !== null && !paths.has(s.departmentId))
        paths.set(
          s.departmentId,
          (await this.departments.path(s.departmentId))
            .map((p) => p.name)
            .join(' / '),
        );
    return {
      ...userRow(u),
      departmentPath: u.department
        ? await this.departments.path(u.department.id)
        : [],
      effectiveRoles: roles.map((r) => ({
        ...r,
        sources: r.sources.map((s) => ({
          ...s,
          department:
            s.departmentId === null ? null : paths.get(s.departmentId)!,
        })),
      })),
      disabledByDirectory: u.disabledByDirectory,
      devices: devices.map(deviceView),
      provisioning: await this.provisioning.status(id),
    };
  }

  /** Assign and revoke roles via UsersService: increments policy version and emits `user.roles_changed`. */
  @Put('users/:id/roles')
  @Permission({
    name: 'admin:users:update',
    description: 'Update users',
    resource: 'admin',
  })
  async setRoles(
    @Param('id', ParseIntPipe) id: number,
    @Body() b: { roleIds?: unknown },
  ) {
    const ids = Array.isArray(b?.roleIds)
      ? b.roleIds.filter((x): x is number => Number.isInteger(x))
      : null;
    if (!ids)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'roleIds: number[]',
      });
    const roles = await this.ds
      .getRepository(RoleEntity)
      .findBy({ id: In(ids) });
    if (roles.length !== new Set(ids).size)
      throw new UnprocessableEntityException({
        code: 'unknown_role',
        message: 'unknown role id',
      });
    await this.users.update(id, { roles });
    return this.buildUserCard(id);
  }

  /** Move user to a department (`departmentId: null` removes department assignment). */
  @Put('users/:id/department')
  @Permission({
    name: 'admin:users:update',
    description: 'Update users',
    resource: 'admin',
  })
  async setDepartment(
    @Param('id', ParseIntPipe) id: number,
    @Body() b: { departmentId?: unknown },
    @Request() req: { user: User },
  ) {
    if (b?.departmentId === undefined)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'departmentId: number | null',
      });
    await this.departments.moveUser(id, b.departmentId, req.user.id);
    return this.buildUserCard(id);
  }

  @Get('roles')
  @Permission({
    name: 'admin:roles:list',
    description: 'List roles',
    resource: 'admin',
  })
  async roleList(@Query() q: ListQuery) {
    const roles = await this.ds.getRepository(RoleEntity).find();
    const roleIds = roles.map((r) => r.id);
    const [counts, grantsByRole, consoleByRole] = await Promise.all([
      this.ds.query<{ roleId: number; n: number }[]>(
        `SELECT "roleId", COUNT(DISTINCT "userId")::int AS n FROM effective_user_role GROUP BY "roleId"`,
      ),
      this.authz.permissionsByRoles(roleIds),
      RoleAccessController.consoleByRoles(this.ds, roleIds),
    ]);
    const countByRole = new Map<number, number>(
      counts.map((c) => [Number(c.roleId), Number(c.n)]),
    );
    const rows = roles.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      allowRoots: r.allowRoots,
      allowWrite: r.allowWrite,
      uploadFileTypes: r.uploadFileTypes,
      limits: {
        maxSteps: r.maxSteps,
        maxTokens: r.maxTokens,
        maxRunSeconds: r.maxRunSeconds,
        sessionQuotaUnits: parseBigIntNullable(r.sessionQuotaUnits),
        weeklyQuotaUnits: parseBigIntNullable(r.weeklyQuotaUnits),
      },
      grants: grantsByRole.get(r.id) ?? [],
      console: consoleByRole.get(r.id) ?? [],
      users: countByRole.get(r.id) ?? 0,
    }));
    return paginate(rows, q, {
      search: (r) => [r.name, r.description],
      sortable: { name: (r) => r.name, users: (r) => r.users },
      defaultSort: 'name',
    });
  }

  @Get('devices')
  @Permission({
    name: 'admin:devices:read',
    description: 'View devices of users',
    resource: 'admin',
  })
  async deviceList(@Query() q: ListQuery) {
    const p = parseSqlPagination(q, {
      sortable: {
        lastSeenAt: 'd."lastSeenAt"',
        registeredAt: 'd."registeredAt"',
        owner: 'u."email"',
        name: 'd."name"',
      },
      defaultSort: '-lastSeenAt',
    });

    const where: string[] = [];
    const params: unknown[] = [];
    const bind = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (p.search) {
      const pattern = bind(`%${escapeLikePattern(p.search)}%`);
      where.push(
        `(d."name" ILIKE ${pattern} ESCAPE '\\' OR u."email" ILIKE ${pattern} ESCAPE '\\' OR d."deviceId" ILIKE ${pattern} ESCAPE '\\' OR d."platform" ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    if (q.status) {
      where.push(`d."status" = ${bind(q.status)}`);
    }
    if (q.userId) {
      const uid = parseUserRef(q.userId);
      if (uid === undefined) {
        return { data: [], total: 0, page: p.page, limit: p.limit };
      }
      where.push(`d."userId" = ${bind(uid)}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const countRows: { total: number }[] = await this.ds.query(
      `SELECT COUNT(*)::int AS total
         FROM "device" d
         INNER JOIN "user" u ON u."id" = d."userId"
        ${whereSql}`,
      params,
    );
    const total = Number(countRows[0]?.total ?? 0);
    if (total === 0 || p.offset >= total) {
      return { data: [], total, page: p.page, limit: p.limit };
    }

    const pageParams = [...params, p.limit, p.offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    const rows: {
      deviceId: string;
      userId: number;
      ownerEmail: string;
      name: string;
      platform: string;
      status: Device['status'];
      registeredAt: Date | string;
      lastSeenAt: Date | string | null;
      revokedAt: Date | string | null;
      revokedBy: string | null;
    }[] = await this.ds.query(
      `SELECT d."deviceId", d."userId", u."email" AS "ownerEmail",
              d."name", d."platform", d."status",
              d."registeredAt", d."lastSeenAt", d."revokedAt", d."revokedBy"
         FROM "device" d
         INNER JOIN "user" u ON u."id" = d."userId"
        ${whereSql}
        ORDER BY ${p.sortColumn} ${p.sortDir} NULLS LAST, d."id" ASC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      pageParams,
    );

    const toIso = (v: Date | string | null) =>
      v ? (v instanceof Date ? v : new Date(v)).toISOString() : null;

    return {
      data: rows.map((d) => ({
        deviceId: d.deviceId,
        userId: userRef(Number(d.userId)),
        name: d.name,
        platform: d.platform,
        status: d.status,
        registeredAt: toIso(d.registeredAt)!,
        lastSeenAt: toIso(d.lastSeenAt),
        revokedAt: toIso(d.revokedAt),
        revokedBy: d.revokedBy ?? null,
        owner: d.ownerEmail,
      })),
      total,
      page: p.page,
      limit: p.limit,
    };
  }

  @Get('agents')
  @Permission({
    name: 'admin:agents:read',
    description: 'View agents catalog',
    resource: 'admin',
  })
  async agentList(@Query() q: ListQuery) {
    const p = parseSqlPagination(q, {
      sortable: {
        id: 'a."id"',
        title: 'a."title"',
        createdAt: 'a."createdAt"',
      },
      defaultSort: 'id',
    });

    const where: string[] = [];
    const params: unknown[] = [];
    const bind = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (p.search) {
      const pattern = bind(`%${escapeLikePattern(p.search)}%`);
      where.push(
        `(a."id" ILIKE ${pattern} ESCAPE '\\' OR a."title" ILIKE ${pattern} ESCAPE '\\' OR COALESCE(u."email", 'platform') ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    if (q.status) {
      where.push(`a."status" = ${bind(q.status)}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const countRows: { total: number }[] = await this.ds.query(
      `SELECT COUNT(*)::int AS total
         FROM "agent" a
         LEFT JOIN "user" u ON u."id" = a."ownerId"
        ${whereSql}`,
      params,
    );
    const total = Number(countRows[0]?.total ?? 0);
    if (total === 0 || p.offset >= total) {
      return { data: [], total, page: p.page, limit: p.limit };
    }

    const pageParams = [...params, p.limit, p.offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    const rows: {
      id: string;
      title: string;
      description: string;
      ownerEmail: string | null;
      origin: Agent['origin'];
      kind: Agent['kind'];
      source: Agent['source'];
      status: Agent['status'];
      currentVersion: number | null;
      createdAt: Date | string;
    }[] = await this.ds.query(
      `SELECT a."id", a."title", a."description", u."email" AS "ownerEmail",
              a."origin", a."kind", a."source", a."status",
              a."currentVersion", a."createdAt"
         FROM "agent" a
         LEFT JOIN "user" u ON u."id" = a."ownerId"
        ${whereSql}
        ORDER BY ${p.sortColumn} ${p.sortDir}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      pageParams,
    );

    const agentIds = rows.map((r) => r.id);
    const versionMap = new Map<string, number>();
    if (agentIds.length > 0) {
      const vRows: { agentId: string; n: number }[] = await this.ds.query(
        `SELECT "agentId", COUNT(*)::int AS n
           FROM "agent_version"
          WHERE "agentId" = ANY($1::varchar[])
          GROUP BY "agentId"`,
        [agentIds],
      );
      for (const v of vRows) versionMap.set(v.agentId, Number(v.n));
    }

    return {
      data: rows.map((a) => ({
        id: a.id,
        title: a.title,
        description: a.description,
        owner: a.ownerEmail ?? 'platform',
        origin: a.origin,
        kind: a.kind,
        source: a.source,
        status: a.status,
        currentVersion: a.currentVersion,
        versions: versionMap.get(a.id) ?? 0,
        createdAt:
          a.createdAt instanceof Date ? a.createdAt : new Date(a.createdAt),
      })),
      total,
      page: p.page,
      limit: p.limit,
    };
  }

  @Get('agents/:agentId/versions')
  @Permission({
    name: 'admin:agents:read',
    description: 'View agents catalog',
    resource: 'admin',
  })
  async agentVersions(@Param('agentId') agentId: string) {
    const rows = await this.ds.getRepository(AgentVersion).find({
      where: { agent: { id: agentId } },
      order: { version: 'DESC' },
    });
    return rows.map((v) => ({
      version: v.version,
      uploadedBy: v.uploadedBy,
      createdAt: v.createdAt,
      spec: JSON.parse(v.spec) as unknown,
    }));
  }

  /** Dry-run spec validation without saving: returns field-level errors for the upload form. */
  @Post('agents/validate')
  @HttpCode(200)
  @Permission({
    name: 'admin:agents:upload',
    description: 'Upload agent versions',
    resource: 'admin',
  })
  async validate(
    @Body() b: { spec?: unknown },
    @Request() req: { user: User },
  ) {
    const r = await this.agents.validate(b?.spec, req.user.id);
    return { valid: !!r.spec && r.errors.length === 0, errors: r.errors };
  }

  @Get('tools')
  @Permission({
    name: 'admin:tools:read',
    description: 'View built-in tools registry',
    resource: 'admin',
  })
  async toolList(@Query() q: ListQuery) {
    const rows = (await this.tools.list()).map((t) => ({
      ...t,
      key: `${t.name}@${t.version}`,
    }));
    return paginate(rows, q, {
      search: (r) => [r.name, r.description],
      filters: {
        queue: (r, v) => r.queue === v,
        admitted: (r, v) => (v === 'true') === (r.riskClass !== null),
      },
      sortable: {
        name: (r) => r.key,
        registeredAt: (r) => r.registeredAt.getTime(),
      },
      defaultSort: 'name',
    });
  }

  @Get('connections')
  @Permission({
    name: 'admin:connections:read',
    description: 'View MCP connections and their tools',
    resource: 'admin',
  })
  async connectionList(@Query() q: ListQuery) {
    const p = parseSqlPagination(q, {
      sortable: { id: 'c."id"', title: 'c."title"' },
      defaultSort: 'id',
    });

    const where: string[] = [];
    const params: unknown[] = [];
    const bind = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (p.search) {
      const pattern = bind(`%${escapeLikePattern(p.search)}%`);
      where.push(
        `(c."id" ILIKE ${pattern} ESCAPE '\\' OR c."title" ILIKE ${pattern} ESCAPE '\\' OR c."url" ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    if (q.status) {
      where.push(`c."status" = ${bind(q.status)}`);
    }
    if (q.kind) {
      where.push(`c."kind" = ${bind(q.kind)}`);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const countRows: { total: number }[] = await this.ds.query(
      `SELECT COUNT(*)::int AS total FROM "connection" c ${whereSql}`,
      params,
    );
    const total = Number(countRows[0]?.total ?? 0);
    if (total === 0 || p.offset >= total) {
      return { data: [], total, page: p.page, limit: p.limit };
    }

    const pageParams = [...params, p.limit, p.offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    const pageOrderCol = p.sortColumn.replace(/^c\./, 'pc.');
    const rows: {
      id: string;
      title: string;
      url: string;
      transport: Connection['transport'];
      kind: Connection['kind'];
      engine: Connection['engine'];
      authMode: Connection['authMode'];
      secretRef: string | null;
      status: Connection['status'];
      tools: number;
      pendingTools: number;
      toolsRefreshedAt: Date | string | null;
      lastError: string | null;
    }[] = await this.ds.query(
      `WITH page_conns AS (
         SELECT c."id", c."title", c."url", c."transport", c."kind", c."engine",
                c."authMode", c."secretRef", c."status", c."toolsRefreshedAt", c."lastError"
           FROM "connection" c
          ${whereSql}
          ORDER BY ${p.sortColumn} ${p.sortDir}
          LIMIT $${limitIdx} OFFSET $${offsetIdx}
       )
       SELECT pc.*,
              COALESCE(t.tools, 0)::int AS tools,
              COALESCE(t."pendingTools", 0)::int AS "pendingTools"
         FROM page_conns pc
         LEFT JOIN (
           SELECT "connectionId",
                  COUNT(*) FILTER (WHERE NOT "missing")::int AS tools,
                  COUNT(*) FILTER (WHERE NOT "missing" AND "riskClass" IS NULL)::int AS "pendingTools"
             FROM "connection_tool"
            WHERE "connectionId" IN (SELECT "id" FROM page_conns)
            GROUP BY "connectionId"
         ) t ON t."connectionId" = pc."id"
        ORDER BY ${pageOrderCol} ${p.sortDir}`,
      pageParams,
    );

    return {
      data: rows.map((c) => ({
        id: c.id,
        title: c.title,
        url: c.url,
        transport: c.transport,
        kind: c.kind,
        engine: c.engine,
        auth:
          c.authMode === 'service_account'
            ? { mode: c.authMode, secretRef: c.secretRef }
            : { mode: c.authMode },
        status: c.status,
        tools: Number(c.tools ?? 0),
        pendingTools: Number(c.pendingTools ?? 0),
        toolsRefreshedAt: c.toolsRefreshedAt
          ? c.toolsRefreshedAt instanceof Date
            ? c.toolsRefreshedAt
            : new Date(c.toolsRefreshedAt)
          : null,
        lastError: c.lastError,
      })),
      total,
      page: p.page,
      limit: p.limit,
    };
  }
}
