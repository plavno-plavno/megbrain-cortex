import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ActivityFailure,
  Client,
  WorkflowFailedError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import {
  PROVISION_STEPS,
  PROVISION_WORKFLOW,
  provisionWorkflowId,
  type ProvisionInput,
} from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { userLimits } from '@modules/authz/role-limits';
import { TemporalService } from '@modules/temporal/temporal.service';
import { userRef } from '@utils/ids/external-id';

export type ProvisioningState =
  | 'not_started'
  | 'in_progress'
  | 'done'
  | 'error'
  | 'unavailable';

export interface ProvisioningStatus {
  state: ProvisioningState;
  /** For `error`: the step where provisioning stopped. */
  step?: string;
  message?: string;
  workflowId: string;
}

/**
 * User provisioning. Cortex acts purely as a Temporal client: it starts `provisionUserWorkflow`
 * from megabrain-core with a deterministic ID and reads its status.
 */
@Injectable()
export class ProvisioningService {
  private readonly log = new Logger(ProvisioningService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService<AllConfigType>,
    private readonly temporal: TemporalService,
  ) {}

  private get settings() {
    return this.config.getOrThrow('cortex', { infer: true });
  }

  get enabled(): boolean {
    return this.temporal.enabled;
  }

  /** Quotas: maximum value for each across all of the user's roles (task 8.5). */
  async input(userId: number): Promise<ProvisionInput> {
    const lim = await userLimits(this.ds.manager, userId);
    return {
      tenant: this.settings.tenant,
      userId: userRef(userId),
      ...(lim ? { quotas: { spaceBytes: lim.spaceQuotaBytes } } : {}),
    };
  }

  workflowId(userId: number) {
    return provisionWorkflowId(this.settings.tenant, userRef(userId));
  }

  /**
   * Start provisioning (tasks 8.2-8.4). An in-progress run is not duplicated (`USE_EXISTING`); after
   * completion or failure, re-running is allowed — steps in core are idempotent and do not create a second space.
   */
  async start(userId: number): Promise<ProvisioningStatus> {
    if (!this.enabled) {
      throw new ServiceUnavailableException({ code: 'provisioning_disabled' });
    }
    const client = await this.temporal.getClient();
    const workflowId = this.workflowId(userId);
    await client.workflow.start(PROVISION_WORKFLOW, {
      taskQueue: (this.settings.temporal as { taskQueue: string }).taskQueue,
      workflowId,
      args: [await this.input(userId)],
      workflowIdConflictPolicy: 'USE_EXISTING',
      workflowIdReusePolicy: 'ALLOW_DUPLICATE',
    });
    return { state: 'in_progress', workflowId };
  }

  /** Triggered after user creation: a Temporal error does not block login and will be reflected in status. */
  startInBackground(userId: number): void {
    if (!this.enabled) return;
    this.start(userId).catch((e: unknown) =>
      this.log.warn(
        `provisioning of ${userRef(userId)} not started: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
  }

  async status(userId: number): Promise<ProvisioningStatus> {
    const workflowId = this.workflowId(userId);
    if (!this.enabled) return { state: 'unavailable', workflowId };
    let client: Client;
    try {
      client = await this.temporal.getClient();
    } catch {
      return { state: 'unavailable', workflowId };
    }
    const handle = client.workflow.getHandle(workflowId);
    try {
      const d = await handle.describe();
      if (d.status.name === 'RUNNING')
        return { state: 'in_progress', workflowId };
      if (d.status.name === 'COMPLETED') return { state: 'done', workflowId };
    } catch (e) {
      if (e instanceof WorkflowNotFoundError)
        return { state: 'not_started', workflowId };
      return { state: 'unavailable', workflowId };
    }
    // Failed: step is the activity where the workflow crashed.
    try {
      await handle.result();
      return { state: 'done', workflowId };
    } catch (e) {
      const cause = e instanceof WorkflowFailedError ? e.cause : undefined;
      const step =
        cause instanceof ActivityFailure &&
        (PROVISION_STEPS as readonly string[]).includes(cause.activityType)
          ? cause.activityType
          : 'workflow';
      const inner = (cause as { cause?: Error } | undefined)?.cause;
      const message = (inner ?? cause ?? (e as Error)).message;
      return { state: 'error', step, message, workflowId };
    }
  }
}
