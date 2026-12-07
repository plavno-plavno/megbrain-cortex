import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CurrentUserService } from '@utils/services/currentUser/currentUser.service';

@Global()
@Module({
  imports: [ConfigModule],
  controllers: [],
  providers: [CurrentUserService],
  exports: [CurrentUserService],
})
export class UtilServices {}
