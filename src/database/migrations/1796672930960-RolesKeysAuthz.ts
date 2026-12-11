import { MigrationInterface, QueryRunner } from 'typeorm';

export class RolesKeysAuthz1796672930960 implements MigrationInterface {
  name = 'RolesKeysAuthz1796672930960';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" DROP CONSTRAINT "FK_c28e52f758e7bbc53828db92194"`,
    );
    await queryRunner.query(
      `CREATE TABLE "technical_account" ("id" SERIAL NOT NULL, "name" character varying(100) NOT NULL, "tokenHash" character(64) NOT NULL, "permissions" text array NOT NULL DEFAULT '{}', "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "disabledAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "UQ_3f8e61809d9ee13b30eae592fd1" UNIQUE ("name"), CONSTRAINT "UQ_61beccf361b729ea2ccb618c647" UNIQUE ("tokenHash"), CONSTRAINT "PK_dd9778245f7766a33ab159876ba" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "policy_version" ("id" integer NOT NULL, "value" bigint NOT NULL, CONSTRAINT "PK_3f434bba531e04026bd90fcf7c5" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "signing_key" ("kid" character varying(64) NOT NULL, "purpose" character varying(16) NOT NULL, "publicJwk" jsonb NOT NULL, "privateKeyEnc" text NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "retiredAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_00d7e305393ab903d6eb06c11f9" PRIMARY KEY ("kid"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_b00a2f3b7d083b2d365d9b92eb" ON "signing_key" ("purpose", "retiredAt") `,
    );
    await queryRunner.query(
      `CREATE TABLE "authz_grant" ("id" SERIAL NOT NULL, "permission" character varying(300) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "roleId" integer NOT NULL, CONSTRAINT "PK_e6505b8f109aaa430b71a7ea48c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_1c8c477eceb13355db44532171" ON "authz_grant" ("roleId", "permission") `,
    );
    await queryRunner.query(
      `CREATE TABLE "user_role" ("userId" integer NOT NULL, "roleId" integer NOT NULL, CONSTRAINT "PK_7b4e17a669299579dfa55a3fc35" PRIMARY KEY ("userId", "roleId"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ab40a6f0cd7d3ebfcce082131f" ON "user_role" ("userId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_dba55ed826ef26b5b22bd39409" ON "user_role" ("roleId") `,
    );
    // Migrate the legacy single role to a many-to-many relation (task 2.3).
    await queryRunner.query(
      `INSERT INTO "user_role" ("userId", "roleId") SELECT "id", "roleId" FROM "user" WHERE "roleId" IS NOT NULL`,
    );
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "roleId"`);
    // Installation policy version (task 2.7).
    await queryRunner.query(
      `INSERT INTO "policy_version" ("id", "value") VALUES (1, 1)`,
    );
    await queryRunner.query(
      `ALTER TABLE "authz_grant" ADD CONSTRAINT "FK_fa62867b082479660cd0aa5a383" FOREIGN KEY ("roleId") REFERENCES "role"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_role" ADD CONSTRAINT "FK_ab40a6f0cd7d3ebfcce082131fd" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_role" ADD CONSTRAINT "FK_dba55ed826ef26b5b22bd39409b" FOREIGN KEY ("roleId") REFERENCES "role"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_role" DROP CONSTRAINT "FK_dba55ed826ef26b5b22bd39409b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_role" DROP CONSTRAINT "FK_ab40a6f0cd7d3ebfcce082131fd"`,
    );
    await queryRunner.query(
      `ALTER TABLE "authz_grant" DROP CONSTRAINT "FK_fa62867b082479660cd0aa5a383"`,
    );
    await queryRunner.query(`ALTER TABLE "user" ADD "roleId" integer`);
    // Down migration: keep a single role — the one with the lowest ID.
    await queryRunner.query(
      `UPDATE "user" u SET "roleId" = (SELECT min(ur."roleId") FROM "user_role" ur WHERE ur."userId" = u."id")`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_dba55ed826ef26b5b22bd39409"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_ab40a6f0cd7d3ebfcce082131f"`,
    );
    await queryRunner.query(`DROP TABLE "user_role"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_1c8c477eceb13355db44532171"`,
    );
    await queryRunner.query(`DROP TABLE "authz_grant"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_b00a2f3b7d083b2d365d9b92eb"`,
    );
    await queryRunner.query(`DROP TABLE "signing_key"`);
    await queryRunner.query(`DROP TABLE "policy_version"`);
    await queryRunner.query(`DROP TABLE "technical_account"`);
    await queryRunner.query(
      `ALTER TABLE "user" ADD CONSTRAINT "FK_c28e52f758e7bbc53828db92194" FOREIGN KEY ("roleId") REFERENCES "role"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }
}
