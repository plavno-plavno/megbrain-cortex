import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';

/** Claude redirect URIs (claude.ai and claude.com) — allowed for dynamic clients by default. */
export const DEFAULT_ALLOWED_REDIRECTS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

const ENABLED = 'mcp.enabled';
const REDIRECTS = 'mcp.allowed_redirects';

export const AllowedRedirects = z
  .array(
    z
      .string()
      .max(500)
      .refine((u) => {
        try {
          const x = new URL(u);
          return x.protocol === 'https:' && !x.hash;
        } catch {
          return false;
        }
      }, 'https URL without fragment'),
  )
  .max(50);

/**
 * MCP access settings in `system_setting` (task 1.3): whether the server is enabled (defaults to
 * `CORTEX_MCP_ENABLED`, otherwise disabled) and https redirect URIs allowed for dynamic clients.
 */
@Injectable()
export class McpSettingsService {
  /** Default value is read from environment at process startup. */
  private readonly enabledByDefault = process.env.CORTEX_MCP_ENABLED === 'true';

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  private async read(key: string): Promise<unknown> {
    const [row] = (await this.ds.query(
      `SELECT value FROM system_setting WHERE key = $1`,
      [key],
    )) as { value: unknown }[];
    return row?.value;
  }

  private async write(key: string, value: unknown, actor: string) {
    await this.ds.query(
      `INSERT INTO system_setting (key, value, "updatedBy", "updatedAt") VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = now()`,
      [key, JSON.stringify(value), actor],
    );
  }

  async enabled(): Promise<boolean> {
    const v = await this.read(ENABLED);
    return typeof v === 'boolean' ? v : this.enabledByDefault;
  }

  async setEnabled(on: boolean, actor: string) {
    await this.write(ENABLED, on, actor);
  }

  async allowedRedirects(): Promise<string[]> {
    const v = AllowedRedirects.safeParse(await this.read(REDIRECTS));
    return v.success ? v.data : DEFAULT_ALLOWED_REDIRECTS;
  }

  async setAllowedRedirects(list: string[], actor: string) {
    await this.write(REDIRECTS, AllowedRedirects.parse(list), actor);
  }
}
