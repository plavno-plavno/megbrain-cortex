import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

/** Tenant policy version (task 2.7). */
@Injectable()
export class PolicyVersionService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Current version. */
  async current(manager: EntityManager = this.ds.manager): Promise<number> {
    const rows: { value: string }[] = await manager.query(
      'SELECT value FROM policy_version WHERE id = 1',
    );
    return Number(rows[0]?.value ?? 0);
  }

  /**
   * Increment the version. Called inside a mutation transaction so the version and change commit
   * together; concurrent mutations are serialized by a row lock.
   */
  async bump(manager: EntityManager): Promise<number> {
    const rows: [{ value: string }[], number] | { value: string }[] =
      await manager.query(
        'UPDATE policy_version SET value = value + 1 WHERE id = 1 RETURNING value',
      );
    const list = Array.isArray(rows[0]) ? rows[0] : rows;
    return Number((list as { value: string }[])[0].value);
  }
}
