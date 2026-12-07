import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Forgot } from '@forgotModule/entities/forgot.entity';
import { ForgotService } from '@forgotModule/forgot.service';
import { NovaLogger } from '@logger/nova-logger.service';

@Module({
  imports: [TypeOrmModule.forFeature([Forgot])],
  providers: [ForgotService, NovaLogger],
  exports: [ForgotService],
})
export class ForgotModule {}
