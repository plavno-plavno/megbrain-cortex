import { AuthModule } from '@modules/auth/auth.module';
import { Module } from '@nestjs/common';
import { TwofaController } from './twofa.controller';
import { TwofaService } from './twofa.service';
import { UsersModule } from '@modules/users/users.module';
import { SessionModule } from '@modules/session/session.module';

@Module({
  providers: [TwofaService],
  imports: [AuthModule, UsersModule, SessionModule],
  exports: [TwofaService],
  controllers: [TwofaController],
})
export class TwofaModule {}
