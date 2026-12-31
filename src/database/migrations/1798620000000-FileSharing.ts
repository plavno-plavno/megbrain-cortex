import { MigrationInterface, QueryRunner } from 'typeorm';

export class FileSharing1798620000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE file_share (
        id uuid PRIMARY KEY, tenant text NOT NULL, org int NOT NULL, sender int NOT NULL,
        space_id text, membership int, file_id uuid NOT NULL, name text NOT NULL, size int NOT NULL,
        sha256 text NOT NULL, sensitivity text NOT NULL,
        mode text NOT NULL CHECK(mode IN ('internal','email','link')),
        recipient int, email text, message text NOT NULL DEFAULT '',
        state text NOT NULL CHECK(state IN ('pending','active','revoked','rejected')),
        reviewer int, approved_by int, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz,
        token_hash text UNIQUE, delivery text, sent_at timestamptz,
        code_hash text, code_deadline timestamptz, code_sent timestamptz, attempts int NOT NULL DEFAULT 0,
        checked_at timestamptz, read_at timestamptz,
        CHECK ( (mode='internal' AND recipient IS NOT NULL AND email IS NULL)
          OR (mode='email' AND recipient IS NULL AND email IS NOT NULL AND expires_at IS NOT NULL)
          OR (mode='link' AND recipient IS NULL AND expires_at IS NOT NULL))
      );
      CREATE INDEX file_share_sender ON file_share(tenant,sender,created_at DESC);
      CREATE INDEX file_share_receiver ON file_share(tenant,recipient,created_at DESC);
      CREATE INDEX file_share_reviewer ON file_share(tenant,reviewer,created_at DESC);
      CREATE TABLE file_share_ticket (
        digest text PRIMARY KEY, review boolean NOT NULL DEFAULT false, share_id uuid NOT NULL REFERENCES file_share ON DELETE CASCADE,
        expires_at timestamptz NOT NULL DEFAULT now()+interval '45 seconds'
      );
      CREATE INDEX file_ticket_expiry ON file_share_ticket(expires_at);
      CREATE TABLE file_share_event (
        id bigserial PRIMARY KEY, share_id uuid NOT NULL REFERENCES file_share ON DELETE CASCADE,
        actor int, kind text NOT NULL, at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX file_share_history ON file_share_event(share_id,at DESC);
      CREATE TABLE file_share_policy (
        tenant text PRIMARY KEY, links boolean NOT NULL DEFAULT false,
        domains text[] NOT NULL DEFAULT '{}', max_days integer NOT NULL DEFAULT 30
      );
    `);
  }
  async down(q: QueryRunner) {
    await q.query(
      'DROP TABLE file_share_ticket, file_share_event, file_share, file_share_policy',
    );
  }
}
