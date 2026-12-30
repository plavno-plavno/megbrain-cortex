import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecurringTasks1798200000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE recurring_task (
      tenant varchar(100) NOT NULL, id varchar(200) NOT NULL, owner_id integer NOT NULL,
      revision bigint NOT NULL, report jsonb NOT NULL, history jsonb NOT NULL DEFAULT '[]',
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant, id)
    )`);
    await q.query(
      'CREATE INDEX recurring_owner ON recurring_task (tenant,owner_id,updated_at DESC)',
    );
    await q.query(`CREATE INDEX recurring_event ON recurring_task (tenant,(report#>>'{source,name}'),(report#>>'{source,object}'))
      WHERE report#>>'{trigger,kind}'='event'`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE recurring_task');
  }
}
