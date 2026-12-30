import {
  Controller,
  Get,
  Header,
  OnModuleDestroy,
  OnModuleInit,
  Query,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Public } from '@utils/decorators/public-route.decorator';
import { randomUUID } from 'node:crypto';
import { FSWatcher, watch } from 'node:fs';
import { basename } from 'node:path';
import type { FastifyReply } from 'fastify';

// One watcher for the entire public feed. A change is only a wake-up signal.
// No paths, URLs or update metadata are supplied by callers or returned here.
@Controller({ path: 'client-updates', version: '1' })
export class ReleaseController implements OnModuleInit, OnModuleDestroy {
  private watcher?: FSWatcher;
  private revision = randomUUID();
  private readonly waiting = new Set<() => void>();

  onModuleInit() {
    this.listen();
  }

  private listen() {
    const root =
      process.env.MERIDIAN_UPDATE_FEED ??
      '/var/www/meridian/downloads/updates/v1';
    if (this.watcher || !root) return;
    try {
      this.watcher = watch(
        root,
        { recursive: true, persistent: false },
        (_, file) => {
          if (!file || basename(file) === 'latest.json') this.signal();
        },
      );
      this.watcher.on('error', () => this.onModuleDestroy());
      this.signal();
    } catch {
      // On hosts without a local feed, clients fall back to the static manifest.
    }
  }

  private signal() {
    this.revision = randomUUID();
    for (const done of this.waiting) done();
  }

  @Public()
  @Get('watch')
  @Header('Cache-Control', 'no-store')
  async changes(
    @Query('since') since: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    this.listen();
    if (!this.watcher || this.waiting.size >= 5000)
      throw new ServiceUnavailableException();
    if (since === this.revision && !reply.raw.destroyed) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timeout);
          this.waiting.delete(done);
          reply.raw.off('close', done);
          resolve();
        };
        const timeout = setTimeout(done, 45000);
        this.waiting.add(done);
        reply.raw.once('close', done);
      });
    }
    return { revision: this.revision };
  }

  onModuleDestroy() {
    this.watcher?.close();
    this.watcher = undefined;
    this.signal();
  }
}
