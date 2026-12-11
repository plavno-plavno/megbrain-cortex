import { z } from 'zod';
import type { DbEngine } from './connection.entity';

/**
 * Engines supported by the connection wizard in MCP Toolbox (googleapis/mcp-toolbox): source type,
 * form fields, and tool types for "list tables" and "SQL query". Source fields match toolbox prebuilt configs.
 */
export type WizardField =
  | 'host'
  | 'port'
  | 'database'
  | 'user'
  | 'password'
  | 'path'
  | 'connectionString'
  | 'catalog'
  | 'schema';

export interface ToolboxEngine {
  source: string;
  fields: WizardField[];
  /** Required fields (password may be empty for local databases). */
  required: WizardField[];
  port?: number;
  tables?: string;
  sql: string;
  /** How the source itself disallows writes in read-only mode; otherwise enforcement relies on database account permissions. */
  readOnly?: (src: Record<string, unknown>) => void;
  write?: (src: Record<string, unknown>) => void;
  extra?: Record<string, unknown>;
}

const NET: WizardField[] = ['host', 'port', 'database', 'user', 'password'];
const NET_REQ: WizardField[] = ['host', 'port', 'database', 'user'];

export const TOOLBOX_ENGINES: Partial<Record<DbEngine, ToolboxEngine>> = {
  postgres: {
    source: 'postgres',
    fields: NET,
    required: NET_REQ,
    port: 5432,
    tables: 'postgres-list-tables',
    sql: 'postgres-execute-sql',
    readOnly: (s) => {
      // pgx passes unrecognized connection string parameters as session parameters.
      s.queryParams = { default_transaction_read_only: 'on' };
    },
  },
  cockroachdb: {
    source: 'cockroachdb',
    fields: NET,
    required: NET_REQ,
    port: 26257,
    tables: 'cockroachdb-list-tables',
    sql: 'cockroachdb-execute-sql',
    readOnly: (s) => {
      s.readOnlyMode = true;
    },
    write: (s) => {
      s.enableWriteMode = true;
    },
  },
  mysql: {
    source: 'mysql',
    fields: NET,
    required: NET_REQ,
    port: 3306,
    tables: 'mysql-list-tables',
    sql: 'mysql-execute-sql',
  },
  mariadb: {
    source: 'mysql',
    fields: NET,
    required: NET_REQ,
    port: 3306,
    tables: 'mysql-list-tables',
    sql: 'mysql-execute-sql',
  },
  tidb: {
    source: 'tidb',
    fields: NET,
    required: NET_REQ,
    port: 4000,
    sql: 'tidb-execute-sql',
  },
  singlestore: {
    source: 'singlestore',
    fields: NET,
    required: NET_REQ,
    port: 3306,
    sql: 'singlestore-execute-sql',
  },
  oceanbase: {
    source: 'oceanbase',
    fields: NET,
    required: NET_REQ,
    port: 2881,
    sql: 'oceanbase-execute-sql',
  },
  mssql: {
    source: 'mssql',
    fields: NET,
    required: NET_REQ,
    port: 1433,
    tables: 'mssql-list-tables',
    sql: 'mssql-execute-sql',
  },
  oracle: {
    source: 'oracle',
    fields: ['connectionString', 'user', 'password'],
    required: ['connectionString', 'user'],
    sql: 'oracle-execute-sql',
  },
  firebird: {
    source: 'firebird',
    fields: NET,
    required: NET_REQ,
    port: 3050,
    sql: 'firebird-execute-sql',
  },
  clickhouse: {
    source: 'clickhouse',
    fields: NET,
    required: ['host', 'port', 'database', 'user'],
    port: 8123,
    tables: 'clickhouse-list-tables',
    sql: 'clickhouse-execute-sql',
    extra: { protocol: 'http' },
  },
  trino: {
    source: 'trino',
    fields: ['host', 'port', 'catalog', 'schema', 'user', 'password'],
    required: ['host', 'port', 'catalog', 'schema', 'user'],
    port: 8080,
    sql: 'trino-execute-sql',
  },
  sqlite: {
    source: 'sqlite',
    fields: ['path'],
    required: ['path'],
    sql: 'sqlite-execute-sql',
  },
};

export const DatabaseWizardInput = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    title: z.string().trim().min(1).max(200),
    engine: z.string(),
    access: z.enum(['read', 'full']),
    host: z.string().trim().max(255).optional(),
    port: z.coerce.number().int().min(1).max(65535).optional(),
    database: z.string().trim().max(255).optional(),
    user: z.string().trim().max(255).optional(),
    password: z.string().max(1000).optional(),
    path: z.string().trim().max(1000).optional(),
    connectionString: z.string().trim().max(1000).optional(),
    catalog: z.string().trim().max(255).optional(),
    schema: z.string().trim().max(255).optional(),
  })
  .strict();
export type DatabaseWizardInput = z.infer<typeof DatabaseWizardInput>;

/**
 * Toolbox documents for a connection: source, "list tables", "SQL query", and toolset `{id}`
 * (tool names in toolbox are global across all toolsets, so they use the connection prefix).
 * Returns JSON documents separated by `---` — JSON is valid YAML, so no separate library is needed.
 */
export function toolboxConfig(
  input: DatabaseWizardInput,
  e: ToolboxEngine,
  title: string,
): { yaml: string; tools: { name: string; read: boolean }[] } {
  const src: Record<string, unknown> = {
    kind: 'source',
    name: `${input.id}-source`,
    type: e.source,
    ...(e.extra ?? {}),
  };
  for (const f of e.fields) {
    const v = f === 'path' ? input.path : input[f];
    if (v === undefined || v === '') continue;
    src[f === 'path' ? 'database' : f] = v;
  }
  if (input.access === 'read') e.readOnly?.(src);
  else e.write?.(src);
  const docs: Record<string, unknown>[] = [src];
  const tools: { name: string; read: boolean }[] = [];
  if (e.tables) {
    const name = `${input.id}_tables`;
    docs.push({
      kind: 'tool',
      name,
      type: e.tables,
      source: src.name,
      description: `Список таблиц базы «${title}» со столбцами и ключами. Вызывай первым, чтобы узнать схему.`,
    });
    tools.push({ name, read: true });
  }
  const sql = `${input.id}_sql`;
  docs.push({
    kind: 'tool',
    name: sql,
    type: e.sql,
    source: src.name,
    description:
      input.access === 'read'
        ? `Выполнить SQL-запрос на чтение к базе «${title}». Изменять данные нельзя.`
        : `Выполнить SQL-запрос к базе «${title}», в том числе изменяющий данные.`,
  });
  tools.push({ name: sql, read: input.access === 'read' });
  docs.push({
    kind: 'toolset',
    name: input.id,
    tools: tools.map((t) => t.name),
  });
  return {
    yaml:
      `# Создано мастером подключения cortex; не редактировать вручную.\n` +
      docs.map((d) => JSON.stringify(d, null, 2)).join('\n---\n') +
      '\n',
    tools,
  };
}
