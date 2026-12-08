import { categoryOf, isOfficial } from './catalog-classify';

describe('категории и признак «официальный» каталога MCP', () => {
  it('категория по ключевым словам; без совпадений — other', () => {
    expect(categoryOf('Atlassian Rovo: Jira and Confluence')).toBe('tasks');
    expect(categoryOf('Stripe payments and invoices')).toBe('finance');
    expect(categoryOf('Notion workspace pages')).toBe('docs');
    expect(categoryOf('Slack messages and channels')).toBe('comms');
    expect(categoryOf('Postgres SQL queries')).toBe('data');
    expect(categoryOf('Квантовая хиромантия')).toBe('other');
  });

  it('официальный — сервер на домене сервиса', () => {
    expect(isOfficial('com.notion/mcp', 'https://mcp.notion.com/mcp')).toBe(
      true,
    );
    expect(isOfficial('com.stripe/mcp', 'https://mcp.stripe.com')).toBe(true);
    expect(
      isOfficial(
        'io.github.github/github-mcp-server',
        'https://api.githubcopilot.com/mcp/',
      ),
    ).toBe(true);
    expect(
      isOfficial('com.notion/mcp', 'https://notion.insightfulmcp.com/'),
    ).toBe(false);
    expect(
      isOfficial('io.github.alice/notion', 'https://mcp.notion.com/mcp'),
    ).toBe(false);
    expect(
      isOfficial('ai.smithery/notion', 'https://gateway.pipeworx.io/notion'),
    ).toBe(false);
  });
});
