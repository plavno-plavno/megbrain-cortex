import {
  CONTEXT_LIST_TOOL_KEY,
  CONTEXT_QUERY_TOOL_KEY,
  CONTEXT_READ_TOOL_KEY,
  CONTEXT_SAVE_TOOL_KEY,
  CONTEXT_SEARCH_TOOL_KEY,
  CONTEXT_SHARE_TOOL_KEY,
  PAGE_CREATE_TOOL_KEY,
  PLATFORM_CONTEXT_TOOL_KEYS,
  type RiskClass,
} from '@megabrain/contracts/cortex';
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
export const PLATFORM_DOC_RELEASE = 'platform:docx-editor@1';
export const PLATFORM_CONTEXT_RELEASE = 'platform:space-context@1';

export {
  CONTEXT_LIST_TOOL_KEY,
  CONTEXT_QUERY_TOOL_KEY,
  CONTEXT_READ_TOOL_KEY,
  CONTEXT_SAVE_TOOL_KEY,
  CONTEXT_SEARCH_TOOL_KEY,
  CONTEXT_SHARE_TOOL_KEY,
  PLATFORM_CONTEXT_TOOL_KEYS,
};

export const DOC_CREATE_TOOL_KEY = 'doc.create@1';
export const DOC_READ_TOOL_KEY = 'doc.read@1';
export const DOC_EDIT_TOOL_KEY = 'doc.edit@1';

export const PLATFORM_DOC_TOOL_KEYS = [
  DOC_CREATE_TOOL_KEY,
  DOC_READ_TOOL_KEY,
  DOC_EDIT_TOOL_KEY,
] as const;

export const DOCX_MEDIA_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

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
      default: 8,
      description:
        'Build ceiling (1..8, default 8). Omit unless the user requests a lower limit. Finish on acceptance.',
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
      'Выполняет поведенческие сценарии (click и hover с position:{x,y} в CSS-пикселях от угла элемента, ввод, переходы, проверки состояния) на собранной странице в песочнице.',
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
      'Повторно открывает итоговый HTML в чистой сессии и при успешной проверке сохраняет страницу и отчёт в пространстве.',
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
      'Сверяет снимки и результаты проверок с брифом, выбирает принятие, доработку оформления или исправление страницы.',
    riskClass: 'read',
    systemOnly: true,
    autoAttach: 'none',
    managedByPlatform: true,
    inputSchema: null,
    outputSchema: null,
  },
] as const;

const DOC_ARTIFACT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'title', 'mediaType', 'sha256'],
  properties: {
    path: { type: 'string', minLength: 1 },
    title: { type: 'string', minLength: 1 },
    mediaType: { const: DOCX_MEDIA_TYPE },
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  },
};

export const DOC_CREATE_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['blueprint'],
  properties: {
    blueprint: {
      type: 'object',
      required: ['version', 'meta', 'blocks'],
      description: 'Structured DocBlueprint v1 document specification.',
      properties: {
        version: { const: 1 },
        meta: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1 },
            subtitle: { type: 'string' },
            author: { type: 'string' },
            date: { type: 'string' },
            subject: { type: 'string' },
            language: { type: 'string' },
          },
        },
        page: {
          type: 'object',
          properties: {
            size: { type: 'string', enum: ['A4', 'Letter'] },
            orientation: { type: 'string', enum: ['portrait', 'landscape'] },
            margins: { type: 'string', enum: ['normal', 'narrow', 'wide'] },
          },
        },
        headerFooter: {
          type: 'object',
          properties: {
            headerText: { type: 'string' },
            footerText: { type: 'string' },
            pageNumbers: { type: 'boolean' },
            differentFirstPage: { type: 'boolean' },
          },
        },
        theme: {
          type: 'string',
          enum: ['corporate', 'minimal', 'legal'],
        },
        blocks: {
          type: 'array',
          minItems: 1,
          maxItems: 2000,
          items: {
            type: 'object',
            required: ['id', 'type'],
            properties: {
              id: { type: 'string', minLength: 1 },
              type: {
                type: 'string',
                enum: [
                  'heading',
                  'paragraph',
                  'bulletList',
                  'orderedList',
                  'taskList',
                  'table',
                  'callout',
                  'blockquote',
                  'codeBlock',
                  'toc',
                  'image',
                  'pageBreak',
                  'horizontalRule',
                ],
              },
            },
          },
        },
      },
    },
    slug: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      description: 'Optional output filename without extension.',
    },
    targetPath: {
      type: 'string',
      minLength: 1,
      maxLength: 1024,
      description:
        'Optional destination path in docs/ instead of artifacts/{agent}/{run}/.',
    },
    verifyVisual: {
      type: 'boolean',
      default: true,
      description: 'Whether to run LibreOffice/pdftoppm/VLM visual QA.',
    },
  },
};

