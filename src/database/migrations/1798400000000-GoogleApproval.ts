import type { MigrationInterface, QueryRunner } from 'typeorm';

export class GoogleApproval1798400000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE google_access_request (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      subject text UNIQUE NOT NULL,
      email text NOT NULL,
      state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected')),
      requested_at timestamptz NOT NULL DEFAULT now(),
      decided_at timestamptz,
      decided_by integer
    )`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE google_access_request');
  }
}
