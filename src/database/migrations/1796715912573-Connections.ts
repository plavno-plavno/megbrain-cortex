import { MigrationInterface, QueryRunner } from 'typeorm';

export class Connections1796715912573 implements MigrationInterface {
  name = 'Connections1796715912573';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "connection" ("id" character varying(64) NOT NULL, "title" character varying(200) NOT NULL DEFAULT '', "url" character varying(2000) NOT NULL, "transport" character varying(30) NOT NULL, "authMode" character varying(30) NOT NULL, "secretRef" character varying(500), "status" character varying(10) NOT NULL DEFAULT 'open', "toolsRefreshedAt" TIMESTAMP WITH TIME ZONE, "lastError" text, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_be611ce8b8cf439091c82a334b2" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "connection_tool" ("id" SERIAL NOT NULL, "name" character varying(200) NOT NULL, "description" text NOT NULL DEFAULT '', "inputSchema" jsonb NOT NULL DEFAULT '{}', "riskClass" character varying(20), "missing" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "connectionId" character varying(64) NOT NULL, CONSTRAINT "UQ_fcf9ba8189e3b8ca02b447f8343" UNIQUE ("connectionId", "name"), CONSTRAINT "PK_62629624048590b3c5883c27f34" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "connection_tool" ADD CONSTRAINT "FK_10ced96738351097408039bf4b3" FOREIGN KEY ("connectionId") REFERENCES "connection"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "connection_tool" DROP CONSTRAINT "FK_10ced96738351097408039bf4b3"`,
    );
    await queryRunner.query(`DROP TABLE "connection_tool"`);
    await queryRunner.query(`DROP TABLE "connection"`);
  }
}
