import { Module } from '@nestjs/common';
import { TechnicalAccountsModule } from '@modules/technical-accounts/technical-accounts.module';
import { MailboxModule } from '@modules/mailbox/mailbox.module';
import { NotificationSettingsService } from './notification-settings.service';
import { PhoneVerificationService } from './phone-verification.service';
import {
  InternalContactsController,
  MyNotificationsController,
  MyPhoneController,
  MySettingsController,
} from './profile.controller';

@Module({
  imports: [TechnicalAccountsModule, MailboxModule],
  controllers: [
    MyNotificationsController,
    MyPhoneController,
    MySettingsController,
    InternalContactsController,
  ],
  providers: [PhoneVerificationService, NotificationSettingsService],
})
export class ProfileModule {}
