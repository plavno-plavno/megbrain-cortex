import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { User } from '@usersModule/entities/user.entity';
import { MailboxService } from '@modules/mailbox/mailbox.service';
import { notificationEmail } from './contacts';

/** Ответ API настроек уведомлений своего профиля. */
@Injectable()
export class NotificationSettingsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly mailbox: MailboxService,
  ) {}

  /** Настройки уведомлений: адрес, подтверждённый номер, канал, подключённый ящик и доступные провайдеры. */
  async view(userId: number) {
    const u = await this.ds.getRepository(User).findOneByOrFail({ id: userId });
    const a = await this.mailbox.account(userId);
    return {
      /** null — адреса нет: без номера WhatsApp уведомления приходят только в клиент. */
      email: notificationEmail(u.email),
      phone: u.phone ?? null,
      channel: u.notificationChannel ?? 'email',
      /** Явный признак доступности WhatsApp (сценарий «Номер не задан»): номер есть только подтверждённый. */
      whatsappAvailable: !!u.phone,
      mailbox: a
        ? { provider: a.provider, address: a.address, state: a.state }
        : null,
      mailProviders: this.mailbox.providers(),
    };
  }
}
