import { MailgunService, MailgunController } from './mailgun';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { Module } from '@nestjs/common';
import { MailerService } from './mailer.service';

@Module({
  providers: [MailerService, MailgunService, VaultKv],
  controllers: [MailgunController],
  exports: [MailerService, MailgunService],
})
export class MailerModule {}
