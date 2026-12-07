import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthzGrant } from './authz-grant.entity';
import { AuthzService } from './authz.service';
import { AuthzController } from './authz.controller';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuthzGrant])],
  controllers: [AuthzController],
  providers: [AuthzService],
  exports: [AuthzService],
})
export class AuthzModule {}
