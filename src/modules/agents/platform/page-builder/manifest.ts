import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PAGE_BUILDER_AGENT_ID,
  PAGE_SYSTEM_TOOL_KEYS,
} from '@megabrain/contracts/cortex';

export interface PageBuilderSkillDescriptor {
  readonly name: string;
  readonly description: string;
  readonly file: string;
}

export interface PageBuilderBundle {
  readonly id: typeof PAGE_BUILDER_AGENT_ID;
  readonly release: string;
  readonly title: string;
  readonly description: string;
  readonly instructions: string;
  readonly skills: readonly {
    readonly name: string;
    readonly description: string;
    readonly text: string;
  }[];
  readonly tools: readonly {
    readonly ref: string;
    readonly approval: 'never';
  }[];
  readonly capabilities: {
    readonly canCreateWatch: false;
    readonly canRunAgents: readonly [];
  };
  readonly limits: {
    readonly maxSteps: number;
    readonly maxTokens: number;
    readonly timeout: string;
  };
}

export const PAGE_BUILDER_RELEASE = '1.0.0';
export const PAGE_BUILDER_TITLE = 'Конструктор страниц';
export const PAGE_BUILDER_DESCRIPTION =
  'Системный агент платформы для генерации, интерактивной и визуальной проверки автономных однофайловых HTML-страниц (отчётов, презентаций, аналитических дашбордов, диаграмм, дорожных карт, матриц сравнения и спецификаций).';

/** Exactly the 7 systemOnly `page.*@1` tools (never `space.read@1` or `space.save_artifact@1`). */
export const PAGE_BUILDER_TOOLS = PAGE_SYSTEM_TOOL_KEYS.map((key) => ({
  ref: `registry:${key}`,
  approval: 'never' as const,
}));

export const PAGE_BUILDER_CAPABILITIES = {
  canCreateWatch: false as const,
  canRunAgents: [] as const,
};

export const PAGE_BUILDER_LIMITS = {
  maxSteps: 80,
  maxTokens: 4_000_000,
  timeout: '15m',
} as const;

export const PAGE_BUILDER_SKILL_DESCRIPTORS: readonly PageBuilderSkillDescriptor[] =
  [
    {
      name: 'page-report',
      description:
        'Исследовательские отчёты, обзоры, статус-репорты, постмортемы инцидентов, технические разборы и аналитические записки с оглавлением, диаграммами и списком источников.',
      file: 'skills/page-report.md',
    },
    {
      name: 'page-presentation',
      description:
        'Интерактивные HTML-презентации и слайд-деки 16:9 с клавиатурной навигацией, режимом заметок спикера и постраничной печатью.',
      file: 'skills/page-presentation.md',
    },
    {
      name: 'page-analytics',
      description:
        'Аналитические дашборды и исследователи данных (CSV, JSON, логи, метрики) с KPI-карточками, живыми фильтрами, графиками ECharts SVG и сортируемыми таблицами.',
      file: 'skills/page-analytics.md',
    },
    {
      name: 'page-diagrams',
      description:
        'Архитектурные схемы, карты микросервисов, топологии развёртывания, блок-схемы, sequence-диаграммы, конечные автоматы и графы зависимостей на inline SVG.',
      file: 'skills/page-diagrams.md',
    },
    {
      name: 'page-timeline',
      description:
        'Дорожные карты, хронологии проектов и релизов, спринт-планы, диаграммы Ганта и таймлайны инцидентов с дорожками, вехами, статусами и маркером «Сегодня».',
      file: 'skills/page-timeline.md',
    },
    {
      name: 'page-comparison',
      description:
        'Взвешенные матрицы сравнения named-вариантов (вендоров, библиотек, архитектур) с локальной регулировкой весов критериев, жёсткими требованиями и живым пересчётом вердикта.',
      file: 'skills/page-comparison.md',
    },
    {
      name: 'page-spec',
      description:
        'Технические спецификации, RFC, проектные предложения, исследование альтернатив и пошаговые планы реализации с оглавлением, схемами и открытыми вопросами.',
      file: 'skills/page-spec.md',
    },
  ] as const;

function resolveBundleDir(): string {
  if (existsSync(join(__dirname, 'instructions.md'))) return __dirname;
  const srcFallback = join(
    process.cwd(),
    'src/modules/agents/platform/page-builder',
  );
  if (existsSync(join(srcFallback, 'instructions.md'))) return srcFallback;
  return __dirname;
}

export function loadPageBuilderBundle(): PageBuilderBundle {
  const dir = resolveBundleDir();
  const instructions = readFileSync(join(dir, 'instructions.md'), 'utf8');
  const skills = PAGE_BUILDER_SKILL_DESCRIPTORS.map((d) => ({
    name: d.name,
    description: d.description,
    text: readFileSync(join(dir, d.file), 'utf8'),
  }));
  return {
    id: PAGE_BUILDER_AGENT_ID,
    release: PAGE_BUILDER_RELEASE,
    title: PAGE_BUILDER_TITLE,
    description: PAGE_BUILDER_DESCRIPTION,
    instructions,
    skills,
    tools: PAGE_BUILDER_TOOLS,
    capabilities: PAGE_BUILDER_CAPABILITIES,
    limits: { ...PAGE_BUILDER_LIMITS },
  };
}

/** Canonical SHA-256 hash over manifest + instructions + sorted 7 skills + release version. */
export function computePlatformBundleSha256(bundle: PageBuilderBundle): string {
  const canonical = {
    id: bundle.id,
    release: bundle.release,
    title: bundle.title,
    description: bundle.description,
    tools: [...bundle.tools].sort((a, b) => a.ref.localeCompare(b.ref)),
    capabilities: bundle.capabilities,
    limits: bundle.limits,
    instructions: bundle.instructions,
    skills: [...bundle.skills]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((s) => ({
        name: s.name,
        description: s.description,
        text: s.text,
      })),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
