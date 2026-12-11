import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session timestamps with timezone: `timestamp` without tz stores UTC (database timezone), but the driver reads
 * it as the process local time, shifting login times in the console by the server offset.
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
