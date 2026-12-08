import { MigrationInterface, QueryRunner } from 'typeorm';

/** Иконка сервера из реестра MCP (адрес; картинку отдаёт cortex через себя). */
export class McpCatalogIcon1796718175695 implements MigrationInterface {
  name = 'McpCatalogIcon1796718175695';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "mcp_catalog_entry" ADD "iconUrl" character varying(1000)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "mcp_catalog_entry" DROP COLUMN "iconUrl"`);
  }
}
