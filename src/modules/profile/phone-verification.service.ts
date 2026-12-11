import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import Redis from 'ioredis';
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { User } from '@usersModule/entities/user.entity';
import { userRef } from '@utils/ids/external-id';
import { E164 } from './contacts';

const TTL_SEC = 600;
const RESEND_SEC = 60;
const MAX_ATTEMPTS = 5;

interface Verification {
  id: string;
  phone: string;
  code: string;
  attempts: number;
}

export class VerificationError extends Error {
  constructor(
    readonly code:
      | 'invalid_phone'
      | 'too_soon'
      | 'not_found'
      | 'wrong_code'
      | 'too_many_attempts',
    message: string,
    readonly attemptsLeft?: number,
  ) {
    super(message);
  }
}

/**
 * WhatsApp phone verification via one-time code (spec `notification-channels`). The code and phone
 * live in Redis for at most 10 minutes; only the verification ID is included in the event for megabrain-core.
 */
@Injectable()
export class PhoneVerificationService {
  constructor(
    @Inject('RedisClient') private readonly redis: Redis,
    @InjectDataSource() private readonly ds: DataSource,
    private readonly outbox: OutboxService,
    private readonly policy: PolicyVersionService,
  ) {}

  private key = (userId: number) => `phone-verification:${userId}`;

  async start(
    userId: number,
    rawPhone: unknown,
  ): Promise<{ verificationId: string; expiresAt: string }> {
    const phone =
      typeof rawPhone === 'string' ? rawPhone.replace(/[\s()-]/g, '') : '';
    if (!E164.test(phone)) {
      throw new VerificationError(
        'invalid_phone',
        'phone must be in E.164 format, e.g. +375291234567',
      );
    }
    const ok = await this.redis.set(
      `phone-verification-resend:${userId}`,
      '1',
      'EX',
      RESEND_SEC,
      'NX',
    );
    if (ok !== 'OK')
      throw new VerificationError(
        'too_soon',
        'a new code can be requested once a minute',
      );
    const v: Verification = {
      id: randomUUID(),
      phone,
      code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
      attempts: 0,
    };
    await this.redis.set(this.key(userId), JSON.stringify(v), 'EX', TTL_SEC);
    await this.ds.transaction(async (m) => {
      await this.outbox.enqueue(m, {
        type: 'user.phone_verification_requested',
        pv: await this.policy.current(m),
        userId: userRef(userId),
        verificationId: v.id,
      });
    });
    return {
      verificationId: v.id,
      expiresAt: new Date(Date.now() + TTL_SEC * 1000).toISOString(),
    };
  }

  /** Phone number and code for sending via WhatsApp — for megabrain-core over the internal API only. */
  async forDelivery(
    userId: number,
    verificationId: string,
  ): Promise<{ phone: string; code: string } | null> {
    const raw = await this.redis.get(this.key(userId));
    const v = raw ? (JSON.parse(raw) as Verification) : null;
    return v && v.id === verificationId
      ? { phone: v.phone, code: v.code }
      : null;
  }

  async confirm(
    userId: number,
    verificationId: unknown,
    code: unknown,
  ): Promise<string> {
    const k = this.key(userId);
    const raw = await this.redis.get(k);
    const v = raw ? (JSON.parse(raw) as Verification) : null;
    if (!v || v.id !== verificationId)
      throw new VerificationError(
        'not_found',
        'verification expired, request a new code',
      );
    const given = Buffer.from(typeof code === 'string' ? code.trim() : '');
    const match =
      given.length === 6 && timingSafeEqual(given, Buffer.from(v.code));
    if (!match) {
      v.attempts += 1;
      if (v.attempts >= MAX_ATTEMPTS) {
        await this.redis.del(k);
        throw new VerificationError(
          'too_many_attempts',
          'too many wrong codes, request a new code',
          0,
        );
      }
      await this.redis.set(k, JSON.stringify(v), 'KEEPTTL');
      throw new VerificationError(
        'wrong_code',
        'wrong code',
        MAX_ATTEMPTS - v.attempts,
      );
    }
    await this.redis.del(k);
    await this.ds
      .getRepository(User)
      .update({ id: userId }, { phone: v.phone });
    return v.phone;
  }
}
