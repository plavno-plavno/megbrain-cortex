import { ConfigService } from '@nestjs/config';
import { AllConfigType } from '@config/config.type';

/** Канал сессии MCP-клиента: токен с аудиторией ресурса `/mcp`, действует только там (cortex-mcp-server). */
export const MCP_CHANNEL = 'mcp';

/** Внешний адрес cortex (как у страниц входа). */
export const publicBase = (config: ConfigService<AllConfigType>) =>
  (
    config.getOrThrow('sso', { infer: true }).publicUrl ||
    config.getOrThrow('cortex', { infer: true }).issuer
  ).replace(/\/+$/, '');

/** Адрес ресурса MCP (RFC 8707/9728) — он же аудитория токенов MCP-клиентов. */
export const mcpResource = (config: ConfigService<AllConfigType>) =>
  `${publicBase(config)}/mcp`;
