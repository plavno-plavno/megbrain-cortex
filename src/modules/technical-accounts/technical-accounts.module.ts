import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TechnicalAccount } from './technical-account.entity';
import { TechnicalAccountsService } from './technical-accounts.service';
import { TechnicalAccountGuard } from './technical-account.guard';
import { InternalPingController } from './internal-ping.controller';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([TechnicalAccount])],
  controllers: [InternalPingController],
  providers: [TechnicalAccountsService, TechnicalAccountGuard],
  exports: [TechnicalAccountsService, TechnicalAccountGuard],
})
export class TechnicalAccountsModule {}
