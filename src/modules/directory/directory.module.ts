import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { DepartmentsModule } from '@modules/departments/department.module';
import { ProvisioningModule } from '@modules/provisioning/provisioning.module';
import { ShutdownModule } from '@modules/shutdown/shutdown.module';
import { DirectoryController } from './directory.controller';
import { DirectorySettingsModule } from './directory-settings.module';
import { DirectorySyncService } from './directory-sync.service';

/** Интеграция с Active Directory (change active-directory-sync). */
@Module({
  imports: [
    ScheduleModule.forRoot(),
    DepartmentsModule,
    DirectorySettingsModule,
    ProvisioningModule,
    ShutdownModule,
  ],
  controllers: [DirectoryController],
  providers: [DirectorySyncService],
})
export class DirectoryModule {}
