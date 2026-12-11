/**
 * Category and "official" flag for a catalog entry. The MCP registry has no categories — they are derived
 * from keywords in the title, name, and description (first match in list order).
 */
export const CATALOG_CATEGORIES = [
  {
    key: 'dev',
    label: 'Разработка',
    words: [
      'github',
      'gitlab',
      'bitbucket',
      'git ',
      'code',
      'repo',
      'npm',
      'pypi',
      'sdk',
      'api docs',
      'documentation',
      'debug',
      'test',
      'ci/cd',
      'pull request',
      'developer',
      'compiler',
      'lint',
    ],
  },
  {
    key: 'tasks',
    label: 'Задачи и проекты',
    words: [
      'jira',
      'linear',
      'asana',
      'trello',
      'clickup',
      'monday',
      'todo',
      'task',
      'issue',
      'project management',
      'kanban',
      'sprint',
      'ticket',
    ],
  },
  {
    key: 'docs',
    label: 'Документы и знания',
    words: [
      'notion',
      'confluence',
      'wiki',
      'docs',
      'document',
      'notes',
      'knowledge',
      'obsidian',
      'google drive',
      'dropbox',
      'box.com',
      'pdf',
      'file',
    ],
  },
  {
    key: 'crm',
    label: 'CRM и продажи',
    words: [
      'crm',
      'salesforce',
      'hubspot',
      'pipedrive',
      'sales',
      'lead',
      'customer',
      'deal',
      'zendesk',
      'intercom',
      'support desk',
      'helpdesk',
    ],
  },
  {
    key: 'finance',
    label: 'Финансы и платежи',
    words: [
      'stripe',
      'paypal',
      'payment',
      'invoice',
      'billing',
      'accounting',
      'bank',
      'finance',
      'tax',
      'quickbooks',
      'xero',
      'crypto',
      'wallet',
      'defi',
      'blockchain',
      'token',
      'trading',
      'stock market',
    ],
  },
  {
    key: 'commerce',
    label: 'Интернет-магазины',
    words: [
      'shopify',
      'woocommerce',
      'ecommerce',
      'e-commerce',
      'shop',
      'store',
      'product catalog',
      'order',
      'cart',
      'marketplace',
      'amazon',
    ],
  },
  {
    key: 'marketing',
    label: 'Маркетинг и аналитика',
    words: [
      'analytics',
      'marketing',
      'seo',
      'ads',
      'campaign',
      'mailchimp',
      'google analytics',
      'metrics',
      'social media',
      'twitter',
      'linkedin',
      'instagram',
      'youtube',
      'tiktok',
    ],
  },
  {
    key: 'comms',
    label: 'Почта и общение',
    words: [
      'slack',
      'email',
      'gmail',
      'outlook',
      'teams',
      'telegram',
      'whatsapp',
      'discord',
      'chat',
      'message',
      'sms',
      'calendar',
      'meeting',
      'zoom',
    ],
  },
  {
    key: 'data',
    label: 'Данные и базы',
    words: [
      'database',
      'sql',
      'postgres',
      'mysql',
      'mongodb',
      'redis',
      'bigquery',
      'snowflake',
      'supabase',
      'airtable',
      'spreadsheet',
      'sheets',
      'dataset',
      'data warehouse',
      'vector',
    ],
  },
  {
    key: 'cloud',
    label: 'Облако и DevOps',
    words: [
      'aws',
      'azure',
      'gcp',
      'google cloud',
      'cloudflare',
      'vercel',
      'netlify',
      'kubernetes',
      'docker',
      'terraform',
      'deploy',
      'devops',
      'infrastructure',
      'server monitoring',
      'sentry',
      'datadog',
      'grafana',
      'observability',
      'logs',
    ],
  },
  {
    key: 'security',
    label: 'Безопасность',
    words: [
      'security',
      'vulnerability',
      'auth',
      'identity',
      'okta',
      'compliance',
      'threat',
      'pentest',
      'cve',
      'secret',
    ],
  },
  {
    key: 'design',
    label: 'Дизайн и медиа',
    words: [
      'figma',
      'canva',
      'design',
      'image',
      'video',
      'audio',
      'photo',
      'music',
      'podcast',
      'diagram',
      'presentation',
    ],
  },
  {
    key: 'search',
    label: 'Поиск и веб',
    words: [
      'search',
      'web',
      'browser',
      'scrap',
      'crawl',
      'news',
      'weather',
      'maps',
      'travel',
      'flight',
      'hotel',
      'wikipedia',
    ],
  },
  {
    key: 'ai',
    label: 'ИИ и агенты',
    words: [
      'llm',
      'agent',
      'ai ',
      'gpt',
      'claude',
      'model',
      'prompt',
      'memory',
      'rag',
      'embedding',
    ],
  },
] as const;
export type CatalogCategory =
  | (typeof CATALOG_CATEGORIES)[number]['key']
  | 'other';

export function categoryOf(text: string): CatalogCategory {
  const t = ` ${text.toLowerCase()} `;
  for (const c of CATALOG_CATEGORIES)
    if (c.words.some((w) => t.includes(w))) return c.key;
  return 'other';
}

const hostLabels = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().split('.');
  } catch {
    return [];
  }
};

/**
 * Official means a server hosted on the service's own domain: registry name `com.notion/…` and address mcp.notion.com
 * (or a domain starting with the name: `io.github.github/…` → api.githubcopilot.com).
 */
export function isOfficial(name: string, url: string): boolean {
  const m =
    /^(?:com|io|ai|dev|app|so|co|net|org|us|cloud)\.(?:github\.)?([a-z0-9-]+)\//.exec(
      name.toLowerCase(),
    );
  if (!m) return false;
  const vendor = m[1];
  if (vendor.length < 3) return false;
  // Only the root domain (notion.com), not a subdomain of a third-party site (notion.insightfulmcp.com).
  const labels = hostLabels(url);
  const site = labels.length >= 2 ? labels[labels.length - 2] : '';
  // Accounts are often named with a prefix or suffix: getsentry → sentry.dev, linear-app → linear.app.
  const core = vendor
    .replace(/^(?:get|use|try|go)(?=[a-z]{4})/, '')
    .replace(/-?(?:hq|app|inc|labs|ai|io|dev|official)$/, '');
  return [vendor, core].some(
    (v) =>
      v.length >= 3 && (site === v || (v.length >= 5 && site.startsWith(v))),
  );
}
