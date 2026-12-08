import { MigrationInterface, QueryRunner } from 'typeorm';

export class ConnectionKind1796718175692 implements MigrationInterface {
  name = 'ConnectionKind1796718175692';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "connection" ADD "kind" character varying(20) NOT NULL DEFAULT 'mcp'`,
    );
    await queryRunner.query(
      `ALTER TABLE "connection" ADD "engine" character varying(30)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "connection" DROP COLUMN "engine"`);
    await queryRunner.query(`ALTER TABLE "connection" DROP COLUMN "kind"`);
  }
}
