import { avatarView, uploadedAvatar } from './avatar';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Put,
  Request,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { User } from '@usersModule/entities/user.entity';
import { parseUserRef, userRef } from '@utils/ids/external-id';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { MailboxService } from '@modules/mailbox/mailbox.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { ContactsError, notificationEmail, validateContacts } from './contacts';
import { NotificationSettingsService } from './notification-settings.service';
import {
  DEFAULT_LANGUAGE,
  isLanguage,
  LANGUAGES,
  RTL_LANGUAGES,
} from './language';
import {
  PhoneVerificationService,
  VerificationError,
} from './phone-verification.service';

const unprocessable = (e: unknown) => {
  if (e instanceof ContactsError || e instanceof VerificationError)
    return new HttpException(
      {
        code: e.code,
        message: e.message,
        ...(e instanceof VerificationError && e.attemptsLeft !== undefined
          ? { attemptsLeft: e.attemptsLeft }
          : {}),
      },
      e instanceof VerificationError && e.code === 'too_soon' ? 429 : 422,
    );
  return e;
};

/**
 * Notification contacts on the user's own profile (task 3.8). Only the user can change them:
 * no route exists to set another user's phone number, not even for administrators.
 */
@ApiBearerAuth()
@ApiTags('Profile')
@Controller({ path: 'me/notifications', version: '1' })
export class MyNotificationsController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly settings: NotificationSettingsService,
    private readonly outbox: OutboxService,
    private readonly policy: PolicyVersionService,
    @Inject('RedisClient') private readonly redis: Redis,
  ) {}

  @Get()
  async get(@Request() req: { user: User }) {
    return this.settings.view(req.user.id);
  }

  /** Channel update and phone removal. A new phone number is saved only after code verification. */
  @Put()
  async put(
    @Request() req: { user: User },
    @Body() body: Record<string, unknown>,
  ) {
    const u = await this.ds
      .getRepository(User)
      .findOneByOrFail({ id: req.user.id });
    let c: ReturnType<typeof validateContacts>;
    try {
      c = validateContacts({
        phone: body?.phone === undefined ? u.phone : body.phone,
        channel: body?.channel,
      });
    } catch (e) {
      throw unprocessable(e);
    }
    if (c.phone !== null && c.phone !== u.phone) {
      throw new HttpException(
        {
          code: 'phone_requires_verification',
          message: 'a new phone number must be confirmed with a code',
        },
        422,
      );
    }
    await this.ds
      .getRepository(User)
      .update(
        { id: req.user.id },
        { phone: c.phone, notificationChannel: c.channel },
      );
    return this.settings.view(req.user.id);
  }

  /** Test notification over the configured channel: rate-limited to once per 30 seconds. */
  @Post('test')
  @HttpCode(202)
  async test(@Request() req: { user: User }) {
    const ok = await this.redis.set(
      `notification-test:${req.user.id}`,
      '1',
      'EX',
      30,
      'NX',
    );
    if (ok !== 'OK')
      throw new HttpException(
        {
          code: 'too_soon',
          message: 'wait before sending another test notification',
        },
        429,
      );
    await this.ds.transaction(async (m) => {
      await this.outbox.enqueue(m, {
        type: 'user.test_notification_requested',
        pv: await this.policy.current(m),
        userId: userRef(req.user.id),
      });
    });
    return { queued: true };
  }
}

