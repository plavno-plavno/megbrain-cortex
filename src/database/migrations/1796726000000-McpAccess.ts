import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Доступ через MCP (cortex-mcp-server, задача 1.1): динамически зарегистрированные OAuth-клиенты,
 * их согласия и пометка сессий, выданных MCP-клиентам.
 */
export class McpAccess1796726000000 implements MigrationInterface {
  name = 'McpAccess1796726000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE "oauth_client" ("id" character varying(64) NOT NULL, "name" character varying(200) NOT NULL, "redirectUris" jsonb NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastUsedAt" TIMESTAMP WITH TIME ZONE, "revokedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_oauth_client" PRIMARY KEY ("id"))`,
    );
    await q.query(
      `CREATE TABLE "oauth_consent" ("clientId" character varying(64) NOT NULL, "userId" integer NOT NULL, "grantedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_oauth_consent" PRIMARY KEY ("clientId", "userId"), CONSTRAINT "FK_oauth_consent_client" FOREIGN KEY ("clientId") REFERENCES "oauth_client"("id") ON DELETE CASCADE)`,
    );
    await q.query(
      `ALTER TABLE "session" ADD "clientId" character varying(64), ADD "channel" character varying(16), ADD "lastSeenAt" TIMESTAMP WITH TIME ZONE`,
    );
    await q.query(
      `CREATE INDEX "IDX_session_channel" ON "session" ("channel") WHERE "channel" IS NOT NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "IDX_session_channel"`);
    await q.query(
      `ALTER TABLE "session" DROP COLUMN "lastSeenAt", DROP COLUMN "channel", DROP COLUMN "clientId"`,
    );
    await q.query(`DROP TABLE "oauth_consent"`);
    await q.query(`DROP TABLE "oauth_client"`);
  }
}
