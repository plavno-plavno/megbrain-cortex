import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from 'src/modules/users/entities/user.entity';
import { UserSeedService } from './user-seed.service';
import { Organization } from '@modules/organizations/entities/organization.entity';

@Module({
  imports: [TypeOrmModule.forFeature([User, Organization])],
  providers: [UserSeedService],
  exports: [UserSeedService],
})
export class UserSeedModule {}
