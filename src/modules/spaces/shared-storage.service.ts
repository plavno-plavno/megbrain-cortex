import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, MoreThan } from 'typeorm';
import { AllConfigType } from '@config/config.type';
import { Space } from './entities/space.entity';

const BATCH = 50;
const REFRESH_MS = 15 * 60_000;

// The committed Cortex rows are the durable list of desired storage scopes.
// Never hold a user's transaction open while waiting for the file service.
@Injectable()
export class SharedStorageService implements OnApplicationBootstrap {
  private readonly log = new Logger(SharedStorageService.name);
  private readonly confirmed = new Map<
    string,
    { quota: string; until: number }
  >();
  private readonly pending = new Map<string, Promise<void>>();
  private cursor = '';
  private scanning = false;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly config: ConfigService<AllConfigType>,
  ) {}

  onApplicationBootstrap() {
    void this.reconcile();
  }

  // Serialize changes per space. A later quota update must win even if the
  // first request is still in flight. Read the current quota after waiting.
  async ensure(id: string): Promise<void> {
    const previous = this.pending.get(id);
    const task = (previous ?? Promise.resolve())
      .then(() => this.provision(id))
      .catch((err: unknown) => {
        this.confirmed.delete(id);
        const reason = err instanceof Error ? err.name : 'error';
        this.log.warn(
          `Shared storage pending for ${id} (${reason}), will retry`,
        );
      });
    this.pending.set(id, task);
    try {
      await task;
    } finally {
      if (this.pending.get(id) === task) this.pending.delete(id);
    }
  }

  private async provision(id: string) {
    const { tenant, space } = this.config.getOrThrow('cortex', { infer: true });
    if (!space?.url || !space.token) return;
    const row = await this.db.getRepository(Space).findOne({
      select: { quotaBytes: true },
      where: { tenant, status: 'active', id },
    });
    if (!row) return;
    const quotaBytes = Number(row.quotaBytes);
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0)
      throw new RangeError('Invalid space quota');
    const response = await fetch(space.url.replace(/\/+$/, '') + '/v1/spaces', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + space.token,
      },
      body: JSON.stringify({
        tenant,
        spaceId: 'shared:' + id,
        kind: 'shared',
        quotaBytes,
      }),
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error(), { name: 'HTTP ' + response.status });
    }
    const result = (await response.json()) as { created?: boolean };
    if (typeof result?.created !== 'boolean')
      throw new Error('Invalid provisioning receipt');
    this.confirmed.set(id, {
      quota: row.quotaBytes,
      until: Date.now() + REFRESH_MS,
    });
    if (result.created) this.log.log(`Created shared storage for ${id}`);
  }

  @Interval('shared-storage-reconcile', 60_000)
  async reconcile() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const { tenant, space } = this.config.getOrThrow('cortex', {
        infer: true,
      });
      if (!space?.url || !space.token) return;
      const rows = await this.db.getRepository(Space).find({
        select: { id: true, quotaBytes: true },
        where: { tenant, status: 'active', id: MoreThan(this.cursor) },
        order: { id: 'ASC' },
        take: BATCH,
      });
      const now = Date.now();
      for (const [id, saved] of this.confirmed)
        if (saved.until <= now) this.confirmed.delete(id);
      const missing = rows.filter(
        (row) =>
          !this.pending.has(row.id) &&
          this.confirmed.get(row.id)?.quota !== row.quotaBytes,
      );
      for (let i = 0; i < missing.length; i += 4) {
        await Promise.all(
          missing.slice(i, i + 4).map((row) => this.ensure(row.id)),
        );
      }
      this.cursor = rows.length === BATCH ? rows[rows.length - 1].id : '';
    } catch {
      this.log.warn('Shared storage scan failed, will retry');
    } finally {
      this.scanning = false;
    }
  }
}
