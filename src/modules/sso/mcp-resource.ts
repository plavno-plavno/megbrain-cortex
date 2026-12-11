import { ConfigService } from '@nestjs/config';
import { AllConfigType } from '@config/config.type';

/** MCP client session channel: token scoped to `/mcp` resource audience, valid only there (cortex-mcp-server). */
export const MCP_CHANNEL = 'mcp';

/** External cortex URL (same as login pages). */
export const publicBase = (config: ConfigService<AllConfigType>) =>
  (
    config.getOrThrow('sso', { infer: true }).publicUrl ||
    config.getOrThrow('cortex', { infer: true }).issuer
  ).replace(/\/+$/, '');

/** MCP resource URL (RFC 8707/9728) — also the audience for MCP client tokens. */
export const mcpResource = (config: ConfigService<AllConfigType>) =>
  `${publicBase(config)}/mcp`;
