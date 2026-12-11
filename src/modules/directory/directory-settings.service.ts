import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { DirectoryConnection } from './directory-client';
import { parseDn } from './ldap';

const KEY = 'directory.ad';
/** Read-only bind account password — stored only in vault (directory-sync, "Directory connection"). */
export const DIRECTORY_SECRET_PATH = 'megabrain/directory/ad';
export const DEFAULT_USER_FILTER =
  '(&(objectCategory=person)(objectClass=user))';

const dn = z
  .string()
  .trim()
  .min(3)
  .max(1000)
  .refine(
    (v) => parseDn(v).every((r) => r.type && r.value),
    'distinguished name',
  );

/** Stored connection settings (without password). */
export const DirectorySettings = z.object({
  enabled: z.boolean().default(false),
  url: z
    .union([
      z.literal(''),
      z
        .string()
        .trim()
        .max(500)
        .regex(
          /^ldaps?:\/\/[^\s/]+(:\d+)?\/?$/i,
          'ldap:// or ldaps:// address',
        ),
    ])
    .default(''),
  startTls: z.boolean().default(false),
  tlsCaPem: z.string().max(20_000).nullable().default(null),
  bindDn: z.string().trim().max(1000).default(''),
  baseDn: z.string().trim().max(1000).default(''),
  userFilter: z
    .string()
    .trim()
    .min(3)
    .max(2000)
    .refine(
      (v) => v.startsWith('(') && v.endsWith(')'),
      'LDAP filter in parentheses',
    )
    .default(DEFAULT_USER_FILTER),
  searchOus: z.array(dn).max(50).default([]),
  departmentSource: z.enum(['ou', 'attribute']).default('ou'),
  departmentAttribute: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/)
    .default('department'),
  intervalMinutes: z.number().int().min(0).max(1440).default(60),
  loginEnabled: z.boolean().default(false),
  disableThreshold: z.number().min(0).max(1).default(0.2),
  hasPassword: z.boolean().default(false),
});
export type DirectorySettings = z.infer<typeof DirectorySettings>;

/** Update settings: any fields; password is write-only. */
const Update = DirectorySettings.omit({ hasPassword: true })
  .partial()
  .extend({
    password: z.string().min(1).max(500).optional(),
    bindDn: dn.optional(),
    baseDn: dn.optional(),
  })
  .strict();

/** `ldap://` without StartTLS is only allowed in development environments (`CORTEX_DIRECTORY_ALLOW_PLAIN=true`). */
const plainAllowed = () => process.env.CORTEX_DIRECTORY_ALLOW_PLAIN === 'true';

const invalid = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });

@Injectable()
export class DirectorySettingsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly vault: VaultKv,
    private readonly audit: AuditService,
  ) {}

  async get(): Promise<DirectorySettings> {
    const [row] = (await this.ds.query(
      'SELECT value FROM system_setting WHERE key = $1',
      [KEY],
    )) as { value: unknown }[];
    const parsed = DirectorySettings.safeParse(row?.value ?? {});
    return parsed.success ? parsed.data : DirectorySettings.parse({});
  }

  /** Save settings; password goes to vault, and only the list of changed fields is recorded in the audit log. */
  async update(input: unknown, actor: string): Promise<DirectorySettings> {
    const r = Update.safeParse(input);
    if (!r.success)
      throw invalid(
        'invalid_request',
        r.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; '),
      );
    // In zod 4 `.partial()` injects defaults: only explicitly passed fields are included in the update.
    const given = new Set(Object.keys(input as object));
    const { password, ...parsed } = r.data;
    const patch = Object.fromEntries(
      Object.entries(parsed).filter(([k]) => given.has(k)),
    );
    const prev = await this.get();
    const next: DirectorySettings = {
      ...prev,
      ...patch,
      hasPassword: prev.hasPassword || !!password,
    };
    if (
      next.url &&
      /^ldap:\/\//i.test(next.url) &&
      !next.startTls &&
      !plainAllowed()
    )
      throw new UnprocessableEntityException({
        code: 'directory_insecure',
        message:
          'use ldaps:// or StartTLS: the password would cross the network in clear text',
      });
    if (
      next.enabled &&
      (!next.url || !next.bindDn || !next.baseDn || !next.hasPassword)
    )
      throw invalid(
        'directory_incomplete',
        'address, account, password and search root are required to enable the directory',
      );
    if (password) {
      if (!this.vault.configured)
        throw invalid(
          'vault_not_configured',
          'the secret store is not configured',
        );
      await this.vault.put(DIRECTORY_SECRET_PATH, { password });
    }
    const changed = Object.keys(patch).filter(
      (k) =>
        JSON.stringify(prev[k as keyof DirectorySettings]) !==
        JSON.stringify(next[k as keyof DirectorySettings]),
    );
    await this.ds.transaction(async (m) => {
      await m.query(
        `INSERT INTO system_setting (key, value, "updatedBy", "updatedAt") VALUES ($1, $2::jsonb, $3, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = now()`,
        [KEY, JSON.stringify(next), actor],
      );
      await this.audit.record(m, {
        actor,
        action: 'directory.settings_changed',
        subjectType: 'setting',
        subjectId: KEY,
        details: { changed, passwordChanged: !!password },
      });
    });
    return next;
  }

  /**
   * Connection for testing or syncing: settings and password from vault. `override` contains unsaved
   * form fields for "Test connection" (without password).
   */
  async connection(settings?: DirectorySettings): Promise<DirectoryConnection> {
    const s = settings ?? (await this.get());
    if (!s.url || !s.bindDn || !s.baseDn || !s.hasPassword)
      throw invalid(
        'directory_not_configured',
        'set the address, account, password and search root first',
      );
    const secret = await this.vault.get(DIRECTORY_SECRET_PATH);
    if (!secret?.password)
      throw invalid(
        'directory_not_configured',
        'the account password is missing in the secret store',
      );
    return {
      url: s.url,
      startTls: s.startTls,
      tlsCaPem: s.tlsCaPem,
      bindDn: s.bindDn,
      password: secret.password,
      baseDn: s.baseDn,
      userFilter: s.userFilter,
      searchOus: s.searchOus,
      departmentAttribute: s.departmentAttribute,
      readOus: s.departmentSource === 'ou',
    };
  }
}
