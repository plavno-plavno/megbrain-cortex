import {
  Body,
  Controller,
  Get,
  HttpException,
  Param,
  Put,
  Request,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { User } from '@usersModule/entities/user.entity';
import { parseUserRef } from '@utils/ids/external-id';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { ContactsError, notificationEmail, validateContacts } from './contacts';

const view = (u: Pick<User, 'email' | 'phone' | 'notificationChannel'>) => ({
  /** null — адреса нет: без номера WhatsApp уведомления приходят только в клиент. */
  email: notificationEmail(u.email),
  phone: u.phone ?? null,
  channel: u.notificationChannel ?? 'email',
  /** Явный признак доступности WhatsApp (сценарий «Номер не задан»). */
  whatsappAvailable: !!u.phone,
});

/**
 * Контакты для уведомлений в своём профиле (задача 3.8). Меняет их только сам пользователь:
 * маршрута, задающего номер другому пользователю, нет ни у кого, в том числе у администратора.
 */
@ApiBearerAuth()
@ApiTags('Profile')
@Controller({ path: 'me/notifications', version: '1' })
export class MyNotificationsController {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  @Get()
  async get(@Request() req: { user: User }) {
    const u = await this.ds
      .getRepository(User)
      .findOneByOrFail({ id: req.user.id });
    return view(u);
  }

  @Put()
  async put(
    @Request() req: { user: User },
    @Body() body: Record<string, unknown>,
  ) {
    let c: ReturnType<typeof validateContacts>;
    try {
      c = validateContacts(body ?? {});
    } catch (e) {
      if (e instanceof ContactsError)
        throw new HttpException({ code: e.code, message: e.message }, 422);
      throw e;
    }
    await this.ds
      .getRepository(User)
      .update(
        { id: req.user.id },
        { phone: c.phone, notificationChannel: c.channel },
      );
    return view({
      email: req.user.email,
      phone: c.phone,
      notificationChannel: c.channel,
    });
  }
}

/** Внутренний API контактов для megabrain-core (`UserContacts` контракта). */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/users', version: VERSION_NEUTRAL })
export class InternalContactsController {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  @Get(':userId/contacts')
  @Internal('internal:runtime')
  async contacts(@Param('userId') userId: string) {
    const id = parseUserRef(userId);
    const u = id ? await this.ds.getRepository(User).findOneBy({ id }) : null;
    if (!u) throw new InternalError(404, 'not_found', 'user not found');
    const email = notificationEmail(u.email);
    return {
      email,
      phone: u.phone ?? null,
      // Без номера и без e-mail внешнего канала нет: core оставляет уведомление в клиенте.
      preferredChannel: u.phone
        ? u.notificationChannel
        : email
          ? ('email' as const)
          : null,
    };
  }
}
