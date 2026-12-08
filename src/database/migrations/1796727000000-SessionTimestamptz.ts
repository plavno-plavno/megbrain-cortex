import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Время сессии — с часовым поясом: `timestamp` без пояса хранит UTC (часовой пояс базы), но драйвер читает
 * его как местное время процесса, и время входа в консоли сдвигалось на смещение сервера.
 */
export class SessionTimestamptz1796727000000 implements MigrationInterface {
  name = 'SessionTimestamptz1796727000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "session" ALTER COLUMN "createdAt" TYPE TIMESTAMP WITH TIME ZONE USING "createdAt" AT TIME ZONE 'UTC'`,
    );
    await q.query(
      `ALTER TABLE "session" ALTER COLUMN "deletedAt" TYPE TIMESTAMP WITH TIME ZONE USING "deletedAt" AT TIME ZONE 'UTC'`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "session" ALTER COLUMN "deletedAt" TYPE TIMESTAMP USING "deletedAt" AT TIME ZONE 'UTC'`,
    );
    await q.query(
      `ALTER TABLE "session" ALTER COLUMN "createdAt" TYPE TIMESTAMP USING "createdAt" AT TIME ZONE 'UTC'`,
    );
  }
}
