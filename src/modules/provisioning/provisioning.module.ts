import { Module } from '@nestjs/common';
import { ProvisioningService } from './provisioning.service';
import {
  MyProvisioningController,
  ProvisioningAdminController,
} from './provisioning.controller';

@Module({
  controllers: [MyProvisioningController, ProvisioningAdminController],
  providers: [ProvisioningService],
  exports: [ProvisioningService],
})
export class ProvisioningModule {}
