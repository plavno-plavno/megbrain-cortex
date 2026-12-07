import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Request,
  UnprocessableEntityException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RiskClass, ToolRegistration } from '@megabrain/contracts/cortex';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import {
  CurrentAccount,
  Internal,
} from '@modules/technical-accounts/internal.decorator';
import { TechnicalAccount } from '@modules/technical-accounts/technical-account.entity';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { ToolsService } from './tools.service';

/** Регистрация встроенных инструментов релизом воркеров (tool-registry, задача 4.1). */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/tools', version: VERSION_NEUTRAL })
export class InternalToolsController {
  constructor(private readonly tools: ToolsService) {}

  @Post()
  @HttpCode(200)
  @Internal('internal:tools')
  register(@Body() body: unknown, @CurrentAccount() a: TechnicalAccount) {
    const r = ToolRegistration.safeParse(body);
    if (!r.success)
      throw new InternalError(400, 'invalid_request', r.error.message);
    return this.tools.register(r.data, `technical:${a.name}`);
  }
}

/** Реестр инструментов для администратора клиента (задача 4.2). */
@ApiBearerAuth()
@ApiTags('Tools')
@Controller({ path: 'tools', version: '1' })
export class ToolsAdminController {
  constructor(private readonly tools: ToolsService) {}

  @Get()
  @Permission({
    name: 'admin:tools:read',
    description: 'View built-in tools registry',
    resource: 'admin',
  })
  list() {
    return this.tools.list();
  }

  @Put(':name/:version/risk-class')
  @Permission({
    name: 'admin:tools:risk',
    description: 'Assign risk class to a built-in tool',
    resource: 'admin',
  })
  async setRisk(
    @Param('name') name: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body: { riskClass?: unknown },
    @Request() req: { user: User },
  ) {
    if (!RiskClass.safeParse(body?.riskClass).success)
      throw new UnprocessableEntityException({
        code: 'invalid_risk_class',
        message: `riskClass must be one of ${RiskClass.options.join(', ')}`,
      });
    const t = await this.tools.setRiskClass(
      name,
      version,
      body.riskClass,
      userRef(req.user.id),
    );
    if (!t) throw new NotFoundException({ code: 'not_found' });
    return t;
  }
}
