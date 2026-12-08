import { promises as fs } from 'node:fs';
import { join } from 'node:path';

/** Документ конфигурации MCP Toolbox (`kind: source | tool | toolset …`). */
export type ToolboxDoc = Record<string, unknown> & {
  kind?: string;
  name?: string;
};

export interface ToolboxFile {
  file: string;
  header: string;
  docs: ToolboxDoc[];
}

/**
 * Файл папки toolbox в формате cortex: комментарии в начале, затем документы JSON через `---`
 * (JSON — это YAML, toolbox читает его как обычно). Файл в другом формате — `null`: его cortex не правит.
 */
export function parseToolboxFile(
  file: string,
  raw: string,
): ToolboxFile | null {
  const lines = raw.split('\n');
  let i = 0;
  while (i < lines.length && (lines[i].startsWith('#') || !lines[i].trim()))
    i++;
  const header = lines.slice(0, i).join('\n').trim();
  const body = lines.slice(i).join('\n').trim();
  if (!body) return { file, header, docs: [] };
  const docs: ToolboxDoc[] = [];
  for (const part of body.split(/\n---\n/)) {
    const text = part
      .split('\n')
      .filter((l) => !l.startsWith('#'))
      .join('\n')
      .trim();
    if (!text) continue;
    try {
      const d = JSON.parse(text) as unknown;
      if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
      docs.push(d as ToolboxDoc);
    } catch {
      return null;
    }
  }
  return { file, header, docs };
}

export function renderToolboxFile(f: ToolboxFile): string {
  return (
    (f.header ? `${f.header}\n` : '') +
    f.docs.map((d) => JSON.stringify(d, null, 2)).join('\n---\n') +
    '\n'
  );
}

/** Все разбираемые файлы папки toolbox. */
export async function readToolboxDir(dir: string): Promise<ToolboxFile[]> {
  const names = (await fs.readdir(dir).catch(() => [] as string[]))
    .filter((n) => /\.ya?ml$/.test(n))
    .sort();
  const out: ToolboxFile[] = [];
  for (const n of names) {
    const raw = await fs.readFile(join(dir, n), 'utf8').catch(() => null);
    if (raw === null) continue;
    const f = parseToolboxFile(n, raw);
    if (f) out.push(f);
  }
  return out;
}

/** Где лежит набор подключения и какие источники он использует. */
export function locateToolset(
  files: ToolboxFile[],
  toolset: string,
): { file: ToolboxFile; sources: ToolboxDoc[] } | null {
  for (const f of files) {
    const set = f.docs.find((d) => d.kind === 'toolset' && d.name === toolset);
    if (!set) continue;
    const tools = new Set(
      Array.isArray(set.tools) ? (set.tools as unknown[]).map(String) : [],
    );
    const names = new Set(
      f.docs
        .filter((d) => d.kind === 'tool' && tools.has(String(d.name)))
        .map((d) => String(d.source)),
    );
    const sources = f.docs.filter(
      (d) => d.kind === 'source' && names.has(String(d.name)),
    );
    return { file: f, sources };
  }
  return null;
}

/** `${ИМЯ}` или `${ИМЯ:значение}` — значение подставит toolbox из своего окружения. */
export const envRef = (v: unknown): string | null => {
  const m =
    typeof v === 'string' ? /^\$\{([A-Z0-9_]+)(?::[^}]*)?\}$/.exec(v) : null;
  return m ? m[1] : null;
};
