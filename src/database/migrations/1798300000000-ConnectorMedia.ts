import type { MigrationInterface, QueryRunner } from 'typeorm';
export class ConnectorMedia1798300000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      "ALTER TABLE connector_source ADD COLUMN media text[] NOT NULL DEFAULT '{}'",
    );
  }
  async down(q: QueryRunner) {
    await q.query('ALTER TABLE connector_source DROP COLUMN media');
  }
}
