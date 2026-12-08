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
/** Вид подключения: обычный MCP-сервер или база данных за MCP Toolbox (раздел «Базы данных» консоли). */
export const CONNECTION_KINDS = ['mcp', 'database'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];
/**
 * Движок базы — для иконки и подписи в консоли. Список — источники баз данных MCP Toolbox
 * (googleapis/mcp-toolbox, internal/sources) плюс MariaDB; `other` — всё остальное.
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
 * MCP-подключение клиента (connection-registry, «Запись подключения»). Секрета нет: только ссылка
 * `путь#поле` в KV v2 хранилища секретов для режима сервисной учётки.
 */
@Entity({ name: 'connection' })
export class Connection {
  /** Короткое имя: `erp`. Во внутреннем API — `mcp:erp`, в правах — `connection:use:erp:{tool}`. */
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

  /** Последняя ошибка получения списка инструментов (без секретов). */
  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

/** Инструмент подключения, полученный с MCP-сервера (connection-registry, «Получение списка инструментов»). */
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

  /** Сервер больше не объявляет инструмент: в права новых запусков он не попадает. */
  @Column({ type: 'boolean', default: false })
  missing: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
