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
import {
  DatabaseWizardInput,
  TOOLBOX_ENGINES,
  toolboxConfig,
} from './toolbox-engines';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Путь секрета базы в vault: пароль хранится здесь, в cortex — нигде. */
export const databaseSecretPath = (id: string) => `megabrain/databases/${id}`;

/**
 * Мастер подключения базы: пароль — в vault, конфигурация источника и инструментов — файлом в папку
 * MCP Toolbox (горячая перезагрузка), затем проверка, что toolbox поднял набор, и запись подключения
 * с классами риска. Если toolbox не смог подключиться к базе — всё откатывается.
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

  /** Убирает файл toolbox и секрет базы, созданные мастером (при удалении подключения). */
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
    // Toolbox читает папку под своим пользователем (nonroot), поэтому файл доступен на чтение.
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
}
