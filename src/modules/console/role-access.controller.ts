import {
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Put,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { AuditService } from '@modules/audit/audit.service';
import { AuthzService } from '@modules/authz/authz.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { Agent } from '@modules/agents/agent.entity';
import {
  Connection,
  ConnectionTool,
} from '@modules/connections/connection.entity';
import { BuiltinTool } from '@modules/tools/builtin-tool.entity';
import { PermissionEntity } from '@modules/permission/entities/permission.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { User } from '@usersModule/entities/user.entity';

/** Single catalog permission: a grant (`resource:action[:qualifier]`) or an API/console permission (by name). */
interface CatalogItem {
  value: string;
  label: string;
  hint?: string;
  risk?: string | null;
}
interface CatalogGroup {
  key: string;
  title: string;
  kind?: 'agent' | 'database' | 'mcp' | 'builtin' | 'api';
  engine?: string | null;
  items: CatalogItem[];
}
interface CatalogCategory {
  key: 'agents' | 'builtin' | 'databases' | 'mcp' | 'console';
  title: string;
  /** `grants` — execution permissions (authz_grant); `console` — API and console permissions (role_permission). */
  target: 'grants' | 'console';
  groups: CatalogGroup[];
}

const ACTION: Record<string, string> = {
  read: 'просмотр',
  list: 'список',
  create: 'создание',
  update: 'изменение',
  write: 'изменение прав',
  delete: 'удаление',
  disable: 'отключение',
  stop: 'остановка',
  close: 'закрытие',
  upload: 'загрузка версий',
  publish: 'публикация',
  provisioning: 'подготовка',
  revoke: 'отзыв',
  curate: 'курация',
};
const SECTION: Record<string, string> = {
  users: 'Пользователи',
  devices: 'Устройства',
  roles: 'Роли',
  agents: 'Агенты',
  tools: 'Инструменты',
  connections: 'MCP подключения и базы',
  departments: 'Отделы',
  audit: 'Журнал',
  runs: 'Активность',
  spaces: 'Пространства',
  contexts: 'Контексты',
};

const RoleAccess = z
  .object({
    grants: z.array(z.string().min(1).max(300)).max(2000),
    console: z.array(z.string().min(1).max(200)).max(500),
  })
  .strict();

/** Role permissions grouped by category for the console: catalog and atomic saving of both permission sets. */
@ApiBearerAuth()
@ApiTags('Console')
@Controller({ path: 'admin', version: '1' })
export class RoleAccessController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly policy: PolicyVersionService,
  ) {}

  @Get('permission-catalog')
  @Permission({
    name: 'admin:roles:list',
    description: 'List roles',
    resource: 'admin',
  })
  async catalog(): Promise<{ categories: CatalogCategory[] }> {
    const agents = await this.ds
      .getRepository(Agent)
      .find({ order: { id: 'ASC' } });
    const builtin = await this.ds
      .getRepository(BuiltinTool)
      .find({ order: { name: 'ASC', version: 'DESC' } });
    const conns = await this.ds
      .getRepository(Connection)
      .find({ order: { title: 'ASC' } });
    const ctools = await this.ds
      .getRepository(ConnectionTool)
      .find({ relations: { connection: true }, order: { name: 'ASC' } });
    const perms = await this.ds
      .getRepository(PermissionEntity)
      .find({ order: { description: 'ASC' } });

    const seen = new Set<string>();
    const builtinItems: CatalogItem[] = [];
    for (const t of builtin) {
      if (t.managedByPlatform) continue;
      if (seen.has(t.name)) continue;
      seen.add(t.name);
      builtinItems.push({
        value: `tool:use:${t.name}`,
        label: t.name,
        hint: t.description || undefined,
        risk: t.riskClass,
      });
    }
    const connGroup = (c: Connection): CatalogGroup => ({
      key: c.id,
      title: c.title || c.id,
      kind: c.kind === 'database' ? 'database' : 'mcp',
      engine: c.engine,
      items: ctools
        .filter((t) => t.connection.id === c.id && !t.missing)
        .map((t) => ({
          value: `connection:use:${c.id}:${t.name}`,
          label: t.name,
          hint: t.description ?? undefined,
          risk: t.riskClass,
        })),
    });
    // API and console permissions grouped by section; `admin:*` use localized labels, others stay as-is.
    const apiGroups = new Map<string, CatalogGroup>();
    for (const p of perms) {
      const [res, section, action] = p.description.split(':');
      const key = res === 'admin' ? section : res;
      const g = apiGroups.get(key) ?? {
        key,
        title:
          res === 'admin'
            ? `Консоль: ${SECTION[section] ?? section}`
            : `API: ${SECTION[res] ?? res}`,
        kind: 'api' as const,
        items: [],
      };
      g.items.push({
        value: p.description,
        label:
          res === 'admin'
            ? (ACTION[action] ?? action ?? p.description)
            : p.description,
        hint: p.path ? `${p.method.toUpperCase()} ${p.path}` : undefined,
      });
      apiGroups.set(key, g);
    }
    return {
      categories: [
        {
          key: 'agents',
          title: 'Агенты',
          target: 'grants',
          groups: agents
            .filter((a) => a.kind !== 'system')
            .map((a) => ({
              key: a.id,
              title: a.title || a.id,
              kind: 'agent',
              items: [
                { value: `agent:run:${a.id}`, label: 'запуск' },
                { value: `agent:publish:${a.id}`, label: 'публикация' },
              ],
            })),
        },
        {
          key: 'builtin',
          title: 'Встроенные инструменты',
          target: 'grants',
          groups: builtinItems.length
            ? [
                {
                  key: 'builtin',
                  title: 'Инструменты runtime',
                  kind: 'builtin',
                  items: builtinItems,
                },
              ]
            : [],
        },
        {
          key: 'databases',
          title: 'Базы данных',
          target: 'grants',
          groups: conns.filter((c) => c.kind === 'database').map(connGroup),
        },
        {
          key: 'mcp',
          title: 'MCP подключения',
          target: 'grants',
          groups: conns.filter((c) => c.kind !== 'database').map(connGroup),
        },
        {
          key: 'console',
          title: 'Консоль и API',
          target: 'console',
          groups: [...apiGroups.values()].sort((a, b) =>
            a.title.localeCompare(b.title, 'ru'),
          ),
        },
      ],
    };
  }

  /** Role API and console permissions (names from the permission table). */
  static async consoleOf(ds: DataSource, roleId: number): Promise<string[]> {
    const rows: { description: string }[] = await ds.query(
      `SELECT p.description FROM role_permission rp JOIN permission p ON p.id = rp."permissionId"
        WHERE rp."roleId" = $1 ORDER BY p.description`,
      [roleId],
    );
    return rows.map((r) => r.description);
  }

  /** Batch-load API and console permissions for multiple roles in a single SQL query. */
  static async consoleByRoles(
    ds: DataSource,
    roleIds: readonly number[],
  ): Promise<Map<number, string[]>> {
    const ids = [...new Set(roleIds)];
    const out = new Map<number, string[]>(ids.map((id) => [id, []]));
    if (ids.length === 0) return out;
    const rows: { roleId: number; description: string }[] = await ds.query(
      `SELECT rp."roleId", p.description
         FROM role_permission rp
         JOIN permission p ON p.id = rp."permissionId"
        WHERE rp."roleId" = ANY($1::int[])
        ORDER BY rp."roleId" ASC, p.description ASC`,
      [ids],
    );
    for (const r of rows) {
      const id = Number(r.roleId);
      const list = out.get(id);
      if (list) list.push(r.description);
      else out.set(id, [r.description]);
    }
    return out;
  }

  @Get('roles/:id/access')
  @Permission({
    name: 'admin:roles:list',
    description: 'List roles',
    resource: 'admin',
  })
  async get(@Param('id', ParseIntPipe) id: number) {
    await this.role(id);
    return {
      grants: await this.authz.permissionsOfRole(id),
      console: await RoleAccessController.consoleOf(this.ds, id),
    };
  }

  /** Replace both permission sets of a role (visual editor and JSON save the same payload). */
  @Put('roles/:id/access')
  @Permission({
    name: 'admin:roles:write',
    description: 'Change role grants',
    resource: 'admin',
  })
  async set(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
    @Request() req: { user: User },
  ) {
    const r = RoleAccess.safeParse(body);
    if (!r.success)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: '{ "grants": string[], "console": string[] }',
      });
    const role = await this.role(id);
    const known = await this.ds.getRepository(PermissionEntity).find();
    const byName = new Map(known.map((p) => [p.description, p.id]));
    const unknown = r.data.console.filter((n) => !byName.has(n));
    if (unknown.length)
      throw new UnprocessableEntityException({
        code: 'unknown_permission',
        message: `unknown console permission: ${unknown.slice(0, 5).join(', ')}`,
      });
    const consoleIds = [...new Set(r.data.console.map((n) => byName.get(n)!))];
    // Cannot revoke your own last ability to edit permissions: the admin would lock themselves out.
    const keepsSelf = await this.keepsRoleWrite(
      req.user.id,
      id,
      r.data.console,
    );
    if (!keepsSelf)
      throw new ConflictException({
        code: 'self_lockout',
        message:
          'this change removes admin:roles:write from your last role that has it',
      });
    const before = {
      grants: await this.authz.permissionsOfRole(id),
      console: await RoleAccessController.consoleOf(this.ds, id),
    };
    const grants = await this.authz.setRolePermissions(id, r.data.grants);
    await this.ds.transaction(async (m) => {
      await m.query('DELETE FROM role_permission WHERE "roleId" = $1', [id]);
      if (consoleIds.length)
        await m.query(
          `INSERT INTO role_permission ("roleId", "permissionId") SELECT $1, unnest($2::int[])`,
          [id, consoleIds],
        );
      await this.policy.bump(m);
      await this.audit.record(m, {
        actor: userRef(req.user.id),
        action: 'role.access_changed',
        subjectType: 'role',
        subjectId: String(id),
        details: {
          role: role.name,
          grants: diff(before.grants, grants),
          console: diff(before.console, r.data.console),
        },
      });
    });
    return {
      grants,
      console: await RoleAccessController.consoleOf(this.ds, id),
    };
  }

  private async role(id: number): Promise<RoleEntity> {
    const role = await this.ds.getRepository(RoleEntity).findOneBy({ id });
    if (!role)
      throw new NotFoundException({
        code: 'not_found',
        message: `role ${id} not found`,
      });
    return role;
  }

  private async keepsRoleWrite(
    userId: number,
    roleId: number,
    next: string[],
  ): Promise<boolean> {
    const rows: { roleId: number; has: boolean }[] = await this.ds.query(
      `SELECT ur."roleId", EXISTS (
          SELECT 1 FROM role_permission rp JOIN permission p ON p.id = rp."permissionId"
           WHERE rp."roleId" = ur."roleId" AND p.description = 'admin:roles:write') AS has
         FROM effective_user_role ur WHERE ur."userId" = $1`,
      [userId],
    );
    if (!rows.some((x) => x.roleId === roleId)) return true;
    if (rows.some((x) => x.roleId !== roleId && x.has)) return true;
    return next.includes('admin:roles:write');
  }
}

function diff(before: string[], after: string[]) {
  const a = new Set(after);
  const b = new Set(before);
  return {
    added: after.filter((x) => !b.has(x)),
    removed: before.filter((x) => !a.has(x)),
  };
}
