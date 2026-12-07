import { HttpModule } from '@nestjs/axios';
import { Global, Module } from '@nestjs/common';
import { NovaLogger } from './nova-logger.service';

@Global()
@Module({
  imports: [HttpModule],
  providers: [NovaLogger],
  exports: [NovaLogger],
})
export class LoggerModule {}
