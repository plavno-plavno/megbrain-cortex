import { InternalServerErrorException } from '@nestjs/common';
import { Not } from 'typeorm';
import { SessionService } from './session.service';

/**
 * PN-86. Deleting a session is the only revocation this application has, and
 * this method never deleted one. It wrote the `id` key whatever it had been
 * given —
 *
 *   id: criteria.id ? criteria.id : excludeId ? Not(excludeId) : undefined
 *
 * — so a caller naming only the user, which is the password reset path, sent
 * `{ user: { id }, id: undefined }` to the repository. TypeORM keeps that key
 * (normalisation is off by default) and compares against NULL, so the
 * statement matched no row and reported success.
 *
 * The tests are about the criterion that reaches the repository, because that
 * is where the defect was: not what the callers meant, but what was asked of
 * the database.
 */
describe('SessionService.softDelete', () => {
  let repository: { softDelete: jest.Mock };
  let service: SessionService;

  beforeEach(() => {
    repository = { softDelete: jest.fn(() => Promise.resolve(undefined)) };
    service = new SessionService(repository as any);
  });

  it('deletes the one session named by id', async () => {
    await service.softDelete({ id: 42 });

    expect(repository.softDelete).toHaveBeenCalledWith({ id: 42 });
  });

  it('deletes every session of a user without adding an id nobody asked for', async () => {
    await service.softDelete({ user: { id: 7 } });

    // toStrictEqual rather than toHaveBeenCalledWith: the defect is a key
    // whose value is undefined, and the looser comparison treats a criterion
    // carrying `id: undefined` as equal to one without it — while the database
    // does not, which is the whole of this ticket.
    const [criteria] = repository.softDelete.mock.calls[0];
    expect(criteria).toStrictEqual({ user: { id: 7 } });
    expect('id' in criteria).toBe(false);
  });

  it('keeps the session that asked when a user and an exclusion are given', async () => {
    await service.softDelete({ user: { id: 7 }, excludeId: 42 });

    expect(repository.softDelete).toHaveBeenCalledWith({
      user: { id: 7 },
      id: Not(42),
    });
  });

  it('prefers the named session over the exclusion, as it always has', async () => {
    await service.softDelete({ id: 42, excludeId: 43 });

    expect(repository.softDelete).toHaveBeenCalledWith({ id: 42 });
  });

  it('refuses an exclusion with no user, which would end everyone’s sessions', async () => {
    await expect(service.softDelete({ excludeId: 42 })).rejects.toThrow(
      InternalServerErrorException,
    );

    expect(repository.softDelete).not.toHaveBeenCalled();
  });

  it('refuses a criterion that names nothing at all', async () => {
    await expect(service.softDelete({})).rejects.toThrow(
      InternalServerErrorException,
    );

    expect(repository.softDelete).not.toHaveBeenCalled();
  });

  it('findActiveMeta executes a single lightweight query on session without joins', async () => {
    const query = jest.fn().mockResolvedValue([
      {
        id: 42,
        userId: 7,
        channel: 'mcp',
        clientId: 'cli-1',
        lastSeenAt: '2026-12-17T12:00:00.000Z',
      },
    ]);
    const svc = new SessionService({
      manager: { query },
    } as any);

    const meta = await svc.findActiveMeta(42);
    expect(meta).toEqual({
      id: 42,
      userId: 7,
      channel: 'mcp',
      clientId: 'cli-1',
      lastSeenAt: new Date('2026-12-17T12:00:00.000Z'),
    });
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, [number]];
    expect(sql).toContain('FROM "session"');
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(sql).not.toMatch(/JOIN/i);
    expect(params).toEqual([42]);
  });
});
