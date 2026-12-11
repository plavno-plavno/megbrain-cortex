import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Request,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import { AuditService } from '@modules/audit/audit.service';
import { ProvisioningService } from './provisioning.service';

/** Provisioning status of the current user's environment ("Login before provisioning completes" scenario). */
@ApiBearerAuth()
@ApiTags('Provisioning')
@Controller({ path: 'me/provisioning', version: '1' })
export class MyProvisioningController {
  constructor(private readonly provisioning: ProvisioningService) {}

  @Get()
  status(@Request() req: { user: User }) {
    return this.provisioning.status(req.user.id);
  }
}

/** Admin user provisioning endpoints: status and retry (task 8.3). */
@ApiBearerAuth()
@ApiTags('Provisioning')
@Controller({ path: 'users', version: '1' })
export class ProvisioningAdminController {
  constructor(
    private readonly provisioning: ProvisioningService,
    private readonly audit: AuditService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Get(':id/provisioning')
  @Permission({
    name: 'admin:users:provisioning',
    description: 'View and restart user provisioning',
    resource: 'admin',
  })
  status(@Param('id', ParseIntPipe) id: number) {
    return this.provisioning.status(id);
  }

  @Post(':id/provisioning')
  @HttpCode(202)
  @Permission({
    name: 'admin:users:provisioning',
    description: 'View and restart user provisioning',
    resource: 'admin',
  })
  async restart(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
  ) {
    const r = await this.provisioning.start(id);
    await this.audit.record(this.ds.manager, {
      actor: userRef(req.user.id),
      action: 'user.provisioning_restarted',
      subjectType: 'user',
      subjectId: userRef(id),
    });
    return r;
  }
}
