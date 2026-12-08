import { MigrationInterface, QueryRunner } from 'typeorm';

/** Разговор с помощником конструктора: свой у каждого администратора по каждому агенту, удаляется вместе с агентом. */
export class AgentAssistantChat1796725000000 implements MigrationInterface {
  name = 'AgentAssistantChat1796725000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE "agent_assistant_chat" ("agentId" character varying(100) NOT NULL, "userId" integer NOT NULL, "messages" jsonb NOT NULL, "lines" jsonb NOT NULL, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_agent_assistant_chat" PRIMARY KEY ("agentId", "userId"), CONSTRAINT "FK_agent_assistant_chat_agent" FOREIGN KEY ("agentId") REFERENCES "agent"("id") ON DELETE CASCADE)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "agent_assistant_chat"`);
  }
}
