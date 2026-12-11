import { MigrationInterface, QueryRunner } from 'typeorm';

/** Catalog of remote MCP servers for the connection wizard. */
export class McpCatalog1796718175694 implements MigrationInterface {
  name = 'McpCatalog1796718175694';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE "mcp_catalog_entry" (
      "id" SERIAL NOT NULL,
      "name" character varying(300) NOT NULL,
      "title" character varying(300) NOT NULL,
      "description" text NOT NULL DEFAULT '',
      "url" character varying(1000) NOT NULL,
      "websiteUrl" character varying(1000),
      "headers" jsonb NOT NULL DEFAULT '[]',
      "version" character varying(100),
      "source" character varying(30) NOT NULL DEFAULT 'registry',
      "publishedAt" TIMESTAMP WITH TIME ZONE,
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_mcp_catalog_entry" PRIMARY KEY ("id"))`);
    await q.query(
      `CREATE UNIQUE INDEX "IDX_mcp_catalog_entry_name" ON "mcp_catalog_entry" ("name")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "mcp_catalog_entry"`);
  }
}
