import { MigrationInterface, QueryRunner } from 'typeorm';

export class MailAccount1796681795737 implements MigrationInterface {
  name = 'MailAccount1796681795737';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "mail_account" ("id" SERIAL NOT NULL, "provider" character varying(16) NOT NULL, "address" character varying(320) NOT NULL, "state" character varying(16) NOT NULL DEFAULT 'connected', "secretPath" character varying(200) NOT NULL, "connectedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "userId" integer, CONSTRAINT "REL_28492ba4102e90ed4f24dbb12e" UNIQUE ("userId"), CONSTRAINT "PK_b5dd7c9332919b90763f84a6b17" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "mail_account" ADD CONSTRAINT "FK_28492ba4102e90ed4f24dbb12e4" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "mail_account" DROP CONSTRAINT "FK_28492ba4102e90ed4f24dbb12e4"`,
    );
    await queryRunner.query(`DROP TABLE "mail_account"`);
  }
}
