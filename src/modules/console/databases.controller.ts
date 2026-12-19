import {
  Body,
  Controller,
  Get,
  Put,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { z } from 'zod';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { AuditService } from '@modules/audit/audit.service';
import { AuthzService } from '@modules/authz/authz.service';
import {
  Connection,
  ConnectionTool,
} from '@modules/connections/connection.entity';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { User } from '@usersModule/entities/user.entity';

/**
 * Role access to an entire database: `none` — no permissions, `read` — all read-class tools,
 * `full` — all database tools (write and destructive actions still require approval by risk class).
 * `custom` — permissions are granted per individual tool and match no preset mode.
 */
export const DbAccessMode = z.enum(['none', 'read', 'full']);
export type DbAccessMode = z.infer<typeof DbAccessMode>;
type CellMode = DbAccessMode | 'custom';

const SetAccess = z
  .object({
    connectionIds: z.array(z.string().min(1).max(64)).min(1).max(200),
    roleIds: z.array(z.number().int()).min(1).max(200),
    mode: DbAccessMode,
  })
  .strict();

const grantOf = (db: string, tool: string) => `connection:use:${db}:${tool}`;

interface DbTools {
  all: string[];
  read: string[];
}

/** Role access mode for a database derived from granted permissions. */
export function accessMode(
  db: string,
  tools: DbTools,
  grants: ReadonlySet<string>,
): CellMode {
  const prefix = `connection:use:${db}:`;
  const own = [...grants].filter((g) => g.startsWith(prefix)).sort();
  if (own.length === 0) return 'none';
  const same = (list: string[]) =>
    list.length === own.length &&
    [...list]
      .map((t) => grantOf(db, t))
      .sort()
      .every((g, i) => g === own[i]);
  const hasNonRead = tools.all.length > tools.read.length;
  if (hasNonRead && same(tools.all)) return 'full';
  // Database has only read tools: "read" and "full" are equivalent, so "read" is shown.
  if (tools.read.length > 0 && same(tools.read)) return 'read';
  return 'custom';
}

/** Role permissions on a database for a given mode. */
export function grantsFor(
  db: string,
  tools: DbTools,
  mode: DbAccessMode,
): string[] {
  if (mode === 'none') return [];
  return (mode === 'read' ? tools.read : tools.all).map((t) => grantOf(db, t));
}

/** Console "Databases" section: databases with tools and role access matrix (admin-console). */
@ApiBearerAuth()
@ApiTags('Console')
@Controller({ path: 'admin/databases', version: '1' })
export class DatabasesController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  private async databases() {
    const dbs = await this.ds
      .getRepository(Connection)
      .find({ where: { kind: 'database' }, order: { title: 'ASC' } });
    const tools = dbs.length
      ? await this.ds.getRepository(ConnectionTool).find({
          where: { connection: { id: In(dbs.map((d) => d.id)) } },
          relations: { connection: true },
        })
      : [];
    return dbs.map((d) => {
      const own = tools.filter((t) => t.connection.id === d.id && !t.missing);
      return {
        db: d,
        tools: own,
        sets: {
          all: own.map((t) => t.name).sort(),
          read: own
            .filter((t) => t.riskClass === 'read')
            .map((t) => t.name)
            .sort(),
        } satisfies DbTools,
      };
    });
  }

  @Get()
  @Permission({
    name: 'admin:connections:read',
    description: 'View MCP connections and their tools',
    resource: 'admin',
  })
  async overview() {
    const dbs = await this.databases();
    const roles = await this.ds
      .getRepository(RoleEntity)
      .find({ order: { id: 'ASC' } });
    const grantsByRole = await this.authz.permissionsByRoles(
      roles.map((r) => r.id),
    );
    const grants = new Map<number, Set<string>>(
      roles.map((r) => [r.id, new Set(grantsByRole.get(r.id) ?? [])]),
    );
    return {
      databases: dbs.map(({ db, tools, sets }) => ({
        id: db.id,
        title: db.title,
        engine: db.engine ?? 'other',
        url: db.url,
        status: db.status,
        lastError: db.lastError,
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          riskClass: t.riskClass,
        })),
        readTools: sets.read.length,
        unclassified: tools.filter((t) => !t.riskClass).length,
        access: Object.fromEntries(
          roles.map((r) => [
            r.id,
            accessMode(db.id, sets, grants.get(r.id) ?? new Set()),
          ]),
        ),
      })),
      roles: roles.map((r) => ({ id: r.id, name: r.name })),
    };
  }

  /** Bulk operation: apply the selected mode for the selected roles to the selected databases. */
  @Put('access')
  @Permission({
    name: 'admin:roles:write',
    description: 'Change role grants',
    resource: 'admin',
  })
  async setAccess(@Body() body: unknown, @Request() req: { user: User }) {
    const r = SetAccess.safeParse(body);
    if (!r.success)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message:
          'connectionIds: string[], roleIds: number[], mode: none|read|full',
      });
    const { connectionIds, roleIds, mode } = r.data;
    const dbs = (await this.databases()).filter((d) =>
      connectionIds.includes(d.db.id),
    );
    if (dbs.length !== new Set(connectionIds).size)
      throw new UnprocessableEntityException({
        code: 'unknown_database',
        message: 'unknown database connection id',
      });
    const roles = await this.ds
      .getRepository(RoleEntity)
      .findBy({ id: In(roleIds) });
    if (roles.length !== new Set(roleIds).size)
      throw new UnprocessableEntityException({
        code: 'unknown_role',
        message: 'unknown role id',
      });
    const prefixes = dbs.map((d) => `connection:use:${d.db.id}:`);
    const beforeByRole = await this.authz.permissionsByRoles(
      roles.map((role) => role.id),
    );
    for (const role of roles) {
      const before = beforeByRole.get(role.id) ?? [];
      const kept = before.filter((g) => !prefixes.some((p) => g.startsWith(p)));
      const added = dbs.flatMap((d) => grantsFor(d.db.id, d.sets, mode));
      await this.authz.setRolePermissions(role.id, [...kept, ...added]);
    }
    await this.ds.transaction((m) =>
      this.audit.record(m, {
        actor: userRef(req.user.id),
        action: 'database.access_changed',
        subjectType: 'role',
        subjectId: roles.map((x) => x.id).join(','),
        details: { databases: connectionIds, roles: roleIds, mode },
      }),
    );
    return this.overview();
  }
}
