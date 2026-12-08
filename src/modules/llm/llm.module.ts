import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@modules/auth/auth.module';
import { MailboxModule } from '@modules/mailbox/mailbox.module';
import { SystemSetting } from './system-setting.entity';
import { LlmConnection } from './llm-connection.entity';
import { LlmService } from './llm.service';
import { InternalLlmController, LlmAdminController } from './llm.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([LlmConnection, SystemSetting]),
    AuthModule,
    MailboxModule,
  ],
  controllers: [LlmAdminController, InternalLlmController],
  providers: [LlmService],
  exports: [LlmService],
})
export class LlmModule {}
