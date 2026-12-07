import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@modules/auth/auth.module';
import { BuiltinTool } from './builtin-tool.entity';
import { ToolsService } from './tools.service';
import {
  InternalToolsController,
  ToolsAdminController,
} from './tools.controller';

@Module({
  imports: [TypeOrmModule.forFeature([BuiltinTool]), AuthModule],
  controllers: [InternalToolsController, ToolsAdminController],
  providers: [ToolsService],
  exports: [ToolsService],
})
export class ToolsModule {}
