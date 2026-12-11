import { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentCatalog1796716140748 implements MigrationInterface {
  name = 'AgentCatalog1796716140748';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "agent" ("id" character varying(100) NOT NULL, "title" character varying(200) NOT NULL, "description" text NOT NULL DEFAULT '', "status" character varying(10) NOT NULL DEFAULT 'active', "currentVersion" integer, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "ownerId" integer NOT NULL, CONSTRAINT "PK_1000e989398c5d4ed585cf9a46f" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "agent_version" ("id" SERIAL NOT NULL, "version" integer NOT NULL, "spec" text NOT NULL, "uploadedBy" character varying(200) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "agentId" character varying(100) NOT NULL, CONSTRAINT "UQ_6ba993e41c839c6fc6d547b2340" UNIQUE ("agentId", "version"), CONSTRAINT "PK_532d83e136e29f3c48161cb2f1b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD "maxSteps" integer NOT NULL DEFAULT '200'`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD "maxTokens" integer NOT NULL DEFAULT '5000000'`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD "maxRunSeconds" integer NOT NULL DEFAULT '14400'`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD "spaceQuotaBytes" bigint NOT NULL DEFAULT '5368709120'`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent" ADD CONSTRAINT "FK_bd023b044232bc5e4f21b8e94cf" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_version" ADD CONSTRAINT "FK_10af2b0fa264665c95523e59a76" FOREIGN KEY ("agentId") REFERENCES "agent"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // Agent version is immutable (agent-catalog, "Version immutability"): row updates are forbidden at the database level.
    await queryRunner.query(
      `CREATE FUNCTION agent_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'agent_version is immutable'; END $$`,
    );
    await queryRunner.query(
      `CREATE TRIGGER agent_version_no_update BEFORE UPDATE ON "agent_version" FOR EACH ROW EXECUTE FUNCTION agent_version_immutable()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS agent_version_no_update ON "agent_version"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS agent_version_immutable()`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_version" DROP CONSTRAINT "FK_10af2b0fa264665c95523e59a76"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent" DROP CONSTRAINT "FK_bd023b044232bc5e4f21b8e94cf"`,
    );
    await queryRunner.query(`ALTER TABLE "role" DROP COLUMN "spaceQuotaBytes"`);
    await queryRunner.query(`ALTER TABLE "role" DROP COLUMN "maxRunSeconds"`);
    await queryRunner.query(`ALTER TABLE "role" DROP COLUMN "maxTokens"`);
    await queryRunner.query(`ALTER TABLE "role" DROP COLUMN "maxSteps"`);
    await queryRunner.query(`DROP TABLE "agent_version"`);
    await queryRunner.query(`DROP TABLE "agent"`);
  }
}
