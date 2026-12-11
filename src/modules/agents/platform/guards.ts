import { ForbiddenException } from '@nestjs/common';
import { PAGE_BUILDER_AGENT_ID } from '@megabrain/contracts/cortex';
import type { Agent } from '../agent.entity';

/** Reserved platform system agent identifiers that cannot be claimed by tenant agents. */
export const RESERVED_SYSTEM_AGENT_IDS: ReadonlySet<string> = new Set([
  PAGE_BUILDER_AGENT_ID,
]);

export function isSystemAgent(
  agent: Pick<Agent, 'kind' | 'origin'> | null | undefined,
): boolean {
  return agent?.kind === 'system' || agent?.origin === 'platform';
}

/** Rejects any user/admin/CI/builder/MCP mutation on a platform system agent. */
export function assertMutableAgent(
  agent: Pick<Agent, 'id' | 'kind' | 'origin'> | null | undefined,
): void {
  if (isSystemAgent(agent)) {
    throw new ForbiddenException({
      code: 'system_agent_immutable',
      message: 'system platform agent cannot be modified or deleted',
    });
  }
}

/** Rejects creating or uploading a tenant agent with a reserved system agent identifier. */
export function assertNotReservedAgentId(agentId: string): void {
  if (RESERVED_SYSTEM_AGENT_IDS.has(agentId)) {
    throw new ForbiddenException({
      code: 'system_agent_immutable',
      message: `system platform agent "${agentId}" cannot be modified or created by users`,
    });
  }
}