export const DOC_CREATE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'path',
    'title',
    'sha256',
    'wordCount',
    'sectionsCount',
    'visualStatus',
  ],
  properties: {
    path: { type: 'string', minLength: 1 },
    title: { type: 'string', minLength: 1 },
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    pageCount: { type: 'integer', minimum: 1 },
    wordCount: { type: 'integer', minimum: 0 },
    sectionsCount: { type: 'integer', minimum: 0 },
    visualStatus: {
      type: 'string',
      enum: ['passed', 'skipped', 'warnings'],
    },
    visualIssues: {
      type: 'array',
      items: { type: 'string' },
    },
    artifact: DOC_ARTIFACT_SCHEMA,
  },
};

export const DOC_READ_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 1024,
      description: 'Space path inside inbox/, docs/, or artifacts/.',
    },
    versionId: {
      type: 'string',
      minLength: 1,
      description: 'Optional Space file version identifier.',
    },
  },
};

export const DOC_READ_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'path',
    'sha256',
    'fidelity',
    'warnings',
    'untrusted',
    'meta',
    'blocks',
  ],
  properties: {
    path: { type: 'string', minLength: 1 },
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    fidelity: {
      type: 'string',
      enum: ['lossless', 'imported'],
    },
    warnings: {
      type: 'array',
      items: {
        type: 'string',
        enum: [
          'smartart',
          'floating_shapes',
          'macros',
          'track_changes',
          'comments',
          'unsupported_elements',
        ],
      },
    },
    untrusted: { const: true },
    meta: { type: 'object' },
    page: { type: 'object' },
    headerFooter: { type: 'object' },
    theme: {
      type: 'string',
      enum: ['corporate', 'minimal', 'legal'],
    },
    blocks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'type'],
        properties: {
          id: { type: 'string', minLength: 1 },
          type: { type: 'string' },
        },
      },
    },
  },
};

export const DOC_EDIT_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'expectedSha256', 'ops'],
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 1024,
      description: 'Space path of the target .docx document.',
    },
    expectedSha256: {
      type: 'string',
      pattern: '^[0-9a-f]{64}$',
      description:
        'Optimistic concurrency lock matching the SHA-256 read via doc.read@1.',
    },
    ops: {
      type: 'array',
      minItems: 1,
      maxItems: 200,
      description: 'Atomic applyDocPatch operations to apply sequentially.',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: {
            type: 'string',
            enum: [
              'replace_section',
              'replace_block',
              'insert_after',
              'insert_before',
              'append',
              'delete_block',
              'update_table',
              'set_meta',
              'set_page',
              'set_header_footer',
              'set_theme',
            ],
          },
        },
      },
    },
    verifyVisual: {
      type: 'boolean',
      default: true,
      description: 'Whether to run LibreOffice/pdftoppm/VLM visual QA.',
    },
  },
};

export const DOC_EDIT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'sha256', 'versionId', 'appliedOps', 'visualStatus'],
  properties: {
    path: { type: 'string', minLength: 1 },
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    versionId: { type: 'string', minLength: 1 },
    appliedOps: { type: 'integer', minimum: 1 },
    visualStatus: {
      type: 'string',
      enum: ['passed', 'skipped', 'warnings'],
    },
    visualIssues: {
      type: 'array',
      items: { type: 'string' },
    },
    artifact: DOC_ARTIFACT_SCHEMA,
  },
};

