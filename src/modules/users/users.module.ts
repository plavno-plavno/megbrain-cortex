import { Module } from '@nestjs/common';
import { UsersService } from '@usersModule/users.service';
import { UsersController } from '@usersModule/users.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '@usersModule/entities/user.entity';
import { IsExist } from '@utils/validators/is-exists.validator';
import { IsNotExist } from '@utils/validators/is-not-exists.validator';
import { NovaLogger } from '@logger/nova-logger.service';
import { MailModule } from '@modules/mail/mail.module';
import { ForgotModule } from '@modules/forgot/forgot.module';

@Module({
  imports: [TypeOrmModule.forFeature([User]), MailModule, ForgotModule],
  controllers: [UsersController],
  providers: [IsExist, IsNotExist, UsersService, NovaLogger],
  exports: [UsersService],
})
export class UsersModule {}
