import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '@modules/audit/audit.module';
import { DepartmentsModule } from '@modules/departments/department.module';
import { PolicyModule } from '@modules/policy/policy.module';
import { QuotaPolicy } from './entities/quota-policy.entity';
import { QuotaUsageEntry } from './entities/quota-usage-entry.entity';
import { QuotaUsageWindow } from './entities/quota-usage-window.entity';
import { UserQuotaOverride } from './entities/user-quota-override.entity';
import { AdminQuotasController, MeQuotasController } from './quotas.controller';
import { QuotasService } from './quotas.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      QuotaPolicy,
      UserQuotaOverride,
      QuotaUsageWindow,
      QuotaUsageEntry,
    ]),
    AuditModule,
    DepartmentsModule,
    PolicyModule,
  ],
  controllers: [MeQuotasController, AdminQuotasController],
  providers: [QuotasService],
  exports: [QuotasService],
})
export class QuotasModule {}
