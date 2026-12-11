import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '@modules/audit/audit.service';
import { CatalogHeader, McpCatalogEntry } from './mcp-catalog.entity';
import { fetchIcon, Icon } from './catalog-icon';
import { categoryOf, isOfficial } from './catalog-classify';

export const REGISTRY_URL = 'https://registry.modelcontextprotocol.io';

interface RegistryServer {
  server: {
    name: string;
    title?: string;
    description?: string;
    version?: string;
    websiteUrl?: string;
    icons?: { src?: string; mimeType?: string }[];
    remotes?: { type: string; url: string; headers?: CatalogHeader[] }[];
  };
  _meta?: Record<
    string,
    { status?: string; publishedAt?: string; isLatest?: boolean } | undefined
  >;
}

/** Registry entry → catalog entry; only remote servers with streamable HTTP and no URL templates. */
export function fromRegistry(
  s: RegistryServer,
): Omit<McpCatalogEntry, 'id' | 'updatedAt'> | null {
  const remote = s.server.remotes?.find(
    (r) => r.type === 'streamable-http' && /^https:\/\/[^{}\s]+$/.test(r.url),
  );
  if (!remote) return null;
  const meta = s._meta?.['io.modelcontextprotocol.registry/official'];
  if (meta?.status && meta.status !== 'active') return null;
  const title = (s.server.title || s.server.name).slice(0, 300);
  return {
    // Name without `io.github.`: otherwise everything from the author's GitHub account would fall into "Development".
    category: categoryOf(
      `${title} ${s.server.name.replace(/^io\.github\.[^/]+\//, '')} ${s.server.description ?? ''}`,
    ),
    official: isOfficial(s.server.name, remote.url),
    name: s.server.name.slice(0, 300),
    title,
    description: (s.server.description ?? '').slice(0, 2000),
    url: remote.url.slice(0, 1000),
    websiteUrl: s.server.websiteUrl?.slice(0, 1000) ?? null,
    iconUrl:
      s.server.icons
        ?.map((i) => i.src ?? '')
        .find((src) => /^https:\/\/[^\s]{1,990}$/.test(src)) ?? null,
    headers: (remote.headers ?? []).slice(0, 10).map((h) => ({
      name: String(h.name).slice(0, 100),
      description: h.description?.slice(0, 500),
      isRequired: !!h.isRequired,
      isSecret: !!h.isSecret,
    })),
    version: s.server.version?.slice(0, 100) ?? null,
    source: 'registry',
    publishedAt: meta?.publishedAt ? new Date(meta.publishedAt) : null,
  };
}

/** MCP server catalog: search for the wizard and loading from the official MCP registry. */
/** Products whose official server is published by another company (Jira → Atlassian). */
const VENDOR_ALIASES: Record<string, string[]> = {
  jira: ['atlassian'],
  confluence: ['atlassian'],
  trello: ['atlassian'],
  bitbucket: ['atlassian'],
  gmail: ['google'],
  drive: ['google'],
  sheets: ['google'],
  calendar: ['google'],
  outlook: ['microsoft'],
  teams: ['microsoft'],
  sharepoint: ['microsoft'],
  onedrive: ['microsoft'],
  copilot: ['github', 'microsoft'],
  instagram: ['facebook', 'meta'],
  whatsapp: ['facebook', 'meta'],
};

