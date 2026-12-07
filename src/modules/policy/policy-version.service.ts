import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

/** Версия политики клиента (задача 2.7). */
@Injectable()
export class PolicyVersionService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Текущая версия. */
  async current(manager: EntityManager = this.ds.manager): Promise<number> {
    const rows: { value: string }[] = await manager.query(
      'SELECT value FROM policy_version WHERE id = 1',
    );
    return Number(rows[0]?.value ?? 0);
  }

  /**
   * Увеличить версию. Вызывается внутри транзакции изменения — так версия и изменение фиксируются
   * вместе; конкурирующие изменения сериализуются блокировкой строки.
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
