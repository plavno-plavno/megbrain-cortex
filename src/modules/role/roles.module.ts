import { AuthModule } from '@modules/auth/auth.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UniqueValidatorPipe } from '@utils/pipes/unique-validator.pipe';
import { RolesController } from '@rolesModule/roles.controller';
import { RolesService } from '@rolesModule/roles.service';
import { RoleEntity } from '@rolesModule/entities/role.entity';
import { NovaLogger } from '@logger/nova-logger.service';

@Module({
  imports: [TypeOrmModule.forFeature([RoleEntity]), AuthModule],
  exports: [],
  controllers: [RolesController],
  providers: [RolesService, UniqueValidatorPipe, NovaLogger],
})
export class RolesModule {}
