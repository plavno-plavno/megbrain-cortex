import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';

/**
 * Short-lived login records in Redis: pending provider login, one-time authorization code.
 * `take` reads and deletes the entry atomically so a code cannot be redeemed twice.
 */
@Injectable()
export class OAuthStore {
  constructor(@Inject('RedisClient') private readonly redis: Redis) {}

  async put(
    kind: string,
    key: string,
    value: object,
    ttlSec: number,
  ): Promise<void> {
    await this.redis.set(
      `oauth:${kind}:${key}`,
      JSON.stringify(value),
      'EX',
      ttlSec,
    );
  }

  async peek<T>(kind: string, key: string): Promise<T | null> {
    const raw = await this.redis.get(`oauth:${kind}:${key}`);
    return raw ? (JSON.parse(raw) as T) : null;
  }

  async take<T>(kind: string, key: string): Promise<T | null> {
    const raw = await this.redis.getdel(`oauth:${kind}:${key}`);
    return raw ? (JSON.parse(raw) as T) : null;
  }
}
