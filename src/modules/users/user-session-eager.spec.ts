import { getMetadataArgsStorage } from 'typeorm';
import { Session } from '@modules/session/entities/session.entity';
import { User } from './entities/user.entity';

describe('User and Session entity relation metadata (no eager cascades)', () => {
  it('User has zero eager: true relations', () => {
    const relations = getMetadataArgsStorage().relations.filter(
      (r) => r.target === User,
    );
    expect(relations.length).toBeGreaterThanOrEqual(4);
    const eager = relations.filter((r) => r.options?.eager === true);
    expect(eager).toEqual([]);
  });

  it('Session has zero eager: true relations', () => {
    const relations = getMetadataArgsStorage().relations.filter(
      (r) => r.target === Session,
    );
    expect(relations.length).toBeGreaterThanOrEqual(2);
    const eager = relations.filter((r) => r.options?.eager === true);
    expect(eager).toEqual([]);
  });
});