/** All 3 platform-managed structured DOCX tools (`docx-editor`) executed on queue `docs`. */
export const PLATFORM_DOC_TOOLS: readonly PlatformToolSeed[] = [
  {
    name: 'doc.create',
    version: 1,
    queue: 'docs',
    description:
      'Создаёт структурированный документ Word (.docx) из DocBlueprint v1, выполняет проверки и опциональный визуальный QA, сохраняет в Space.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: DOC_CREATE_INPUT_SCHEMA,
    outputSchema: DOC_CREATE_OUTPUT_SCHEMA,
  },
  {
    name: 'doc.read',
    version: 1,
    queue: 'docs',
    description:
      'Читает документ Word (.docx) из Space с соблюдением грантов и возвращает структуру блоков с устойчивыми id, sha256, fidelity, warnings и untrusted: true.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: DOC_READ_INPUT_SCHEMA,
    outputSchema: DOC_READ_OUTPUT_SCHEMA,
  },
  {
    name: 'doc.edit',
    version: 1,
    queue: 'docs',
    description:
      'Точечно редактирует документ Word (.docx) в Space с проверкой expectedSha256, атомарным применением операций applyDocPatch, компиляцией и визуальным QA.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: DOC_EDIT_INPUT_SCHEMA,
    outputSchema: DOC_EDIT_OUTPUT_SCHEMA,
  },
] as const;

export const CONTEXT_SEARCH_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['query'],
  properties: {
    query: {
      type: 'string',
      minLength: 1,
      maxLength: 1000,
      description: 'Search query text or exact document identifier.',
    },
    contextIds: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      description:
        'Optional list of named context IDs to narrow search scope (validated server-side).',
      items: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
      },
    },
    modalities: {
      type: 'array',
      minItems: 1,
      maxItems: 7,
      description:
        'Optional modality filter (text, ocr/vision for images and scanned PDFs, summary for thread digests, table_schema, db_catalog, transcript).',
      items: {
        type: 'string',
        enum: [
          'text',
          'ocr',
          'vision',
          'summary',
          'table_schema',
          'db_catalog',
          'transcript',
        ],
      },
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 20,
      default: 6,
    },
  },
};

export const CONTEXT_SEARCH_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  required: ['hits', 'degraded', 'containsSharedContext', 'untrusted'],
  properties: {
    hits: { type: 'array', items: { type: 'object' } },
    degraded: { type: 'boolean' },
    containsSharedContext: { type: 'boolean' },
    untrusted: { const: true },
  },
};

export const CONTEXT_READ_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['sourceId'],
  properties: {
    sourceId: { type: 'string', minLength: 1, maxLength: 1024 },
    scope: { type: 'string', minLength: 1, maxLength: 256 },
    versionId: { type: 'string', minLength: 1, maxLength: 200 },
    anchor: { type: 'object' },
    expandSiblings: { type: 'boolean', default: true },
    maxChars: { type: 'integer', minimum: 200, maximum: 40000, default: 12000 },
  },
};

export const CONTEXT_READ_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  required: ['sourceId', 'scope', 'title', 'text', 'untrusted'],
  properties: {
    sourceId: { type: 'string' },
    scope: { type: 'string' },
    title: { type: 'string' },
    text: { type: 'string' },
    truncated: { type: 'boolean' },
    containsSharedContext: { type: 'boolean' },
    untrusted: { const: true },
  },
};

export const CONTEXT_LIST_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
  },
};

export const CONTEXT_LIST_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  required: ['items', 'degraded', 'untrusted'],
  properties: {
    items: { type: 'array', items: { type: 'object' } },
    degraded: { type: 'boolean' },
    untrusted: { const: true },
  },
};

export const CONTEXT_SAVE_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    contextId: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description:
        'Existing named context ID when appending members; omit to create a new context.',
    },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description: 'Human-readable name for a newly created named context.',
    },
    description: {
      type: 'string',
      maxLength: 2000,
    },
    members: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['refType', 'refId'],
        properties: {
          refType: {
            type: 'string',
            enum: ['file', 'prefix', 'thread', 'dataset', 'context'],
          },
          refId: { type: 'string', minLength: 1, maxLength: 1024 },
          label: { type: 'string', maxLength: 300 },
        },
      },
    },
  },
};

