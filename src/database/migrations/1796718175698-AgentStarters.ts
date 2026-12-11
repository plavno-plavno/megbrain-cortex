import { MigrationInterface, QueryRunner } from 'typeorm';

/** Agent sample prompts from the builder (builder concept 5.9): stored alongside the agent, not in the spec. */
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
