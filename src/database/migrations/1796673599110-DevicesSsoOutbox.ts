import { MigrationInterface, QueryRunner } from 'typeorm';

export class DevicesSsoOutbox1796673599110 implements MigrationInterface {
  name = 'DevicesSsoOutbox1796673599110';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "device" ("id" SERIAL NOT NULL, "deviceId" character varying(128) NOT NULL, "name" character varying(200) NOT NULL, "platform" character varying(50) NOT NULL, "status" character varying(16) NOT NULL DEFAULT 'active', "registeredAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastSeenAt" TIMESTAMP WITH TIME ZONE, "revokedAt" TIMESTAMP WITH TIME ZONE, "userId" integer NOT NULL, CONSTRAINT "PK_2dc10972aa4e27c01378dad2c72" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_6fe2df6e1c34fc6c18c786ca26" ON "device" ("deviceId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_9eb58b0b777dbc2864820228eb" ON "device" ("userId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "outbox_event" ("id" uuid NOT NULL, "topic" character varying(200) NOT NULL, "key" character varying(200) NOT NULL, "payload" jsonb NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "publishedAt" TIMESTAMP WITH TIME ZONE, "attempts" integer NOT NULL DEFAULT '0', "lastError" text, CONSTRAINT "PK_cc0c9e40998e45ecfc5e313429d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_50693492ebbfa1ce64b7e1893e" ON "outbox_event" ("publishedAt", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE TABLE "audit_record" ("id" BIGSERIAL NOT NULL, "at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "actor" character varying(200) NOT NULL, "action" character varying(100) NOT NULL, "subjectType" character varying(50) NOT NULL, "subjectId" character varying(300) NOT NULL, "reason" text, "details" jsonb NOT NULL DEFAULT '{}', CONSTRAINT "PK_2c07dcda4cbae68f1cbbe6d7426" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_0775eaec78aa8d9f65b4b22288" ON "audit_record" ("subjectType", "subjectId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD "allowRoots" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD "allowWrite" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD "uploadFileTypes" text array NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD "ssoSubject" character varying`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD "phone" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD "notificationChannel" character varying(16) NOT NULL DEFAULT 'email'`,
    );
    await queryRunner.query(`ALTER TABLE "session" ADD "deviceId" integer`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_650fbfa35921c1c1582c10fb3c" ON "user" ("ssoSubject") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_c57e995074bf9afc1a2953d232" ON "session" ("deviceId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "device" ADD CONSTRAINT "FK_9eb58b0b777dbc2864820228ebc" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "session" ADD CONSTRAINT "FK_c57e995074bf9afc1a2953d2329" FOREIGN KEY ("deviceId") REFERENCES "device"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "session" DROP CONSTRAINT "FK_c57e995074bf9afc1a2953d2329"`,
    );
    await queryRunner.query(
      `ALTER TABLE "device" DROP CONSTRAINT "FK_9eb58b0b777dbc2864820228ebc"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_c57e995074bf9afc1a2953d232"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_650fbfa35921c1c1582c10fb3c"`,
    );
    await queryRunner.query(`ALTER TABLE "session" DROP COLUMN "deviceId"`);
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN "notificationChannel"`,
    );
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "phone"`);
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "ssoSubject"`);
    await queryRunner.query(`ALTER TABLE "role" DROP COLUMN "uploadFileTypes"`);
    await queryRunner.query(`ALTER TABLE "role" DROP COLUMN "allowWrite"`);
    await queryRunner.query(`ALTER TABLE "role" DROP COLUMN "allowRoots"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_0775eaec78aa8d9f65b4b22288"`,
    );
    await queryRunner.query(`DROP TABLE "audit_record"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_50693492ebbfa1ce64b7e1893e"`,
    );
    await queryRunner.query(`DROP TABLE "outbox_event"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_9eb58b0b777dbc2864820228eb"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_6fe2df6e1c34fc6c18c786ca26"`,
    );
    await queryRunner.query(`DROP TABLE "device"`);
  }
}
