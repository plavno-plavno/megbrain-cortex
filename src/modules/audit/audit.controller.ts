import {
  Controller,
  DefaultValuePipe,
  Get,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { AuditService } from './audit.service';

@ApiBearerAuth()
@ApiTags('Audit')
@Controller({ path: 'audit', version: '1' })
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @Permission({
    name: 'admin:audit:read',
    description: 'Read audit records',
    resource: 'admin',
  })
  list(
    @Query('subjectType') subjectType: string | undefined,
    @Query('subjectId') subjectId: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ) {
    return this.audit.list({
      subjectType,
      subjectId,
      page,
      limit: Math.min(limit, 200),
    });
  }
}
