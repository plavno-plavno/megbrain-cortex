import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@modules/auth/auth.module';
import { Device } from './device.entity';
import { DevicesService } from './devices.service';
import {
  DevicesAdminController,
  MyDevicesController,
} from './devices.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Device]), AuthModule],
  controllers: [MyDevicesController, DevicesAdminController],
  providers: [DevicesService],
  exports: [DevicesService],
})
export class DevicesModule {}
