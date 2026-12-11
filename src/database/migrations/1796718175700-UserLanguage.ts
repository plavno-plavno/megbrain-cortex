import { MigrationInterface, QueryRunner } from 'typeorm';

/** System language selected by the user; null means default (Russian). */
export class UserLanguage1796718175700 implements MigrationInterface {
  name = 'UserLanguage1796718175700';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "user" ADD "language" character varying(5)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "user" DROP COLUMN "language"`);
  }
}
