import { Module } from '@nestjs/common';
import { AuthModule } from '@modules/auth/auth.module';
import { DevicesModule } from '@modules/devices/devices.module';
import { ShutdownService } from './shutdown.service';
import { ShutdownController } from './shutdown.controller';

@Module({
  imports: [AuthModule, DevicesModule],
  controllers: [ShutdownController],
  providers: [ShutdownService],
  exports: [ShutdownService],
})
export class ShutdownModule {}
