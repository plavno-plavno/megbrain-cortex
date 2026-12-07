import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RolesSeedService } from './roles-seed.service';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { PermissionEntity } from '@modules/permission/entities/permission.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([RoleEntity]),
    TypeOrmModule.forFeature([PermissionEntity]),
  ],
  providers: [RolesSeedService],
  exports: [RolesSeedService],
})
export class RolesSeedModule {}
