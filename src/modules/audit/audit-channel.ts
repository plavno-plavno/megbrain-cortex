import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Channel through which the action arrived (cortex-mcp-server, "Auditing actions via MCP"). Set only
 * in-process by the MCP module around proxying to admin API; cannot be forged externally.
 */
export interface AuditChannel {
  via: 'mcp';
  client: string;
}

export const auditChannel = new AsyncLocalStorage<AuditChannel>();
