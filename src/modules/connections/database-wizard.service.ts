import {
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { AllConfigType } from '@config/config.type';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { Connection } from './connection.entity';
import { ConnectionsService } from './connections.service';
import { z } from 'zod';
import {
  DatabaseWizardInput,
  TOOLBOX_ENGINES,
  toolboxConfig,
} from './toolbox-engines';
import {
  envRef,
  locateToolset,
  readToolboxDir,
  renderToolboxFile,
  ToolboxDoc,
} from './toolbox-store';

/** Source parameters editable from the console (password is separate, in vault). */
const EDITABLE = [
  'host',
  'port',
  'database',
  'user',
  'connectionString',
  'catalog',
  'schema',
] as const;

const SourceEdit = z
  .object({
    name: z.string().min(1).max(100),
    host: z.string().trim().min(1).max(255).optional(),
    port: z.coerce.number().int().min(1).max(65535).optional(),
    database: z.string().trim().min(1).max(1000).optional(),
    user: z.string().trim().min(1).max(255).optional(),
    connectionString: z.string().trim().min(1).max(1000).optional(),
    catalog: z.string().trim().min(1).max(255).optional(),
    schema: z.string().trim().min(1).max(255).optional(),
    password: z.string().max(1000).optional(),
  })
  .strict();
const DatabaseEdit = z
  .object({ sources: z.array(SourceEdit).min(1).max(10) })
  .strict();

/** SQL tool kind by source type — for the probe set when verifying new parameters. */
const SQL_TOOL: Record<string, string> = Object.fromEntries(
  Object.values(TOOLBOX_ENGINES).map((e) => [e!.source, e!.sql]),
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Database secret path in vault: the password is stored here, and nowhere in cortex. */
export const databaseSecretPath = (id: string) => `megabrain/databases/${id}`;

/**
 * Database connection wizard: stores password in vault, writes source and tool configuration as a file
 * to the MCP Toolbox directory (hot reload), verifies that toolbox loaded the toolset, and saves the
 * connection with risk classes. Rolls everything back if toolbox fails to connect to the database.
 */
@Injectable()
export class DatabaseWizardService {
  private readonly log = new Logger(DatabaseWizardService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService<AllConfigType>,
    private readonly connections: ConnectionsService,
    private readonly vault: VaultKv,
    private readonly audit: AuditService,
  ) {}

  private toolbox() {
    const t = this.config.getOrThrow('cortex', { infer: true }).toolbox;
    if (!t)
      throw new ServiceUnavailableException({
        code: 'toolbox_not_configured',
        message:
          'MCP Toolbox is not configured (CORTEX_TOOLBOX_URL, CORTEX_TOOLBOX_CONFIG_DIR)',
      });
    return t;
  }

  file(id: string) {
    return join(this.toolbox().configDir, `cortex-${id}.yaml`);
  }

  /** Removes the toolbox file and database secret created by the wizard (when deleting a connection). */
  async cleanup(id: string) {
    const t = this.config.getOrThrow('cortex', { infer: true }).toolbox;
    if (t)
      await fs
        .unlink(join(t.configDir, `cortex-${id}.yaml`))
        .catch(() => undefined);
    await this.vault.remove(databaseSecretPath(id)).catch(() => undefined);
  }

  async create(raw: unknown, actor: string) {
    const parsed = DatabaseWizardInput.safeParse(raw);
    if (!parsed.success)
      throw new UnprocessableEntityException({
        code: 'invalid_database',
        message: 'invalid database connection',
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    const input = parsed.data;
    const engine =
      TOOLBOX_ENGINES[input.engine as keyof typeof TOOLBOX_ENGINES];
    if (!engine)
      throw new UnprocessableEntityException({
        code: 'engine_not_supported',
        message: `engine ${input.engine} is not supported by the wizard`,
      });
    const missing = engine.required.filter((f) => {
      const v = input[f];
      return v === undefined || v === '';
    });
    if (missing.length)
      throw new UnprocessableEntityException({
        code: 'invalid_database',
        message: `required: ${missing.join(', ')}`,
        errors: missing.map((path) => ({ path, message: 'required' })),
      });
    if (await this.ds.getRepository(Connection).existsBy({ id: input.id }))
      throw new ConflictException({
        code: 'connection_exists',
        message: `connection ${input.id} already exists`,
      });

    const t = this.toolbox();
    const { yaml, tools } = toolboxConfig(input, engine, input.title);
    const file = this.file(input.id);
    if (input.password)
      await this.vault.put(databaseSecretPath(input.id), {
        password: input.password,
      });
    // Toolbox reads the directory under its own user (nonroot), so the file must be readable.
    await fs.mkdir(t.configDir, { recursive: true });
    await fs.writeFile(`${file}.tmp`, yaml, { mode: 0o644 });
    await fs.rename(`${file}.tmp`, file);

    const url = `${t.url}/mcp/${input.id}`;
    let listed: { name: string }[] = [];
    for (let i = 0; i < 40 && !listed.length; i++) {
      await sleep(i === 0 ? 1000 : 500);
      listed = await this.connections
        .fetchTools(url)
        .then((l) => l.filter((x) => tools.some((y) => y.name === x.name)))
        .catch(() => []);
    }
    if (listed.length < tools.length) {
      await this.cleanup(input.id);
      this.log.warn(`toolbox did not load ${input.id}`);
      throw new UnprocessableEntityException({
        code: 'database_unreachable',
        params: { variant: 'create' },
        message:
          'MCP Toolbox не смог подключиться к базе: проверьте адрес, порт, имя базы, логин и пароль. Адрес должен быть доступен из контейнера toolbox.',
      });
    }

    try {
      await this.connections.create(
        {
          id: input.id,
          title: input.title,
          url,
          transport: 'streamable-http',
          kind: 'database',
          engine: input.engine as never,
          auth: { mode: 'none' },
        },
        actor,
      );
      await this.connections.refreshTools(input.id, actor);
      for (const tool of tools)
        await this.connections.setRiskClass(
          input.id,
          tool.name,
          tool.read ? 'read' : 'write',
          actor,
        );
    } catch (e) {
      await this.cleanup(input.id);
      await this.ds
        .getRepository(Connection)
        .delete({ id: input.id })
        .catch(() => undefined);
      throw e;
    }
    await this.ds.transaction((m) =>
      this.audit.record(m, {
        actor,
        action: 'database.connected',
        subjectType: 'connection',
        subjectId: `mcp:${input.id}`,
        details: {
          engine: input.engine,
          access: input.access,
          host: input.host ?? input.connectionString ?? input.path ?? null,
          database: input.database ?? null,
          user: input.user ?? null,
          tools: tools.map((x) => x.name),
        },
      }),
    );
    return {
      id: input.id,
      url,
      tools: tools.map((x) => ({
        name: x.name,
        riskClass: x.read ? 'read' : 'write',
      })),
    };
  }

  /** Database connection parameters from the toolbox directory; password values are omitted. */
  async describe(id: string) {
    const t = this.toolbox();
    const loc = locateToolset(await readToolboxDir(t.configDir), id);
    if (!loc)
      return {
        editable: false,
        reason: 'not_in_toolbox',
        file: null,
        sources: [],
      };
    const managed = loc.file.file.startsWith('cortex-');
    return {
      editable: true,
      file: loc.file.file,
      managed,
      sources: loc.sources.map((d) => {
        const values: Record<string, string | number> = {};
        for (const k of EDITABLE)
          if (d[k] !== undefined && typeof d[k] !== 'object')
            values[k] = d[k] as string | number;
        const env = envRef(d.password);
        return {
          name: String(d.name),
          type: String(d.type),
          values,
          password: env ? 'env' : d.password ? 'set' : 'none',
          passwordEnv: env,
          readOnly: !!(
            (d.queryParams as Record<string, unknown> | undefined)
              ?.default_transaction_read_only === 'on' || d.readOnlyMode
          ),
        };
      }),
    };
  }

  /**
   * Updated connection parameters: runs a trial toolset with these parameters first (toolbox connects
   * to the database); on success, updates sources in the toolbox file and password in vault. On error, the file stays unchanged.
   */
  async update(id: string, raw: unknown, actor: string) {
    const parsed = DatabaseEdit.safeParse(raw);
    if (!parsed.success)
      throw new UnprocessableEntityException({
        code: 'invalid_database',
        message: 'invalid database connection',
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    const t = this.toolbox();
    const loc = locateToolset(await readToolboxDir(t.configDir), id);
    if (!loc)
      throw new UnprocessableEntityException({
        code: 'not_in_toolbox',
        message: `connection ${id} is not configured in the toolbox folder`,
      });
    const managed = loc.file.file.startsWith('cortex-');
    const changed: Record<string, string[]> = {};
    const secrets: Record<string, string> = {};
    const next = new Map<string, ToolboxDoc>();
    for (const e of parsed.data.sources) {
      const src = loc.sources.find((d) => d.name === e.name);
      if (!src)
        throw new UnprocessableEntityException({
          code: 'unknown_source',
          message: `source ${e.name} is not used by ${id}`,
        });
      const doc: ToolboxDoc = { ...src };
      const fields: string[] = [];
      for (const k of EDITABLE) {
        const v = e[k];
        if (v === undefined || v === doc[k]) continue;
        if (doc[k] === undefined && k !== 'port')
          throw new UnprocessableEntityException({
            code: 'invalid_database',
            message: `${k} is not a parameter of ${e.name}`,
          });
        doc[k] = v;
        fields.push(k);
      }
      if (e.password) {
        const env = envRef(src.password);
        if (env && !managed)
          throw new UnprocessableEntityException({
            code: 'password_from_env',
            params: { name: e.name, env },
            message: `Пароль источника ${e.name} задаётся переменной окружения стенда ${env}; он меняется в infra/stand/.env.`,
          });
        doc.password = e.password;
        secrets[e.name] = e.password;
        fields.push('password');
      }
      if (fields.length) {
        changed[e.name] = fields;
        next.set(e.name, doc);
      }
    }
    if (!next.size) return { id, changed };

    // Verification: trial toolset with the updated parameters for each modified source.
    for (const [name, doc] of next) {
      const sql = SQL_TOOL[String(doc.type)];
      if (!sql) continue;
      const probe = `probe_${Math.random().toString(36).slice(2, 10)}`;
      const file = join(t.configDir, `cortex-${probe}.yaml`);
      const docs = [
        { ...doc, name: `${probe}-source` },
        {
          kind: 'tool',
          name: `${probe}_sql`,
          type: sql,
          source: `${probe}-source`,
          description: 'probe',
        },
        { kind: 'toolset', name: probe, tools: [`${probe}_sql`] },
      ];
      await fs.writeFile(
        `${file}.tmp`,
        docs.map((d) => JSON.stringify(d)).join('\n---\n') + '\n',
        { mode: 0o644 },
      );
      await fs.rename(`${file}.tmp`, file);
      let ok = false;
      for (let i = 0; i < 40 && !ok; i++) {
        await sleep(i === 0 ? 1000 : 500);
        ok = await this.connections
          .fetchTools(`${t.url}/mcp/${probe}`)
          .then((l) => l.some((x) => x.name === `${probe}_sql`))
          .catch(() => false);
      }
      await fs.unlink(file).catch(() => undefined);
      if (!ok)
        throw new UnprocessableEntityException({
          code: 'database_unreachable',
          params: { variant: 'update', name },
          message: `MCP Toolbox не смог подключиться с новыми параметрами (${name}): проверьте адрес, порт, имя базы, логин и пароль. Подключение не изменено.`,
        });
    }

    if (Object.keys(secrets).length) {
      const prev = (await this.vault.get(databaseSecretPath(id))) ?? {};
      const single = loc.sources.length === 1;
      await this.vault.put(databaseSecretPath(id), {
        ...prev,
        ...(single ? { password: Object.values(secrets)[0] } : secrets),
      });
    }
    const f = loc.file;
    f.docs = f.docs.map((d) =>
      d.kind === 'source' && next.has(String(d.name))
        ? next.get(String(d.name))!
        : d,
    );
    const path = join(t.configDir, f.file);
    await fs.writeFile(`${path}.tmp`, renderToolboxFile(f), { mode: 0o644 });
    await fs.rename(`${path}.tmp`, path);
    await sleep(1500);
    await this.ds.transaction((m) =>
      this.audit.record(m, {
        actor,
        action: 'database.updated',
        subjectType: 'connection',
        subjectId: `mcp:${id}`,
        details: { file: f.file, changed },
      }),
    );
    await this.connections
      .refreshTools(id, actor)
      .catch(() =>
        this.connections.notifyDatabaseCatalogChanged(id, 'upserted'),
      );
    return { id, changed };
  }
}
