import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SsoModule } from '@modules/sso/sso.module';
import { MailAccount } from './mail-account.entity';
import {
  InternalMailboxController,
  MailboxCallbackController,
  MyMailboxController,
} from './mailbox.controller';
import { MailboxService } from './mailbox.service';
import { VaultKv } from './vault-kv';

@Module({
  imports: [TypeOrmModule.forFeature([MailAccount]), SsoModule],
  controllers: [
    MyMailboxController,
    MailboxCallbackController,
    InternalMailboxController,
  ],
  providers: [MailboxService, VaultKv],
  exports: [MailboxService, VaultKv],
})
export class MailboxModule {}
