import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UserAvatar1798500000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE user_avatar (
      user_id integer PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
      google_picture varchar(4096),
      custom_picture varchar(4096)
    )`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE user_avatar');
  }
}
