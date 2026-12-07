import { AuthModule } from '@modules/auth/auth.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UniqueValidatorPipe } from '@utils/pipes/unique-validator.pipe';
import { PermissionsController } from './permissions.controller';
import { PermissionsService } from './permissions.service';
import { PermissionEntity } from './entities/permission.entity';
import { NovaLogger } from '@logger/nova-logger.service';

@Module({
  imports: [AuthModule, TypeOrmModule.forFeature([PermissionEntity])],
  exports: [PermissionsService],
  controllers: [PermissionsController],
  providers: [PermissionsService, UniqueValidatorPipe, NovaLogger],
})
export class PermissionsModule {}
