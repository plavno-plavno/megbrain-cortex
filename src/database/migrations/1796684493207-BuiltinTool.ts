import { MigrationInterface, QueryRunner } from 'typeorm';

export class BuiltinTool1796684493207 implements MigrationInterface {
  name = 'BuiltinTool1796684493207';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "builtin_tool" ("id" SERIAL NOT NULL, "name" character varying(100) NOT NULL, "version" integer NOT NULL, "queue" character varying(20) NOT NULL, "description" text NOT NULL DEFAULT '', "riskClass" character varying(20), "release" character varying(200) NOT NULL, "registeredAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_fcf577913076e3257199223b465" UNIQUE ("name", "version"), CONSTRAINT "PK_67b27acccfc7e514eb56c64d5f2" PRIMARY KEY ("id"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "builtin_tool"`);
  }
}
