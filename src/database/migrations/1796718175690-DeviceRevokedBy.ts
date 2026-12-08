import { MigrationInterface, QueryRunner } from 'typeorm';

export class DeviceRevokedBy1796718175690 implements MigrationInterface {
  name = 'DeviceRevokedBy1796718175690';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "device" ADD "revokedBy" character varying(200)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "device" DROP COLUMN "revokedBy"`);
  }
}
