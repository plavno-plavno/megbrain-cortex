import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { QuotaWindowKind } from '@megabrain/contracts/cortex';
import { UserScopeService } from '@modules/departments/user-scope.service';
import { User } from '@usersModule/entities/user.entity';
import { Permission } from '@utils/decorators/permission.decorator';
import { hasPermission } from '@utils/has-permission';
import { userRef } from '@utils/ids/external-id';
import { MAX_QUOTA_UNITS } from './quota-calc';
import { QuotasService } from './quotas.service';

const NullableUnits = z.number().int().min(0).max(MAX_QUOTA_UNITS).nullable();

const UpdatePolicySchema = z
  .object({
    sessionWindowHours: z.number().int().min(1).max(72).optional(),
    weeklyResetDay: z.number().int().min(1).max(7).optional(),
    weeklyResetHour: z.number().int().min(0).max(23).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    inputWeight: z.number().min(0).max(10).optional(),
    cachedInputWeight: z.number().min(0).max(10).optional(),
    outputWeight: z.number().min(0).max(10).optional(),
    defaultSessionQuotaUnits: NullableUnits.optional(),
    defaultWeeklyQuotaUnits: NullableUnits.optional(),
    tenantSessionQuotaUnits: NullableUnits.optional(),
    tenantWeeklyQuotaUnits: NullableUnits.optional(),
  })
  .strict();

const UpdateRoleLimitsSchema = z
  .object({
    maxSteps: z.number().int().min(1).max(10_000).optional(),
    maxTokens: z.number().int().min(1_000).max(1_000_000_000).optional(),
    maxRunSeconds: z.number().int().min(10).max(86_400).optional(),
    sessionQuotaUnits: NullableUnits.optional(),
    weeklyQuotaUnits: NullableUnits.optional(),
  })
  .strict();

const UpdateDeptQuotasSchema = z
  .object({
    sessionQuotaUnits: NullableUnits.optional(),
    weeklyQuotaUnits: NullableUnits.optional(),
  })
  .strict();

const UpdateUserOverrideSchema = z
  .object({
    sessionQuotaUnits: NullableUnits.optional(),
    weeklyQuotaUnits: NullableUnits.optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
  })
  .strict();

const ResetWindowSchema = z
  .object({
    window: QuotaWindowKind.default('session'),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

const GrantBonusSchema = z
  .object({
    window: QuotaWindowKind,
    units: z.number().int().positive().max(MAX_QUOTA_UNITS),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new BadRequestException({
      code: 'invalid_request',
      message: r.error.issues
        .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
        .join('; '),
    });
  }
  return r.data;
}

/** Authenticated user's own quota state (`GET /api/v1/me/quotas`). */
@ApiBearerAuth()
@ApiTags('Quotas')
@Controller({ path: 'me/quotas', version: '1' })
export class MeQuotasController {
  constructor(private readonly quotas: QuotasService) {}

  @Get()
  getMine(@Request() req: { user: User }) {
    return this.quotas.getUserSnapshot(req.user.id);
  }
}

/** Admin API for renewable token quotas policy, role limits, department budgets, and user overrides/actions. */
@ApiBearerAuth()
@ApiTags('Quotas')
@Controller({ path: 'admin', version: '1' })
export class AdminQuotasController {
  constructor(
    private readonly quotas: QuotasService,
    private readonly userScope: UserScopeService,
  ) {}

  @Get('quotas/policy')
  @Permission({
    name: 'admin:policy:read',
    description: 'View tenant policy and token quotas',
    resource: 'admin',
  })
  getPolicy() {
    return this.quotas.getPolicy();
  }

  @Put('quotas/policy')
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  updatePolicy(@Body() raw: unknown, @Request() req: { user: User }) {
    const body = parseBody(UpdatePolicySchema, raw);
    return this.quotas.updatePolicy(userRef(req.user.id), body);
  }

  @Put('roles/:id/limits')
  updateRoleLimits(
    @Param('id', ParseIntPipe) id: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    if (
      !hasPermission(req.user, 'admin:roles:update') &&
      !hasPermission(req.user, 'admin:policy:write')
    ) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'requires admin:roles:update or admin:policy:write',
      });
    }
    const body = parseBody(UpdateRoleLimitsSchema, raw);
    return this.quotas.updateRoleLimits(userRef(req.user.id), id, body);
  }

  @Get('departments/:id/quotas')
  @Permission({
    name: 'admin:departments:read',
    description: 'View departments',
    resource: 'admin',
  })
  getDepartmentQuotas(@Param('id', ParseIntPipe) id: number) {
    return this.quotas.getDepartmentQuotas(id);
  }

  @Put('departments/:id/quotas')
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  updateDepartmentQuotas(
    @Param('id', ParseIntPipe) id: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(UpdateDeptQuotasSchema, raw);
    return this.quotas.updateDepartmentQuotas(userRef(req.user.id), id, body);
  }

  @Post('departments/:id/quotas/reset')
  @HttpCode(200)
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  async resetDepartmentQuotas(
    @Param('id', ParseIntPipe) id: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(ResetWindowSchema, raw);
    await this.quotas.resetWindow(
      userRef(req.user.id),
      'department',
      id,
      body.window,
      body.reason,
    );
    return this.quotas.getDepartmentQuotas(id);
  }

  @Post('departments/:id/quotas/bonus')
  @HttpCode(200)
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  async grantDepartmentBonus(
    @Param('id', ParseIntPipe) id: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(GrantBonusSchema, raw);
    await this.quotas.grantBonus(
      userRef(req.user.id),
      'department',
      id,
      body.window,
      body.units,
      body.reason,
    );
    return this.quotas.getDepartmentQuotas(id);
  }

  @Get('users/:id/quotas')
  @Permission({
    name: 'admin:users:read',
    description: 'View users',
    resource: 'admin',
  })
  async getUserQuotas(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: User },
  ) {
    await this.userScope.assertUserInScope(req.user, id);
    return this.quotas.getAdminUserQuotas(id);
  }

  @Put('users/:id/quotas/override')
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  setUserOverride(
    @Param('id', ParseIntPipe) id: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(UpdateUserOverrideSchema, raw);
    return this.quotas.setUserOverride(userRef(req.user.id), id, body);
  }

  @Delete('users/:id/quotas/override')
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  deleteUserOverride(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { reason?: unknown } | undefined,
    @Request() req: { user: User },
  ) {
    const reason =
      typeof body?.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 500)
        : null;
    return this.quotas.deleteUserOverride(userRef(req.user.id), id, reason);
  }

  @Post('users/:id/quotas/reset')
  @HttpCode(200)
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  async resetUserQuotas(
    @Param('id', ParseIntPipe) id: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(ResetWindowSchema, raw);
    await this.quotas.resetWindow(
      userRef(req.user.id),
      'user',
      id,
      body.window,
      body.reason,
    );
    return this.quotas.getAdminUserQuotas(id);
  }

  @Post('users/:id/quotas/bonus')
  @HttpCode(200)
  @Permission({
    name: 'admin:policy:write',
    description: 'Manage renewable token quotas and limits',
    resource: 'admin',
  })
  async grantUserBonus(
    @Param('id', ParseIntPipe) id: number,
    @Body() raw: unknown,
    @Request() req: { user: User },
  ) {
    const body = parseBody(GrantBonusSchema, raw);
    await this.quotas.grantBonus(
      userRef(req.user.id),
      'user',
      id,
      body.window,
      body.units,
      body.reason,
    );
    return this.quotas.getAdminUserQuotas(id);
  }
}
