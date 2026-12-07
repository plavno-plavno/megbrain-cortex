import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PermissionSeedService } from './permissions-seed.service';
import { PermissionEntity } from '@modules/permission/entities/permission.entity';
import { PermissionReflectionService } from '@utils/permission-reflection.service';
import { DiscoveryModule } from '@nestjs/core';

@Module({
  imports: [TypeOrmModule.forFeature([PermissionEntity]), DiscoveryModule],
  providers: [PermissionSeedService, PermissionReflectionService],
  exports: [PermissionSeedService],
})
export class PermissionSeedModule {}
