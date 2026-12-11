import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { RiskClass } from '@megabrain/contracts/cortex';

export type ConnectionAuthMode = 'none' | 'service_account' | 'user_account';
/** Connection kind: regular MCP server or database behind MCP Toolbox (the "Databases" console section). */
export const CONNECTION_KINDS = ['mcp', 'database'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];
/**
 * Database engine — for the console icon and label. List matches MCP Toolbox database sources
 * (googleapis/mcp-toolbox, internal/sources) plus MariaDB; `other` — everything else.
 */
export const DB_ENGINES = [
  'postgres',
  'alloydb',
  'cloudsql-pg',
  'mysql',
  'cloudsql-mysql',
  'mariadb',
  'mssql',
  'cloudsql-mssql',
  'oracle',
  'sqlite',
  'cockroachdb',
  'yugabytedb',
  'tidb',
  'oceanbase',
  'singlestore',
  'firebird',
  'clickhouse',
  'bigquery',
  'snowflake',
  'trino',
  'spanner',
  'bigtable',
  'firestore',
  'mongodb',
  'couchbase',
  'cassandra',
  'scylladb',
  'redis',
  'valkey',
  'elasticsearch',
  'neo4j',
  'dgraph',
  'falkordb',
  'arcadedb',
  'mindsdb',
  'other',
] as const;
export type DbEngine = (typeof DB_ENGINES)[number];
export type ConnectionStatus = 'open' | 'closed';

/**
 * Client MCP connection (connection-registry, "Connection entry"). No secret stored: only a
 * `path#field` reference in KV v2 secret storage for service account mode.
 */
@Entity({ name: 'connection' })
export class Connection {
  /** Short name: `erp`. In the internal API — `mcp:erp`, in permissions — `connection:use:erp:{tool}`. */
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Column({ type: 'varchar', length: 200, default: '' })
  title: string;

  @Column({ type: 'varchar', length: 2000 })
  url: string;

  @Column({ type: 'varchar', length: 30 })
  transport: 'streamable-http';

  @Column({ type: 'varchar', length: 20, default: 'mcp' })
  kind: ConnectionKind;

  @Column({ type: 'varchar', length: 30, nullable: true })
  engine: DbEngine | null;

  @Column({ type: 'varchar', length: 30 })
  authMode: ConnectionAuthMode;

  @Column({ type: 'varchar', length: 500, nullable: true })
  secretRef: string | null;

  @Column({ type: 'varchar', length: 10, default: 'open' })
  status: ConnectionStatus;

  @Column({ type: 'timestamptz', nullable: true })
  toolsRefreshedAt: Date | null;

  /** Last error while fetching the tool list (without secrets). */
  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Connection tool fetched from the MCP server (connection-registry, "Fetching the tool list"). */
@Entity({ name: 'connection_tool' })
@Unique(['connection', 'name'])
export class ConnectionTool {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Connection, { onDelete: 'CASCADE', nullable: false })
  connection: Connection;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'text', default: '' })
  description: string;

  @Column({ type: 'jsonb', default: () => `'{}'` })
  inputSchema: Record<string, unknown>;

  @Column({ type: 'varchar', length: 20, nullable: true })
  riskClass: RiskClass | null;

  /** The server no longer advertises this tool: it is excluded from permissions for new runs. */
  @Column({ type: 'boolean', default: false })
  missing: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
