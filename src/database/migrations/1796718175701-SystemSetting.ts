import { MigrationInterface, QueryRunner } from 'typeorm';

/** Настройки системы «ключ → значение» (модель встроенного помощника cortex и следующие). */
export class SystemSetting1796718175701 implements MigrationInterface {
  name = 'SystemSetting1796718175701';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE "system_setting" ("key" character varying(100) NOT NULL, "value" jsonb NOT NULL, "updatedBy" character varying(64), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_system_setting" PRIMARY KEY ("key"))`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "system_setting"`);
  }
}