/** Verify WhatsApp phone number with code. */
@ApiBearerAuth()
@ApiTags('Profile')
@Controller({ path: 'me/phone', version: '1' })
export class MyPhoneController {
  constructor(
    private readonly verification: PhoneVerificationService,
    private readonly settings: NotificationSettingsService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Post('verification')
  @HttpCode(201)
  async start(
    @Request() req: { user: User },
    @Body() body: { phone?: unknown },
  ) {
    try {
      return await this.verification.start(req.user.id, body?.phone);
    } catch (e) {
      throw unprocessable(e);
    }
  }

  @Post('verification/confirm')
  @HttpCode(200)
  async confirm(
    @Request() req: { user: User },
    @Body() body: { verificationId?: unknown; code?: unknown },
  ) {
    try {
      await this.verification.confirm(
        req.user.id,
        body?.verificationId,
        body?.code,
      );
    } catch (e) {
      throw unprocessable(e);
    }
    return this.settings.view(req.user.id);
  }

  /** Remove phone number: reverts the channel to email. */
  @Delete()
  async remove(@Request() req: { user: User }) {
    await this.ds
      .getRepository(User)
      .update(
        { id: req.user.id },
        { phone: null, notificationChannel: 'email' },
      );
    return this.settings.view(req.user.id);
  }
}

/** Internal contacts API for megabrain-core (contract `UserContacts`). */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/users', version: VERSION_NEUTRAL })
export class InternalContactsController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly mailbox: MailboxService,
    private readonly verification: PhoneVerificationService,
  ) {}

  /** Phone number and verification code for sending via WhatsApp. */
  @Get(':userId/phone-verifications/:verificationId')
  @Internal('internal:runtime')
  async phoneVerification(
    @Param('userId') userId: string,
    @Param('verificationId') verificationId: string,
  ) {
    const id = parseUserRef(userId);
    const v = id
      ? await this.verification.forDelivery(id, verificationId)
      : null;
    if (!v)
      throw new InternalError(
        404,
        'not_found',
        'verification not found or expired',
      );
    return v;
  }

  @Get(':userId/contacts')
  @Internal('internal:runtime')
  async contacts(@Param('userId') userId: string) {
    const id = parseUserRef(userId);
    const u = id ? await this.ds.getRepository(User).findOneBy({ id }) : null;
    if (!u) throw new InternalError(404, 'not_found', 'user not found');
    const email = notificationEmail(u.email);
    const box = await this.mailbox.account(u.id);
    return {
      mailbox: box
        ? { provider: box.provider, address: box.address, state: box.state }
        : null,
      email,
      phone: u.phone ?? null,
      // Without a phone number or email there is no external channel: core keeps the notification in-app.
      preferredChannel: u.phone
        ? u.notificationChannel
        : email
          ? ('email' as const)
          : null,
    };
  }
}

/** Current user's personal preferences: system language. Editable only by the user themselves; no permissions required. */
@ApiBearerAuth()
@ApiTags('Profile')
@Controller({ path: 'me/settings', version: '1' })
export class MySettingsController {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  private view(language: string | null) {
    return {
      language: isLanguage(language) ? language : DEFAULT_LANGUAGE,
      languages: LANGUAGES,
      rtl: RTL_LANGUAGES,
    };
  }

  @Get()
  async get(@Request() req: { user: User }) {
    const u = await this.ds
      .getRepository(User)
      .findOneByOrFail({ id: req.user.id });
    return {
      ...this.view(u.language),
      ...(await avatarView(this.ds, req.user.id)),
    };
  }

  @Put('avatar')
  async setAvatar(
    @Request() req: { user: User },
    @Body() body: { avatar?: unknown },
  ) {
    let picture: string | null;
    try {
      picture = await uploadedAvatar(body?.avatar);
    } catch {
      throw new HttpException({ code: 'invalid_avatar' }, 422);
    }
    await this.ds.query(
      'INSERT INTO user_avatar(user_id,custom_picture) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET custom_picture = EXCLUDED.custom_picture',
      [req.user.id, picture],
    );
    return avatarView(this.ds, req.user.id);
  }

  @Put()
  async put(
    @Request() req: { user: User },
    @Body() body: Record<string, unknown>,
  ) {
    if (!isLanguage(body?.language))
      throw new HttpException(
        {
          code: 'invalid_language',
          message: `language must be one of: ${LANGUAGES.join(', ')}`,
        },
        422,
      );
    await this.ds
      .getRepository(User)
      .update({ id: req.user.id }, { language: body.language });
    return this.view(body.language);
  }
}
