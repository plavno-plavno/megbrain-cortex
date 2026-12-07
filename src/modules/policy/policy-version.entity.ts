import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Версия политики клиента (design, решение 5): монотонный счётчик установки. Одна строка `id = 1`.
 * Растёт в той же транзакции, что и изменение ролей, прав, реестров, статусов агентов и пользователей.
 */
@Entity({ name: 'policy_version' })
export class PolicyVersion {
  @PrimaryColumn({ type: 'int' })
  id: number;

  @Column({
    type: 'bigint',
    transformer: { to: (v: number) => v, from: (v: string) => Number(v) },
  })
  value: number;
}
