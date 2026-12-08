import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ActivityFailure,
  Client,
  Connection,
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
import { userRef } from '@utils/ids/external-id';

export type ProvisioningState =
  | 'not_started'
  | 'in_progress'
  | 'done'
  | 'error'
  | 'unavailable';

export interface ProvisioningStatus {
  state: ProvisioningState;
  /** Для `error`: шаг, на котором подготовка остановилась. */
  step?: string;
  message?: string;
  workflowId: string;
}

/**
 * Подготовка пользователя (user-provisioning). Cortex — только клиент Temporal: запускает workflow
 * `provisionUserWorkflow` из megabrain-core с детерминированным идентификатором и читает его статус.
 */
@Injectable()
export class ProvisioningService implements OnModuleDestroy {
  private readonly log = new Logger(ProvisioningService.name);
  private client?: Promise<{ client: Client; connection: Connection }>;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService<AllConfigType>,
  ) {}

  private get settings() {
    return this.config.getOrThrow('cortex', { infer: true });
  }

  get enabled(): boolean {
    return !!this.settings.temporal;
  }

  private temporal() {
    const t = this.settings.temporal;
    if (!t)
      throw new ServiceUnavailableException({ code: 'provisioning_disabled' });
    this.client ??= Connection.connect({
      address: t.address,
      connectTimeout: '5s',
    }).then((connection) => ({
      connection,
      client: new Client({ connection, namespace: t.namespace }),
    }));
    // Неудачное подключение не кэшируем: следующий вызов попробует снова.
    this.client.catch(() => (this.client = undefined));
    return this.client;
  }

  async onModuleDestroy() {
    const c = await this.client?.catch(() => undefined);
    await c?.connection.close();
  }

  /** Квоты: по каждой — наибольшая среди ролей пользователя (задача 8.5). */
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
   * Запуск подготовки (задачи 8.2–8.4). Идущая подготовка не дублируется (`USE_EXISTING`); после завершения
   * или ошибки повторный запуск допускается — шаги в core идемпотентны и второго пространства не создают.
   */
  async start(userId: number): Promise<ProvisioningStatus> {
    const { client } = await this.temporal();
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

  /** Запуск после заведения пользователя: ошибка Temporal не мешает входу, статус её покажет. */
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
      ({ client } = await this.temporal());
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
    // Завершился неуспешно: шаг — activity, на которой упал workflow.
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
