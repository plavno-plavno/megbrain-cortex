import { fromRegistry } from './mcp-catalog.service';

const srv = (remotes: unknown, extra: object = {}) =>
  ({
    server: {
      name: 'io.github.acme/crm',
      title: 'Acme CRM',
      description: 'CRM tools',
      version: '1.2.0',
      websiteUrl: 'https://acme.dev',
      remotes,
      ...extra,
    },
    _meta: {
      'io.modelcontextprotocol.registry/official': {
        status: 'active',
        publishedAt: '2026-11-01T00:00:00Z',
      },
    },
  }) as never;

describe('fromRegistry (каталог MCP из реестра)', () => {
  it('берёт удалённый streamable HTTP-адрес и заголовки', () => {
    const e = fromRegistry(
      srv([
        { type: 'sse', url: 'https://acme.dev/sse' },
        {
          type: 'streamable-http',
          url: 'https://acme.dev/mcp',
          headers: [
            { name: 'Authorization', isSecret: true, isRequired: true },
          ],
        },
      ]),
    );
    expect(e).toMatchObject({
      name: 'io.github.acme/crm',
      title: 'Acme CRM',
      url: 'https://acme.dev/mcp',
      headers: [{ name: 'Authorization', isSecret: true, isRequired: true }],
      version: '1.2.0',
    });
    expect(e?.publishedAt?.toISOString()).toBe('2026-11-01T00:00:00.000Z');
  });

  it('пропускает только-локальные, SSE, http:// и адреса-шаблоны', () => {
    expect(fromRegistry(srv(undefined))).toBeNull();
    expect(
      fromRegistry(srv([{ type: 'sse', url: 'https://a/sse' }])),
    ).toBeNull();
    expect(
      fromRegistry(srv([{ type: 'streamable-http', url: 'http://a/mcp' }])),
    ).toBeNull();
    expect(
      fromRegistry(
        srv([{ type: 'streamable-http', url: 'https://{tenant}.a.dev/mcp' }]),
      ),
    ).toBeNull();
  });

  it('без title — имя реестра; удалённые из реестра (status ≠ active) пропускаются', () => {
    expect(
      fromRegistry(
        srv([{ type: 'streamable-http', url: 'https://a/mcp' }], {
          title: undefined,
        }),
      )?.title,
    ).toBe('io.github.acme/crm');
    const deleted = srv([
      { type: 'streamable-http', url: 'https://a/mcp' },
    ]) as {
      _meta: Record<string, { status: string }>;
    };
    deleted._meta['io.modelcontextprotocol.registry/official'].status =
      'deleted';
    expect(fromRegistry(deleted as never)).toBeNull();
  });
});
