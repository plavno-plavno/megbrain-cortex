import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Канал, через который пришло действие (cortex-mcp-server, «Аудит действий через MCP»). Задаётся только
 * внутри процесса — модулем MCP вокруг ретрансляции в admin API; снаружи его подделать нельзя.
 */
export interface AuditChannel {
  via: 'mcp';
  client: string;
}

export const auditChannel = new AsyncLocalStorage<AuditChannel>();
