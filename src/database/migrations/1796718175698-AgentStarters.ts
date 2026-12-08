import { MigrationInterface, QueryRunner } from 'typeorm';

/** Примеры запросов агента из конструктора (концепт конструктора 5.9): хранятся рядом с агентом, не в спеке. */
export class AgentStarters1796718175698 implements MigrationInterface {
  name = 'AgentStarters1796718175698';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "agent" ADD "starters" jsonb NOT NULL DEFAULT '[]'`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "agent" DROP COLUMN "starters"`);
  }
}
