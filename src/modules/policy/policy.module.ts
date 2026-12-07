import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PolicyVersion } from './policy-version.entity';
import { PolicyVersionService } from './policy-version.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([PolicyVersion])],
  providers: [PolicyVersionService],
  exports: [PolicyVersionService],
})
export class PolicyModule {}
