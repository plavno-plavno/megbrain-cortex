import {
  isLoopback,
  redirectMatches,
} from '@modules/sso/dynamic-clients.service';
import {
  AllowedRedirects,
  DEFAULT_ALLOWED_REDIRECTS,
  McpSettingsService,
} from '@modules/sso/mcp-settings.service';
import { TOOLS } from './catalog';
import { secretPaths, stripSecrets } from './secrets';

describe('MCP: секреты, адреса возврата, каталог', () => {
  it('Защита на выходе: поля-секреты вырезаются на любой глубине', () => {
    const out = stripSecrets({
      id: 'x',
      hasKey: true,
      apiKey: 'sk-1',
      nested: [{ password: 'p', title: 't', refreshToken: 'r' }],
      auth: { clientSecret: 's', mode: 'none' },
    });
    expect(out).toEqual({
      id: 'x',
      hasKey: true,
      nested: [{ title: 't' }],
      auth: { mode: 'none' },
    });
  });

  it('секреты во входе находятся с путями; пустые значения не в счёт', () => {
    expect(
      secretPaths({
        changes: { apiKey: 'sk', title: 'a' },
        list: [{ token: 't' }],
        password: '',
      }),
    ).toEqual(['changes.apiKey', 'list[0].token']);
  });

  it('Петлевой адрес с другим портом: порт не сравнивается, путь и хост — да', () => {
    expect(isLoopback('http://localhost:53122/callback')).toBe(true);
    expect(isLoopback('https://localhost/cb')).toBe(false);
    expect(
      redirectMatches(
        'http://localhost:53122/callback',
        'http://localhost:60001/callback',
      ),
    ).toBe(true);
    expect(
      redirectMatches(
        'http://localhost:53122/callback',
        'http://localhost:60001/other',
      ),
    ).toBe(false);
    expect(
      redirectMatches(
        'http://localhost:53122/callback',
        'http://127.0.0.1:53122/callback',
      ),
    ).toBe(false);
    expect(
      redirectMatches(
        'https://claude.ai/api/mcp/auth_callback',
        'https://claude.ai/api/mcp/auth_callback',
      ),
    ).toBe(true);
  });

  it('Состав каталога и признаки изменений', () => {
    const names = TOOLS.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    for (const d of TOOLS) {
      expect(d.routes.length).toBeGreaterThan(0);
      if (d.destructive) expect(d.readOnly).toBe(false);
      expect(d.name).toMatch(/^[a-z][a-z0-9_]{1,63}$/);
    }
    const sections = [
      'agent',
      'role',
      'user',
      'device',
      'connection',
      'database',
      'tool',
      'llm',
      'audit',
      'department',
      'directory',
      'quota',
    ];
    for (const s of sections)
      expect(names.some((n) => n.startsWith(s))).toBe(true);
    for (const qTool of [
      'quota_policy_get',
      'quota_policy_set',
      'role_limits_set',
      'department_quotas_get',
      'department_quotas_set',
      'user_quotas_get',
      'user_quota_override_set',
      'user_quota_reset',
      'user_quota_bonus_grant',
    ]) {
      expect(names).toContain(qTool);
    }
  });

  it('настройки по умолчанию: адреса Claude; формат — только https без фрагмента', async () => {
    expect(AllowedRedirects.parse(DEFAULT_ALLOWED_REDIRECTS)).toEqual(
      DEFAULT_ALLOWED_REDIRECTS,
    );
    expect(AllowedRedirects.safeParse(['http://x.example/cb']).success).toBe(
      false,
    );
    expect(AllowedRedirects.safeParse(['https://x.example/cb#f']).success).toBe(
      false,
    );
    const empty = { query: () => Promise.resolve([]) };
    const svc = new McpSettingsService(empty as never);
    await expect(svc.allowedRedirects()).resolves.toEqual(
      DEFAULT_ALLOWED_REDIRECTS,
    );
    await expect(svc.enabled()).resolves.toBe(
      process.env.CORTEX_MCP_ENABLED === 'true',
    );
  });
});
