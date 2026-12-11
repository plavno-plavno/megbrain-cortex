import type { RiskClass } from '@megabrain/contracts/cortex';
import type { ToolAutoAttach, ToolQueue } from './builtin-tool.entity';

export interface PlatformToolSeed {
  readonly name: string;
  readonly version: number;
  readonly queue: ToolQueue;
  readonly description: string;
  readonly riskClass: RiskClass;
  readonly systemOnly: boolean;
  readonly autoAttach: ToolAutoAttach;
  readonly managedByPlatform: true;
  readonly inputSchema: Record<string, unknown> | null;
  readonly outputSchema: Record<string, unknown> | null;
}

export const PLATFORM_TOOL_RELEASE = 'platform:generic-page-agent@1';

export const PAGE_CREATE_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['brief'],
  properties: {
    brief: {
      type: 'string',
      minLength: 1,
      description: 'Task brief describing the interactive HTML page to build.',
    },
    kind: {
      type: 'string',
      description:
        'Optional page kind hint (recommended: report, presentation, dashboard, diagram, timeline, comparison, spec, page).',
      examples: [
        'report',
        'presentation',
        'dashboard',
        'diagram',
        'timeline',
        'comparison',
        'spec',
        'page',
      ],
    },
    title: {
      type: 'string',
      minLength: 1,
      maxLength: 300,
      description: 'Optional human-readable page title.',
    },
    data: {
      type: 'array',
      maxItems: 100,
      description:
        'Optional input datasets from Space paths, artifact references, or inline JSON values.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', minLength: 1, maxLength: 1024 },
          artifactRef: { type: 'string', minLength: 1, maxLength: 1024 },
          inline: {},
          name: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
    },
    locale: {
      type: 'string',
      minLength: 2,
      maxLength: 32,
      description: 'Optional content locale (e.g. ru, en).',
    },
    revise: {
      type: 'object',
      additionalProperties: false,
      required: ['artifactRef', 'instructions'],
      description: 'Optional revision target and modification instructions.',
      properties: {
        artifactRef: { type: 'string', minLength: 1, maxLength: 1024 },
        instructions: { type: 'string', minLength: 1 },
      },
    },
    maxIterations: {
      type: 'integer',
      minimum: 1,
      maximum: 8,
      default: 5,
      description: 'Maximum build-verify-fix iterations (1..8, default 5).',
    },
  },
};

export const PAGE_CREATE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'iterations', 'summary', 'childRunId'],
  properties: {
    status: {
      type: 'string',
      enum: ['passed', 'passed_with_warnings', 'best_effort', 'failed'],
    },
    artifact: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'title', 'mediaType', 'sha256'],
      properties: {
        path: { type: 'string', minLength: 1 },
        title: { type: 'string', minLength: 1 },
        mediaType: { const: 'text/html' },
        sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      },
    },
    report: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1 },
      },
    },
    iterations: { type: 'integer', minimum: 0 },
    summary: { type: 'string' },
    childRunId: { type: 'string', minLength: 1 },
  },
};

/** All 8 platform-managed `page.*@1` tools seeded by migration and enforced by cortex. */
export const PLATFORM_PAGE_TOOLS: readonly PlatformToolSeed[] = [
  {
    name: 'page.create',
    version: 1,
    queue: 'system',
    description:
      'Создаёт интерактивную HTML-страницу (отчёт, презентацию, дашборд, диаграмму, дорожную карту, сравнение или спецификацию) через системного агента page-builder.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: PAGE_CREATE_INPUT_SCHEMA,
    outputSchema: PAGE_CREATE_OUTPUT_SCHEMA,
  },
  {
    name: 'page.write_files',
    version: 1,
    queue: 'sandbox',
    description:
      'Записывает исходные файлы проекта страницы и структурированный план в изолированную песочницу page-builder.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
  {
    name: 'page.load_data',
    version: 1,
    queue: 'sandbox',
    description:
      'Загружает переданные родителем источники данных из Space (только read-only в рамках space_access) в песочницу.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
  {
    name: 'page.build',
    version: 1,
    queue: 'sandbox',
    description:
      'Собирает автономный однофайловый HTML-бандл (≤ 10 МБ) в изолированной песочнице без сети.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
  {
    name: 'page.behave',
    version: 1,
    queue: 'sandbox',
    description:
      'Выполняет поведенческие интерактивные сценарии (клики, ввод, переходы, проверки состояния) на собранной странице в песочнице.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
  {
    name: 'page.check',
    version: 1,
    queue: 'sandbox',
    description:
      'Запускает детерминированные проверки вёрстки, доступности (axe-core WCAG AA), безопасности, печати и снимает скриншоты экранов.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
  {
    name: 'page.snapshot',
    version: 1,
    queue: 'sandbox',
    description:
      'Публикует проверенный однофайловый HTML-артефакт и отчёт проверок в каталог artifacts/page-builder/{runId}/ пространства.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
  {
    name: 'page.review',
    version: 1,
    queue: 'llm',
    description:
      'Проводит визуальную VLM-оценку скриншотов собранной страницы и фиксирует доверенный вердикт шлюза качества.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
] as const;
