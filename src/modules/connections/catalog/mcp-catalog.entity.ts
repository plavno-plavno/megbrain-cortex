import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Header requested by the remote MCP server (from the MCP registry), e.g., `Authorization`. */
export interface CatalogHeader {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
}

/**
 * MCP server catalog entry: remote servers (streamable HTTP) from the official MCP registry
 * (registry.modelcontextprotocol.io). The catalog is a directory for the connection wizard; an entry
 * becomes a connection only after administrator verification.
 */
@Entity({ name: 'mcp_catalog_entry' })
export class McpCatalogEntry {
  @PrimaryGeneratedColumn()
  id: number;

  /** Registry name, e.g., `io.github.owner/server`. */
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

  /** Category (derived on load from keywords; see catalog-classify). */
  @Index('IDX_mcp_catalog_entry_category', ['category', 'official'])
  @Column({ type: 'varchar', length: 30, default: 'other' })
  category: string;

  /** Server on the service's own domain. */
  @Column({ type: 'boolean', default: false })
  official: boolean;

  /** Icon from the registry (https); served to the console via cortex. */
  @Column({ type: 'varchar', length: 1000, nullable: true })
  iconUrl: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  headers: CatalogHeader[];

  @Column({ type: 'varchar', length: 100, nullable: true })
  version: string | null;

  /** Entry source: `registry` — official MCP registry. */
  @Column({ type: 'varchar', length: 30, default: 'registry' })
  source: string;

  @Column({ type: 'timestamptz', nullable: true })
  publishedAt: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
