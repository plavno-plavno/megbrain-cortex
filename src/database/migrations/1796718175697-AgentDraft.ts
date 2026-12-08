import { MigrationInterface, QueryRunner } from 'typeorm';

/** Конструктор агентов: черновик агента (не больше одного) и источник версий агента (design agent-builder, решения 1, 6). */
export class AgentDraft1796718175697 implements MigrationInterface {
  name = 'AgentDraft1796718175697';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "agent" ADD "source" character varying(10) NOT NULL DEFAULT 'ci'`,
    );
    await q.query(`CREATE TABLE "agent_draft" (
      "agentId" character varying(100) NOT NULL,
      "spec" jsonb NOT NULL,
      "texts" jsonb NOT NULL,
      "meta" jsonb NOT NULL,
      "state" character varying(10) NOT NULL DEFAULT 'draft',
      "revision" integer NOT NULL DEFAULT 1,
      "baseVersion" integer,
      "submittedBy" character varying(200),
      "note" text,
      "reviewNote" text,
      "updatedBy" character varying(200) NOT NULL,
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_agent_draft" PRIMARY KEY ("agentId"),
      CONSTRAINT "FK_agent_draft_agent" FOREIGN KEY ("agentId") REFERENCES "agent"("id") ON DELETE CASCADE)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "agent_draft"`);
    await q.query(`ALTER TABLE "agent" DROP COLUMN "source"`);
  }
}
