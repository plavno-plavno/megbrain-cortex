import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { verifyPassword } from './directory-client';
import { DirectorySettingsService } from './directory-settings.service';

/**
 * AD password sign-in in the cortex form (directory-sync, "Directory password sign-in"; task 2.6). Password is
 * verified by binding with the employee account at sign-in; it is never stored or written to logs or the audit log.
 */
@Injectable()
export class DirectoryLoginService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly settings: DirectorySettingsService,
  ) {}

  /** Whether AD password sign-in is enabled (the form then accepts username as well as e-mail). */
  async enabled(): Promise<boolean> {
    const s = await this.settings.get();
    return s.enabled && s.loginEnabled;
  }

  /**
   * Look up AD user by e-mail, UPN, or sAMAccountName. `undefined` means not a directory user (use standard
   * password check); `null` means a directory user, but the password is invalid or AD password sign-in is disabled.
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
