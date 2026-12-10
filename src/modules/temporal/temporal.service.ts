import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, Connection, WorkflowNotFoundError } from '@temporalio/client';
import { AllConfigType } from '@config/config.type';

export interface RunningWorkflowFilter {
  tenant: string;
  userRef?: string;
  agentId?: string;
  spaceId?: string;
  limit?: number;
}

export interface RunningWorkflowInfo {
  workflowId: string;
  runId: string;
  status: string;
  startTime?: Date;
}

export interface CancelWorkflowResult {
  signalled: boolean;
  alreadyClosed: boolean;
  fallbackCancelled: boolean;
}

const escapeVisibilityValue = (v: string) =>
  `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function buildRunningWorkflowQuery(
  filter: RunningWorkflowFilter,
): string {
  const parts = [
    `ExecutionStatus = 'Running'`,
    `tenant = ${escapeVisibilityValue(filter.tenant)}`,
  ];
  if (filter.userRef)
    parts.push(`owner = ${escapeVisibilityValue(filter.userRef)}`);
  if (filter.agentId)
    parts.push(`agent = ${escapeVisibilityValue(filter.agentId)}`);
  if (filter.spaceId)
    parts.push(`space = ${escapeVisibilityValue(filter.spaceId)}`);
  return parts.join(' AND ');
}

/**
 * Общий клиент Temporal (концепт observability 5.3): ленивое подключение для
 * подготовки пользователей (`ProvisioningService`) и наблюдаемости/отмены запусков (`ObservabilityService`).
 */
@Injectable()
export class TemporalService implements OnModuleDestroy {
  private readonly log = new Logger(TemporalService.name);
  private connPromise?: Promise<{ client: Client; connection: Connection }>;

  constructor(private readonly config: ConfigService<AllConfigType>) {}

  private get cortex() {
    return this.config.getOrThrow('cortex', { infer: true });
  }

  get temporalConfig() {
    return this.cortex.temporal;
  }

  get enabled(): boolean {
    return !!this.cortex.temporal;
  }

  async getClient(): Promise<Client> {
    const t = this.cortex.temporal;
    if (!t) {
      throw new ServiceUnavailableException({ code: 'temporal_unavailable' });
    }
    if (!this.connPromise) {
      this.connPromise = Connection.connect({
        address: t.address,
        connectTimeout: '5s',
      }).then((connection) => ({
        connection,
        client: new Client({ connection, namespace: t.namespace }),
      }));
      // Неудачное подключение не кэшируем: следующий вызов попробует снова.
      this.connPromise.catch(() => {
        this.connPromise = undefined;
      });
    }
    const { client } = await this.connPromise;
    return client;
  }

  async onModuleDestroy(): Promise<void> {
    const c = await this.connPromise?.catch(() => undefined);
    this.connPromise = undefined;
    await c?.connection.close().catch(() => undefined);
  }

  /** Список запущенных workflow по Visibility Search Attributes (tenant, owner, agent, space). */
  async listRunningWorkflows(
    filter: RunningWorkflowFilter,
  ): Promise<RunningWorkflowInfo[]> {
    if (!this.enabled) return [];
    const client = await this.getClient();
    const query = buildRunningWorkflowQuery(filter);
    const limit = filter.limit ?? 500;
    const items: RunningWorkflowInfo[] = [];
    for await (const wf of client.workflow.list({ query })) {
      items.push({
        workflowId: wf.workflowId,
        runId: wf.runId,
        status: wf.status.name,
        startTime: wf.startTime,
      });
      if (items.length >= limit) break;
    }
    return items;
  }

  /**
   * Остановка запущенного workflow: приоритетно через сигнал `cancel` с причиной,
   * с безопасным fallback на `handle.cancel()` при отсутствии обработчика.
   */
  async cancelRunWorkflow(
    workflowId: string,
    reason: string,
  ): Promise<CancelWorkflowResult> {
    const client = await this.getClient();
    const handle = client.workflow.getHandle(workflowId);
    try {
      await handle.signal('cancel', { reason });
      return {
        signalled: true,
        alreadyClosed: false,
        fallbackCancelled: false,
      };
    } catch (e) {
      if (isWorkflowClosedError(e)) {
        return {
          signalled: false,
          alreadyClosed: true,
          fallbackCancelled: false,
        };
      }
      this.log.warn(
        `cancel signal failed for ${workflowId}, falling back to handle.cancel(): ${e instanceof Error ? e.message : String(e)}`,
      );
      try {
        await handle.cancel();
        return {
          signalled: false,
          alreadyClosed: false,
          fallbackCancelled: true,
        };
      } catch (e2) {
        if (isWorkflowClosedError(e2)) {
          return {
            signalled: false,
            alreadyClosed: true,
            fallbackCancelled: false,
          };
        }
        throw e2;
      }
    }
  }
}

function isWorkflowClosedError(e: unknown): boolean {
  if (e instanceof WorkflowNotFoundError) return true;
  if (!(e instanceof Error)) return false;
  return (
    e.name === 'WorkflowNotFoundError' ||
    /not found|already completed|already closed/i.test(e.message)
  );
}
