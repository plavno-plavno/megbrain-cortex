import { MigrationInterface, QueryRunner } from 'typeorm';

/** Настройки системы: подключения к LLM (ключ — в vault, здесь ссылка). */
export class LlmConnection1796718175699 implements MigrationInterface {
  name = 'LlmConnection1796718175699';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE "llm_connection" (
      "id" character varying(64) NOT NULL,
      "title" character varying(200) NOT NULL,
      "kind" character varying(30) NOT NULL,
      "baseUrl" character varying(1000) NOT NULL,
      "secretRef" character varying(500),
      "models" jsonb NOT NULL DEFAULT '[]',
      "isDefault" boolean NOT NULL DEFAULT false,
      "defaultModel" character varying(200),
      "status" character varying(10) NOT NULL DEFAULT 'open',
      "checkedAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_llm_connection" PRIMARY KEY ("id"))`);
    // Подключение по умолчанию — не больше одного.
    await q.query(
      `CREATE UNIQUE INDEX "IDX_llm_connection_default" ON "llm_connection" ("isDefault") WHERE "isDefault"`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "llm_connection"`);
  }
}
