import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Tenant policy version (design, decision 5): monotonic installation counter. Single row `id = 1`.
 * Incremented in the same transaction as changes to roles, permissions, registries, and agent/user statuses.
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
