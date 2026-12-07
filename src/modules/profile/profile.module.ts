import { Module } from '@nestjs/common';
import { TechnicalAccountsModule } from '@modules/technical-accounts/technical-accounts.module';
import {
  InternalContactsController,
  MyNotificationsController,
} from './profile.controller';

@Module({
  imports: [TechnicalAccountsModule],
  controllers: [MyNotificationsController, InternalContactsController],
})
export class ProfileModule {}
