import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MeridianConnectors1798100000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      'CREATE TABLE connector_policy (tenant text PRIMARY KEY, rules jsonb NOT NULL)',
    );
    await q.query(`CREATE TABLE connector_source (
      id uuid PRIMARY KEY, tenant text NOT NULL, owner text NOT NULL, audience text NOT NULL,
      connection text NOT NULL, mode text NOT NULL, "telegramUser" text NOT NULL, chat text NOT NULL,
      days integer NOT NULL, since timestamptz NOT NULL, state text NOT NULL, permit uuid, until timestamptz,
      evidence jsonb, "externalModels" boolean NOT NULL DEFAULT false
    )`);
    await q.query(
      'CREATE INDEX connector_owner ON connector_source(tenant, owner, audience)',
    );
    await q.query(
      "CREATE UNIQUE INDEX connector_live ON connector_source(tenant,connection,chat,audience) WHERE state NOT IN ('revoked','deleted')",
    );
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE connector_source, connector_policy');
  }
}
