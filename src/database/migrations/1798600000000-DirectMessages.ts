import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DirectMessages1798600000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE direct_dialog (
      id serial PRIMARY KEY,
      tenant text NOT NULL,
      organization_id integer NOT NULL,
      low_id integer NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      high_id integer NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      last_seq integer NOT NULL DEFAULT 0,
      low_read integer NOT NULL DEFAULT 0,
      high_read integer NOT NULL DEFAULT 0,
      last_at timestamptz,
      CHECK (low_id < high_id),
      UNIQUE (tenant, organization_id, low_id, high_id)
    )`);
    await q.query(
      'CREATE INDEX direct_high ON direct_dialog (tenant, organization_id, high_id)',
    );
    await q.query(`CREATE TABLE direct_message (
      dialog_id integer NOT NULL REFERENCES direct_dialog(id) ON DELETE CASCADE,
      seq integer NOT NULL,
      sender_id integer NOT NULL,
      client_id uuid NOT NULL,
      body text NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
      sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(dialog_id, seq),
      UNIQUE(dialog_id, sender_id, client_id)
    )`);
    await q.query(
      'CREATE INDEX direct_incoming ON direct_message(dialog_id, sender_id, seq)',
    );
  }

  async down(q: QueryRunner) {
    await q.query('DROP TABLE direct_message, direct_dialog');
  }
}
