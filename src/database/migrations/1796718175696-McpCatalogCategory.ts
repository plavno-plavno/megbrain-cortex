import { MigrationInterface, QueryRunner } from 'typeorm';

/** Категория и признак «официальный» записи каталога MCP — для фильтров мастера. */
export class McpCatalogCategory1796718175696 implements MigrationInterface {
  name = 'McpCatalogCategory1796718175696';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "mcp_catalog_entry" ADD "category" character varying(30) NOT NULL DEFAULT 'other'`,
    );
    await q.query(
      `ALTER TABLE "mcp_catalog_entry" ADD "official" boolean NOT NULL DEFAULT false`,
    );
    await q.query(
      `CREATE INDEX "IDX_mcp_catalog_entry_category" ON "mcp_catalog_entry" ("category", "official")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "IDX_mcp_catalog_entry_category"`);
    await q.query(`ALTER TABLE "mcp_catalog_entry" DROP COLUMN "official"`);
    await q.query(`ALTER TABLE "mcp_catalog_entry" DROP COLUMN "category"`);
  }
}
