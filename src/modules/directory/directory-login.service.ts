import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { verifyPassword } from './directory-client';
import { DirectorySettingsService } from './directory-settings.service';

/**
 * Вход паролем AD в форме cortex (directory-sync, «Вход паролем каталога»; задача 2.6). Пароль проверяется bind'ом
 * учётной записи сотрудника в момент входа; не сохраняется и не попадает в логи и журнал.
 */
@Injectable()
export class DirectoryLoginService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly settings: DirectorySettingsService,
  ) {}

  /** Включён ли вход паролем AD (форма тогда принимает и логин, не только e-mail). */
  async enabled(): Promise<boolean> {
    const s = await this.settings.get();
    return s.enabled && s.loginEnabled;
  }

  /**
   * Пользователь из AD по e-mail, UPN или sAMAccountName. `undefined` — это не пользователь каталога (обычная
   * проверка пароля); `null` — пользователь каталога, но пароль неверен или вход паролем AD выключен.
   */
  async verify(
    login: string,
    password: string,
  ): Promise<number | null | undefined> {
    const key = login.trim().toLowerCase();
    if (!key) return undefined;
    const rows: { id: number; directoryDn: string | null }[] =
      await this.ds.query(
        `SELECT id, "directoryDn" FROM "user"
        WHERE "directorySource" = 'ad' AND "deletedAt" IS NULL AND (lower(email) = $1 OR $1 = ANY("directoryLogins"))
        ORDER BY (lower(email) = $1) DESC LIMIT 1`,
        [key],
      );
    const u = rows[0];
    if (!u) return undefined;
    const s = await this.settings.get();
    if (!s.enabled || !s.loginEnabled || !u.directoryDn) return null;
    const c = await this.settings.connection(s);
    return (await verifyPassword(c, u.directoryDn, password)) ? u.id : null;
  }
}
