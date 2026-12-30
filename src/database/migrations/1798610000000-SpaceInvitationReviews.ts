import { MigrationInterface, QueryRunner } from 'typeorm';

export class SpaceInvitationReviews1798610000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE space_invite_review (
      id uuid PRIMARY KEY, space_id varchar(64) NOT NULL REFERENCES space(id) ON DELETE CASCADE,
      requester integer NOT NULL, reviewer integer NOT NULL, target integer NOT NULL,
      requester_membership integer NOT NULL, reviewer_membership integer NOT NULL,
      role text NOT NULL CHECK(role IN ('editor','viewer')),
      state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','withdrawn')),
      created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
      decided_at timestamptz, CHECK(requester<>reviewer AND target<>requester AND target<>reviewer)
    )`);
    await q.query(
      'CREATE INDEX invite_reviewer ON space_invite_review(reviewer,created_at DESC)',
    );
    await q.query(
      'CREATE INDEX invite_requester ON space_invite_review(requester,created_at DESC)',
    );
    await q.query(
      'CREATE INDEX invite_space ON space_invite_review(space_id,target)',
    );
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE space_invite_review');
  }
}
