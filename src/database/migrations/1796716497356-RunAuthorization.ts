import { MigrationInterface, QueryRunner } from 'typeorm';

export class RunAuthorization1796716497356 implements MigrationInterface {
  name = 'RunAuthorization1796716497356';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "tenant_policy" ("id" integer NOT NULL DEFAULT '1', "deniedTools" text array NOT NULL DEFAULT '{}', "maxSteps" integer, "maxTokens" integer, "maxRunSeconds" integer, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_8024589f6299acfefe82b132a45" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "run_grant" ("runId" character varying(200) NOT NULL, "userId" integer NOT NULL, "agentId" character varying(100) NOT NULL, "version" integer NOT NULL, "parentRunId" character varying(200), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b8692665d185c23ffef53968c59" PRIMARY KEY ("runId"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "run_permission_set" ("id" SERIAL NOT NULL, "runId" character varying(200) NOT NULL, "hash" character varying(80) NOT NULL, "tools" jsonb NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_9ab4f435b4b0d0b69c4e276c41c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_acb550bb6aaa07a7ec89dde2f7" ON "run_permission_set" ("runId", "hash") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_acb550bb6aaa07a7ec89dde2f7"`,
    );
    await queryRunner.query(`DROP TABLE "run_permission_set"`);
    await queryRunner.query(`DROP TABLE "run_grant"`);
    await queryRunner.query(`DROP TABLE "tenant_policy"`);
  }
}
