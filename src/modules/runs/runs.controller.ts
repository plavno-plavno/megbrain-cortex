import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Request,
  UnprocessableEntityException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import {
  AuthorizeRunRequest,
  DelegatedDataSourcePath,
  RenewRunRequest,
  ReportUsageRequest,
  TenantContextPolicy,
  UpgradeRunRequest,
} from '@megabrain/contracts/cortex';

export const AuthorizeRunWithSpaceRequest = AuthorizeRunRequest.extend({
  spaceId: z.string().min(1).max(64).optional(),
  threadId: z.string().min(1).max(200).optional(),
  clientFacing: z.boolean().optional(),
  dataSources: z.array(DelegatedDataSourcePath).max(100).optional(),
});
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import { AuditService } from '@modules/audit/audit.service';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { QuotasService } from '@modules/quotas/quotas.service';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { BuiltinTool, toolKey } from '@modules/tools/builtin-tool.entity';
import { normalizeContextPolicy, TenantPolicy } from './run.entity';
import { RunsService } from './runs.service';

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success)
    throw new InternalError(400, 'invalid_request', r.error.message);
  return r.data;
};

/** Capability token issuance and renewal for runtime (run-authorization; tasks 7.3-7.6b). */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/runs', version: VERSION_NEUTRAL })
export class InternalRunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly quotas: QuotasService,
  ) {}

  @Post()
  @HttpCode(200)
  @Internal('internal:runtime')
  authorize(@Body() raw: unknown) {
    return this.runs.authorize(parse(AuthorizeRunWithSpaceRequest, raw));
  }

  @Post(':runId/renew')
  @HttpCode(200)
  @Internal('internal:runtime')
  renew(@Param('runId') runId: string, @Body() raw: unknown) {
    return this.runs.renew(runId, parse(RenewRunRequest, raw).token);
  }

  @Post(':runId/upgrade')
  @HttpCode(200)
  @Internal('internal:runtime')
  upgrade(@Param('runId') runId: string, @Body() raw: unknown) {
    const b = parse(UpgradeRunRequest, raw);
    return this.runs.upgrade(runId, b.token, b.version);
  }

  @Get(':runId/permissions')
  @Internal('internal:runtime')
  permissions(@Param('runId') runId: string, @Query('hash') hash: string) {
    if (!hash)
      throw new InternalError(400, 'invalid_request', 'hash is required');
    return this.runs.permissions(runId, hash);
  }

  @Post(':runId/usage')
  @HttpCode(200)
  @Internal('internal:runtime')
  reportUsage(@Param('runId') runId: string, @Body() raw: unknown) {
    return this.quotas.recordUsage(runId, parse(ReportUsageRequest, raw));
  }
}

const PolicyBody = z
  .object({
    deniedTools: z.array(z.string().min(1).max(300)).max(1000),
    maxSteps: z.number().int().positive().nullable(),
    maxTokens: z.number().int().positive().nullable(),
    maxRunSeconds: z.number().int().positive().nullable(),
    contextPolicy: TenantContextPolicy.optional(),
  })
  .strict();

/** Internal context policy endpoint for megabrain-core runtime (`space-context-stage-5`). */
@ApiTags('Internal')
@Controller({ path: 'internal/v1/policy', version: VERSION_NEUTRAL })
export class InternalPolicyController {
  constructor(private readonly runs: RunsService) {}

  @Get('context')
  @Internal('internal:runtime')
  async contextPolicy() {
    const p = await this.runs.tenantPolicy();
    return { contextPolicy: normalizeContextPolicy(p.contextPolicy) };
  }
}

/** Minimal tenant policy (task 7.2 + Stage 5 context_policy). */
@ApiBearerAuth()
@ApiTags('Policy')
@Controller({ path: 'policy', version: '1' })
export class PolicyAdminController {
  constructor(
    private readonly runs: RunsService,
    private readonly policy: PolicyVersionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Get()
  @Permission({
    name: 'admin:policy:read',
    description: 'View tenant policy',
    resource: 'admin',
  })
  async get() {
    const p = await this.runs.tenantPolicy();
    return {
      ...p,
      contextPolicy: normalizeContextPolicy(p.contextPolicy),
      pv: await this.policy.current(),
    };
  }

  @Put()
  @Permission({
    name: 'admin:policy:update',
    description: 'Change tenant policy',
    resource: 'admin',
  })
  async put(@Body() raw: unknown, @Request() req: { user: User }) {
    const r = PolicyBody.safeParse(raw);
    if (!r.success)
      throw new UnprocessableEntityException({
        code: 'invalid_policy',
        message: r.error.message,
      });
    return this.ds.transaction(async (m) => {
      const protectedTools = await m
        .getRepository(BuiltinTool)
        .findBy({ managedByPlatform: true });
      const blocked = r.data.deniedTools.filter((entry) => {
        const norm = entry.startsWith('registry:')
          ? entry.slice('registry:'.length)
          : entry;
        return protectedTools.some((t) => {
          const key = toolKey(t);
          if (norm === key || norm === t.name) return true;
          if (norm.endsWith('*')) {
            const prefix = norm.slice(0, -1);
            return key.startsWith(prefix) || t.name.startsWith(prefix);
          }
          return false;
        });
      });
      if (blocked.length > 0) {
        throw new UnprocessableEntityException({
          code: 'platform_tool_protected',
          message: `platform-managed tools cannot be denied in tenant policy: ${blocked.join(', ')}`,
          tools: blocked,
        });
      }
      const repo = m.getRepository(TenantPolicy);
      const before = await this.runs.tenantPolicy(m);
      const beforeCtx = normalizeContextPolicy(before.contextPolicy);
      const nextCtx = r.data.contextPolicy
        ? normalizeContextPolicy(r.data.contextPolicy)
        : beforeCtx;
      const contextPolicyChanged =
        JSON.stringify(beforeCtx) !== JSON.stringify(nextCtx);
      const saved = await repo.save({
        id: 1,
        deniedTools: r.data.deniedTools,
        maxSteps: r.data.maxSteps,
        maxTokens: r.data.maxTokens,
        maxRunSeconds: r.data.maxRunSeconds,
        contextPolicy: nextCtx,
      });
      const pv = await this.policy.bump(m);
      if (contextPolicyChanged) {
        await this.outbox.enqueue(m, {
          type: 'policy.context_updated',
          pv,
        });
      }
      await this.audit.record(m, {
        actor: userRef(req.user.id),
        action: 'policy.updated',
        subjectType: 'policy',
        subjectId: 'tenant',
        details: {
          before: {
            deniedTools: before.deniedTools,
            maxSteps: before.maxSteps,
            maxTokens: before.maxTokens,
            maxRunSeconds: before.maxRunSeconds,
            contextPolicy: beforeCtx,
          },
          after: {
            ...r.data,
            contextPolicy: nextCtx,
          },
        },
      });
      return { ...saved, contextPolicy: nextCtx, pv };
    });
  }
}
