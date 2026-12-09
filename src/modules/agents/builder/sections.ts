/**
 * Разделы конструктора для ошибок проверки (design agent-builder, решение 5), упоминания инструментов
 * в инструкциях и предложение идентификатора агента из названия.
 */
export type BuilderSection =
  | 'basics'
  | 'instructions'
  | 'model'
  | 'tools'
  | 'limits'
  | 'access'
  | 'starters';

export function sectionOf(path: string): BuilderSection {
  const head = path.split(/[.[]/)[0];
  switch (head) {
    case 'tools':
    case 'capabilities':
      return 'tools';
    case 'limits':
      return 'limits';
    case 'model':
      return 'model';
    case 'instructions':
    case 'skills':
      return 'instructions';
    case 'access':
      return 'access';
    case 'starters':
      return 'starters';
    default:
      return 'basics';
  }
}

/** `/имя` в начале строки или после пробела, скобки, кавычки (концепт конструктора 5.3). */
const MENTION = /(?<=^|[\s(«"])\/([a-z0-9][a-z0-9._-]*[a-z0-9])/g;

export function mentions(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(MENTION)) out.add(m[1]);
  return [...out];
}

/** Короткое имя инструмента для упоминаний: `payments.apply` из `mcp:invoices/payments.apply`, `doc.parse` из `doc.parse@2`. */
export const shortToolName = (key: string) =>
  key.startsWith('mcp:')
    ? key.slice(key.indexOf('/') + 1)
    : key.replace(/^registry:/, '').replace(/@\d+$/, '');

const TRANSLIT: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
  '№': '',
};

/**
 * Идентификатор агента из названия: транслитерация, латиница в нижнем регистре, слова через «-»,
 * не длиннее 60 символов, формат `AgentSpec.id`. Пустое название — `agent`.
 */
export function suggestAgentId(title: string): string {
  const latin = [...title.toLowerCase()].map((c) => TRANSLIT[c] ?? c).join('');
  const id = latin
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return id || 'agent';
}

export const AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/;
