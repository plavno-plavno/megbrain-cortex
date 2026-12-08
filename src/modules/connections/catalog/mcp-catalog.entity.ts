import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Заголовок, который просит удалённый MCP-сервер (из реестра MCP), например `Authorization`. */
export interface CatalogHeader {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
}

/**
 * Запись каталога MCP-серверов: удалённые серверы (streamable HTTP) из официального реестра MCP
 * (registry.modelcontextprotocol.io). Каталог — справочник для мастера подключения; подключением запись
 * становится только после проверки администратором.
 */
@Entity({ name: 'mcp_catalog_entry' })
export class McpCatalogEntry {
  @PrimaryGeneratedColumn()
  id: number;

  /** Имя в реестре, например `io.github.owner/server`. */
  @Index('IDX_mcp_catalog_entry_name', { unique: true })
  @Column({ type: 'varchar', length: 300 })
  name: string;

  @Column({ type: 'varchar', length: 300 })
  title: string;

  @Column({ type: 'text', default: '' })
  description: string;

  @Column({ type: 'varchar', length: 1000 })
  url: string;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  websiteUrl: string | null;

  /** Категория (выводится при загрузке по ключевым словам; см. catalog-classify). */
  @Index('IDX_mcp_catalog_entry_category', ['category', 'official'])
  @Column({ type: 'varchar', length: 30, default: 'other' })
  category: string;

  /** Сервер на домене самого сервиса. */
  @Column({ type: 'boolean', default: false })
  official: boolean;

  /** Иконка из реестра (https); в консоль отдаётся через cortex. */
  @Column({ type: 'varchar', length: 1000, nullable: true })
  iconUrl: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  headers: CatalogHeader[];

  @Column({ type: 'varchar', length: 100, nullable: true })
  version: string | null;

  /** Откуда запись: `registry` — официальный реестр MCP. */
  @Column({ type: 'varchar', length: 30, default: 'registry' })
  source: string;

  @Column({ type: 'timestamptz', nullable: true })
  publishedAt: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