export const CONTEXT_SAVE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  required: ['contextId', 'created', 'memberCount'],
  properties: {
    contextId: { type: 'string' },
    name: { type: 'string' },
    created: { type: 'boolean' },
    memberCount: { type: 'integer', minimum: 0 },
    members: { type: 'array', items: { type: 'object' } },
  },
};

export const CONTEXT_SHARE_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['contextId', 'mode', 'targetType', 'targetId'],
  properties: {
    contextId: { type: 'string', minLength: 1, maxLength: 200 },
    mode: {
      type: 'string',
      enum: ['live', 'snapshot'],
      description:
        'live shares dynamic updates; snapshot freezes sourceId@versionId at share time.',
    },
    targetType: {
      type: 'string',
      enum: ['space', 'thread', 'conversation', 'user', 'department'],
    },
    targetId: { type: 'string', minLength: 1, maxLength: 300 },
    expiresAt: { type: 'string', format: 'date-time' },
  },
};

export const CONTEXT_SHARE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  required: [
    'shareId',
    'contextId',
    'mode',
    'targetType',
    'targetId',
    'canReshare',
  ],
  properties: {
    shareId: { type: 'string' },
    contextId: { type: 'string' },
    mode: { type: 'string', enum: ['live', 'snapshot'] },
    snapshotId: { type: 'string' },
    targetType: { type: 'string' },
    targetId: { type: 'string' },
    canReshare: { type: 'boolean' },
  },
};

export const CONTEXT_QUERY_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['sourceType'],
  properties: {
    sourceType: {
      type: 'string',
      enum: ['file', 'dataset', 'db'],
      description:
        'file — read-only query on XLSX/CSV/TSV; dataset — query on PG editable dataset; db — search DB catalog schemas (never runs live SQL).',
    },
    path: { type: 'string', minLength: 1, maxLength: 1024 },
    sheet: { type: 'string', minLength: 1, maxLength: 200 },
    datasetId: { type: 'string', minLength: 1, maxLength: 200 },
    connectionId: { type: 'string', minLength: 1, maxLength: 200 },
    query: { type: 'string', maxLength: 1000 },
    sql: { type: 'string', maxLength: 8000 },
    select: {
      type: 'array',
      maxItems: 100,
      items: { type: 'string', minLength: 1, maxLength: 300 },
    },
    filters: {
      type: 'array',
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['column', 'op'],
        properties: {
          column: { type: 'string', minLength: 1, maxLength: 300 },
          op: {
            type: 'string',
            enum: [
              'eq',
              'ne',
              'gt',
              'gte',
              'lt',
              'lte',
              'contains',
              'starts_with',
              'in',
              'is_null',
              'not_null',
            ],
          },
          value: {},
        },
      },
    },
    groupBy: {
      type: 'array',
      maxItems: 20,
      items: { type: 'string', minLength: 1, maxLength: 300 },
    },
    aggregates: {
      type: 'array',
      maxItems: 30,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['fn', 'as'],
        properties: {
          fn: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'] },
          column: { type: 'string', minLength: 1, maxLength: 300 },
          as: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
    },
    orderBy: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['column'],
        properties: {
          column: { type: 'string', minLength: 1, maxLength: 300 },
          direction: { type: 'string', enum: ['asc', 'desc'], default: 'asc' },
        },
      },
    },
    limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
    offset: { type: 'integer', minimum: 0, default: 0 },
    sourceScope: { type: 'string', minLength: 1, maxLength: 200 },
    versionId: { type: 'string', minLength: 1, maxLength: 200 },
  },
};

export const CONTEXT_QUERY_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  required: [
    'sourceType',
    'engine',
    'columns',
    'rows',
    'totalMatched',
    'truncated',
    'containsSharedContext',
    'untrusted',
  ],
  properties: {
    sourceType: { type: 'string', enum: ['file', 'dataset', 'db'] },
    engine: {
      type: 'string',
      enum: ['duckdb', 'in_process', 'pg_dataset', 'db_catalog'],
    },
    sheet: { type: 'string' },
    columns: { type: 'array', items: { type: 'string' } },
    rows: { type: 'array', items: { type: 'object' } },
    totalMatched: { type: 'integer', minimum: 0 },
    truncated: { type: 'boolean' },
    anchor: { type: 'object' },
    dbMatches: { type: 'array', items: { type: 'object' } },
    containsSharedContext: { type: 'boolean' },
    untrusted: { const: true },
  },
};

