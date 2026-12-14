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
import { userRef } from '@utils/ids/external-id';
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
import {
  Connection,
  ConnectionTool,
} from '@modules/connections/connection.entity';
import { ProvisioningService } from '@modules/provisioning/provisioning.service';
import { ListQuery, paginate } from './list-query';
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
    const scope = await this.userScope.resolveScope(req.user);
    const allowedDepartments =
      scope.kind === 'departments' ? new Set(scope.departmentIds) : null;
    const all = await this.ds
      .getRepository(User)
      .find({ relations: { roles: true, status: true } });
    // Role filter uses effective roles: department-inherited roles count too (org-structure).
    const effective = new Map<number, string[]>(
      (
        (await this.ds.query(
          `SELECT e."userId", array_agg(DISTINCT r.name) AS names
             FROM effective_user_role e JOIN role r ON r.id = e."roleId" GROUP BY e."userId"`,
        )) as { userId: number; names: string[] }[]
      ).map((x) => [x.userId, x.names]),
    );
    // Department filter includes nested departments unless `nested=false` is passed.
    const inDepartment = await this.usersInDepartment(q.department, q.nested);
    const visible =
      allowedDepartments === null
        ? all
        : all.filter(
            (u) => !!u.department && allowedDepartments.has(u.department.id),
          );
    return paginate(visible.map(userRow), q, {
      search: (r) => [r.email, r.name, r.ref, r.department?.name],
      filters: {
        role: (r, v) => effective.get(r.id)?.includes(v) ?? false,
        department: (r) => inDepartment?.has(r.id) ?? true,
        status: (r, v) => r.status === v,
      },
      sortable: {
        email: (r) => r.email,
        createdAt: (r) => r.createdAt.getTime(),
        name: (r) => r.name,
      },
      defaultSort: 'email',
    });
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
    const u = await this.ds
      .getRepository(User)
      .findOne({ where: { id }, relations: { roles: true, status: true } });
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

  private async usersInDepartment(
    department: string | undefined,
    nested: string | undefined,
  ): Promise<Set<number> | null> {
    if (!department) return null;
    if (department === 'none') {
      const rows: { id: number }[] = await this.ds.query(
        'SELECT id FROM "user" WHERE "departmentId" IS NULL',
      );
      return new Set(rows.map((r) => r.id));
    }
    const id = Number(department);
    if (!Number.isInteger(id)) return new Set();
    const rows: { id: number }[] =
      nested === 'false'
        ? await this.ds.query(
            'SELECT id FROM "user" WHERE "departmentId" = $1',
            [id],
          )
        : await this.ds.query(
            `SELECT u.id FROM "user" u JOIN departments c ON c.id = u."departmentId" WHERE $1 = ANY(c.ancestors)`,
            [id],
          );
    return new Set(rows.map((r) => r.id));
  }

  @Get('roles')
  @Permission({
    name: 'admin:roles:list',
    description: 'List roles',
    resource: 'admin',
  })
  async roleList(@Query() q: ListQuery) {
    const roles = await this.ds.getRepository(RoleEntity).find();
    const counts: { roleId: number; n: number }[] = await this.ds.query(
      `SELECT "roleId", COUNT(DISTINCT "userId")::int AS n FROM effective_user_role GROUP BY "roleId"`,
    );
    const rows = await Promise.all(
      roles.map(async (r) => ({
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
        grants: await this.authz.permissionsOfRole(r.id),
        console: await RoleAccessController.consoleOf(this.ds, r.id),
        users: counts.find((c) => c.roleId === r.id)?.n ?? 0,
      })),
    );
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
    const all = await this.ds
      .getRepository(Device)
      .find({ relations: { user: true } });
    const rows = all.map((d) => ({ ...deviceView(d), owner: d.user.email }));
    return paginate(rows, q, {
      search: (r) => [r.name, r.owner, r.deviceId, r.platform],
      filters: {
        status: (r, v) => r.status === v,
        userId: (r, v) => r.userId === v,
      },
      sortable: {
        lastSeenAt: (r) => r.lastSeenAt,
        registeredAt: (r) => r.registeredAt,
        owner: (r) => r.owner,
        name: (r) => r.name,
      },
      defaultSort: '-lastSeenAt',
    });
  }

  @Get('agents')
  @Permission({
    name: 'admin:agents:read',
    description: 'View agents catalog',
    resource: 'admin',
  })
  async agentList(@Query() q: ListQuery) {
    const all = await this.ds
      .getRepository(Agent)
      .find({ relations: { owner: true } });
    const versions: { agentId: string; n: number }[] = await this.ds.query(
      `SELECT "agentId", COUNT(*)::int AS n FROM agent_version GROUP BY "agentId"`,
    );
    const rows = all.map((a) => ({
      id: a.id,
      title: a.title,
      description: a.description,
      owner: a.owner ? a.owner.email : 'platform',
      origin: a.origin,
      kind: a.kind,
      source: a.source,
      status: a.status,
      currentVersion: a.currentVersion,
      versions: versions.find((v) => v.agentId === a.id)?.n ?? 0,
      createdAt: a.createdAt,
    }));
    return paginate(rows, q, {
      search: (r) => [r.id, r.title, r.owner],
      filters: { status: (r, v) => r.status === v },
      sortable: {
        id: (r) => r.id,
        title: (r) => r.title,
        createdAt: (r) => r.createdAt.getTime(),
      },
      defaultSort: 'id',
    });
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
    const all = await this.ds.getRepository(Connection).find();
    const tools = await this.ds
      .getRepository(ConnectionTool)
      .find({ relations: { connection: true } });
    const rows = all.map((c) => {
      const own = tools.filter((t) => t.connection.id === c.id && !t.missing);
      return {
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
        tools: own.length,
        pendingTools: own.filter((t) => !t.riskClass).length,
        toolsRefreshedAt: c.toolsRefreshedAt,
        lastError: c.lastError,
      };
    });
    return paginate(rows, q, {
      search: (r) => [r.id, r.title, r.url],
      filters: {
        status: (r, v) => r.status === v,
        kind: (r, v) => r.kind === v,
      },
      sortable: { id: (r) => r.id, title: (r) => r.title },
      defaultSort: 'id',
    });
  }
}
