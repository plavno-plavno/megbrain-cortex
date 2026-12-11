import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { User } from '@usersModule/entities/user.entity';
import { MailboxService } from '@modules/mailbox/mailbox.service';
import { notificationEmail } from './contacts';

/** API response for the current user's profile notification settings. */
@Injectable()
export class NotificationSettingsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly mailbox: MailboxService,
  ) {}

  /** Notification settings: email, verified phone, channel, connected mailbox, and available providers. */
  async view(userId: number) {
    const u = await this.ds.getRepository(User).findOneByOrFail({ id: userId });
    const a = await this.mailbox.account(userId);
    return {
      /** null means no email: without a WhatsApp number, notifications are delivered only in-app. */
      email: notificationEmail(u.email),
      phone: u.phone ?? null,
      channel: u.notificationChannel ?? 'email',
      /** Explicit WhatsApp availability flag ("Phone not set" scenario): only a verified number counts as present. */
      whatsappAvailable: !!u.phone,
      mailbox: a
        ? { provider: a.provider, address: a.address, state: a.state }
        : null,
      mailProviders: this.mailbox.providers(),
    };
  }
}