/** All 6 platform-managed Space context tools (`space-context-stage-1..4`). */
export const PLATFORM_CONTEXT_TOOLS: readonly PlatformToolSeed[] = [
  {
    name: 'context.search',
    version: 1,
    queue: 'space',
    description:
      'Выполняет гибридный (семантический + полнотекстовый) поиск по доступным документам и файлам пространства, отдела и компании; возвращает фрагменты с якорями anchor и пометкой untrusted: true.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: CONTEXT_SEARCH_INPUT_SCHEMA,
    outputSchema: CONTEXT_SEARCH_OUTPUT_SCHEMA,
  },
  {
    name: 'context.read',
    version: 1,
    queue: 'space',
    description:
      'Читает полный фрагмент документа контекста (например, страницу PDF или раздел) по sourceId и якорю anchor с расширением соседних блоков и пометкой untrusted: true.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: CONTEXT_READ_INPUT_SCHEMA,
    outputSchema: CONTEXT_READ_OUTPUT_SCHEMA,
  },
  {
    name: 'context.list',
    version: 1,
    queue: 'space',
    description:
      'Возвращает оглавление доступных файлов и источников контекста текущего пространства со статусами индексации.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: CONTEXT_LIST_INPUT_SCHEMA,
    outputSchema: CONTEXT_LIST_OUTPUT_SCHEMA,
  },
  {
    name: 'context.query',
    version: 1,
    queue: 'docs',
    description:
      'Выполняет read-only табличный запрос (фильтры, группировки, агрегации, безопасный SELECT) по Excel/CSV/TSV файлу или датасету пространства, либо ищет таблицы и колонки в семантическом каталоге подключённых БД без выполнения живого SQL; всегда возвращает untrusted: true.',
    riskClass: 'read',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: CONTEXT_QUERY_INPUT_SCHEMA,
    outputSchema: CONTEXT_QUERY_OUTPUT_SCHEMA,
  },
  {
    name: 'context.save',
    version: 1,
    queue: 'space',
    description:
      'Создаёт именованный контекст (подборку документов и тредов) в текущем пространстве или добавляет источники в существующий контекст по contextId с подтверждением пользователя.',
    riskClass: 'write',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: CONTEXT_SAVE_INPUT_SCHEMA,
    outputSchema: CONTEXT_SAVE_OUTPUT_SCHEMA,
  },
  {
    name: 'context.share',
    version: 1,
    queue: 'space',
    description:
      'Передаёт именованный контекст в другой чат, тред или пространство в режиме live или snapshot; всегда требует явного подтверждения пользователя.',
    riskClass: 'write',
    systemOnly: false,
    autoAttach: 'client-facing',
    managedByPlatform: true,
    inputSchema: CONTEXT_SHARE_INPUT_SCHEMA,
    outputSchema: CONTEXT_SHARE_OUTPUT_SCHEMA,
  },
] as const;

/** All platform-managed built-in tools (8 `page.*@1` + 3 `doc.*@1` + 6 `context.*@1`). */
export const PLATFORM_TOOLS: readonly PlatformToolSeed[] = [
  ...PLATFORM_PAGE_TOOLS,
  ...PLATFORM_DOC_TOOLS,
  ...PLATFORM_CONTEXT_TOOLS,
] as const;

/** Known client-facing auto-attached platform tool keys (`page.create@1` + `doc.*@1` + `context.*@1`). */
export const PLATFORM_CLIENT_FACING_TOOL_KEYS = [
  PAGE_CREATE_TOOL_KEY,
  ...PLATFORM_DOC_TOOL_KEYS,
  ...PLATFORM_CONTEXT_TOOL_KEYS,
] as const;

export const PLATFORM_CLIENT_FACING_TOOL_KEY_SET: ReadonlySet<string> =
  new Set<string>(PLATFORM_CLIENT_FACING_TOOL_KEYS);