@Injectable()
export class McpCatalogService {
  private readonly log = new Logger(McpCatalogService.name);
  private running: Promise<void> | null = null;
  private progress = { loaded: 0, error: null as string | null };
  /** In-memory icons: URL → image (or `null` if failed to load). */
  private readonly icons = new Map<string, Icon | null>();

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
  ) {}

  async search(
    q: string,
    limit: number,
    offset: number,
    filter: { category?: string; official?: boolean } = {},
  ) {
    const repo = this.ds.getRepository(McpCatalogEntry);
    const qb = repo.createQueryBuilder('e');
    const words = q
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 5);
    // Name without `io.github.`: otherwise "github" matches half the registry.
    const name = `lower(regexp_replace(e.name, '^io\.github\.', ''))`;
    const hostOf = `('.' || lower(substring(e.url from '^https?://([^/:]+)')) || '.')`;
    const esc = (w: string) => w.replace(/[%_\\]/g, '\\$&');
    words.forEach((w, i) =>
      qb.andWhere(
        `(lower(e.title) LIKE :w${i} OR ${name} LIKE :w${i} OR lower(e.description) LIKE :w${i} OR ${hostOf} LIKE :h${i})`,
        { [`w${i}`]: `%${esc(w)}%`, [`h${i}`]: `%.${esc(w)}.%` },
      ),
    );
    // Category counters — based on search and the "official" filter, without the category filter.
    const facetsQb = qb.clone();
    if (filter.official !== undefined) {
      qb.andWhere('e.official = :official', { official: filter.official });
      facetsQb.andWhere('e.official = :official', {
        official: filter.official,
      });
    }
    if (filter.category)
      qb.andWhere('e.category = :category', { category: filter.category });
    if (words.length) {
      // Order: official server of the searched service (Jira → Atlassian) → other official servers →
      // the rest; within each group — by title match proximity.
      const vendors = [words[0], ...(VENDOR_ALIASES[words[0]] ?? [])].map(esc);
      const own = vendors
        .map(
          (_, i) =>
            `lower(e.name) LIKE :own${i}a OR lower(e.name) LIKE :own${i}b OR ${hostOf} ~ :own${i}c`,
        )
        .join(' OR ');
      const params: Record<string, string> = {
        exact: words[0],
        prefix: `${esc(words[0])} %`,
      };
      vendors.forEach((v, i) => {
        params[`own${i}a`] = `%.${v}/%`;
        params[`own${i}b`] = `io.github.${v}/%`;
        // Root domain of the service (mcp.stripe.com), not a third-party subdomain (stripe.usefulapi.io).
        params[`own${i}c`] = `\\.${v.replace(/[^a-z0-9-]/g, '')}\\.[a-z]+\\.$`;
      });
      qb.orderBy(`CASE WHEN e.official AND (${own}) THEN 0 ELSE 1 END`)
        .addOrderBy('e.official', 'DESC')
        .addOrderBy(
          `CASE
          WHEN lower(e.title) = :exact OR lower(e.title) LIKE :prefix THEN 1
          WHEN lower(e.title) LIKE :w0 THEN 2
          WHEN ${name} LIKE :w0 THEN 3
          ELSE 4 END`,
        )
        .addOrderBy('length(e.title)')
        .addOrderBy('e.title')
        .setParameters(params);
    } else
      qb.orderBy('e.official', 'DESC').addOrderBy(
        'e.publishedAt',
        'DESC',
        'NULLS LAST',
      );
    const [data, total] = await qb.skip(offset).take(limit).getManyAndCount();
    const facets = (
      await facetsQb
        .select('e.category', 'category')
        .addSelect('count(*)::int', 'n')
        .orderBy()
        .groupBy('e.category')
        .getRawMany<{ category: string; n: number }>()
    ).reduce<Record<string, number>>((a, r) => ((a[r.category] = r.n), a), {});
    return { data, total, facets };
  }

  async status() {
    const [row] = await this.ds.query<{ n: number; at: Date | null }[]>(
      `SELECT count(*)::int AS n, max("updatedAt") AS at FROM mcp_catalog_entry`,
    );
    return {
      entries: row.n,
      updatedAt: row.at,
      refreshing: !!this.running,
      loaded: this.progress.loaded,
      error: this.progress.error,
      source: REGISTRY_URL,
    };
  }

  /** Background load; a repeated call while loading does not start a new one. */
  refresh(actor: string, fetchImpl: typeof fetch = fetch) {
    if (!this.running) {
      this.progress = { loaded: 0, error: null };
      this.running = this.load(actor, fetchImpl)
        .catch((e: unknown) => {
          this.progress.error = e instanceof Error ? e.message : String(e);
          this.log.warn(`registry import failed: ${this.progress.error}`);
        })
        .finally(() => {
          this.running = null;
        });
    }
    return this.running;
  }

  private async load(actor: string, fetchImpl: typeof fetch) {
    let cursor: string | undefined;
    let pages = 0;
    do {
      const u = new URL('/v0/servers', REGISTRY_URL);
      u.searchParams.set('limit', '100');
      u.searchParams.set('version', 'latest');
      if (cursor) u.searchParams.set('cursor', cursor);
      // The registry occasionally drops the connection mid-load: page fetch is retried up to 4 times.
      let j!: { servers: RegistryServer[]; metadata?: { nextCursor?: string } };
      for (let attempt = 1; ; attempt++) {
        try {
          const r = await fetchImpl(u, { signal: AbortSignal.timeout(30_000) });
          if (!r.ok) throw new Error(`registry responded ${r.status}`);
          j = (await r.json()) as typeof j;
          break;
        } catch (e) {
          if (attempt >= 4) throw e;
          await new Promise((res) => setTimeout(res, 1000 * attempt));
        }
      }
      const rows = j.servers
        .map(fromRegistry)
        .filter((x): x is NonNullable<typeof x> => !!x);
      // The same name can appear twice on a page — the latest version wins.
      const byName = new Map(rows.map((x) => [x.name, x]));
      if (byName.size)
        await this.ds
          .createQueryBuilder()
          .insert()
          .into(McpCatalogEntry)
          .values([...byName.values()])
          .orUpdate(
            [
              'title',
              'description',
              'url',
              'websiteUrl',
              'iconUrl',
              'category',
              'official',
              'headers',
              'version',
              'source',
              'publishedAt',
              'updatedAt',
            ],
            ['name'],
          )
          .execute();
      this.progress.loaded += byName.size;
      cursor = j.metadata?.nextCursor;
      pages++;
    } while (cursor && pages < 2000);
    await this.ds.transaction((m) =>
      this.audit.record(m, {
        actor,
        action: 'mcp_catalog.refreshed',
        subjectType: 'mcp_catalog',
        subjectId: 'registry',
        details: { loaded: this.progress.loaded, pages },
      }),
    );
  }

  async icon(
    id: number,
    fetchImpl: typeof fetch = fetch,
  ): Promise<Icon | null> {
    const e = await this.ds
      .getRepository(McpCatalogEntry)
      .findOne({ where: { id }, select: { id: true, iconUrl: true } });
    if (!e?.iconUrl) return null;
    if (this.icons.has(e.iconUrl)) return this.icons.get(e.iconUrl) ?? null;
    const icon = await fetchIcon(e.iconUrl, fetchImpl).catch(() => null);
    if (this.icons.size >= 2000)
      this.icons.delete(this.icons.keys().next().value as string);
    this.icons.set(e.iconUrl, icon);
    return icon;
  }
}
