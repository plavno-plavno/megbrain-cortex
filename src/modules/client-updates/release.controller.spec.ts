import { EventEmitter } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyReply } from 'fastify';
import { ReleaseController } from './release.controller';

describe('public release signal', () => {
  const original = process.env.MERIDIAN_UPDATE_FEED;
  let root: string;
  let service: ReleaseController;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'feed-'));
    process.env.MERIDIAN_UPDATE_FEED = root;
    mkdirSync(join(root, '45.7.0'));
    service = new ReleaseController();
    service.onModuleInit();
  });
  afterEach(() => {
    service.onModuleDestroy();
    rmSync(root, { recursive: true, force: true });
    if (original === undefined) delete process.env.MERIDIAN_UPDATE_FEED;
    else process.env.MERIDIAN_UPDATE_FEED = original;
  });
  it('wakes all waiting clients on atomic publication and catches up a reconnect', async () => {
    const raw = new EventEmitter();
    const reply = { raw } as unknown as FastifyReply;
    const first = await service.changes(undefined, reply);
    const one = service.changes(first.revision, reply);
    const two = service.changes(first.revision, reply);
    const path = join(root, '45.7.0', 'latest.json');
    writeFileSync(path + '.tmp', '{}');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(raw.listenerCount('close')).toBe(2);
    renameSync(path + '.tmp', path);
    const next = await one;
    expect(next).not.toEqual(first);
    expect(await two).toEqual(next);
    expect(raw.listenerCount('close')).toBe(0);
    expect((await service.changes(first.revision, reply)).revision).not.toBe(
      first.revision,
    );
  });
  it('cleans up a disconnected waiter', async () => {
    const raw = new EventEmitter();
    const reply = { raw } as unknown as FastifyReply;
    const first = await service.changes(undefined, reply);
    const waiting = service.changes(first.revision, reply);
    raw.emit('close');
    expect(await waiting).toEqual(first);
    expect(raw.listenerCount('close')).toBe(0);
  });
  it('falls back when the host does not serve a feed', async () => {
    service.onModuleDestroy();
    process.env.MERIDIAN_UPDATE_FEED = '';
    await expect(
      service.changes(undefined, {} as unknown as FastifyReply),
    ).rejects.toThrow('Service Unavailable');
  });
});
