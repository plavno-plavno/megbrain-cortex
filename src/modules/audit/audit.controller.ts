import {
  Controller,
  DefaultValuePipe,
  Get,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { AuditService } from './audit.service';

@ApiBearerAuth()
@ApiTags('Audit')
@Controller({ path: 'audit', version: '1' })
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'Журнал аудита административных операций' })
  @ApiQuery({ name: 'actor', required: false })
  @ApiQuery({ name: 'action', required: false })
  @ApiQuery({ name: 'subjectType', required: false })
  @ApiQuery({ name: 'subjectId', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @Permission({
    name: 'admin:audit:read',
    description: 'Read audit records',
    resource: 'admin',
  })
  list(
    @Query('actor') actor: string | undefined,
    @Query('action') action: string | undefined,
    @Query('subjectType') subjectType: string | undefined,
    @Query('subjectId') subjectId: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ) {
    return this.audit.list({
      actor,
      action,
      subjectType,
      subjectId,
      from,
      to,
      page: Math.max(1, page),
      limit: Math.min(Math.max(1, limit), 200),
    });
  }
}
