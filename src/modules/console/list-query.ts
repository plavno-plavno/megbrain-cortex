import { BadRequestException } from '@nestjs/common';

/** Unified list response shape for the admin API (admin-console, task 11.4). */
export interface Page<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

export interface ListQuery {
  q?: string;
  page?: string;
  limit?: string;
  /** Sort field; `-field` sorts descending. */
  sort?: string;
  [filter: string]: string | undefined;
}

/**
 * Search by `q` (case-insensitive across `search` fields), exact `filters`, sorting from `sortable`,
 * and pagination (default 50, max 200). Volumes are small in phase 1, so filtering runs in memory.
 */
export function paginate<T extends object>(
  rows: T[],
  query: ListQuery,
  opts: {
    search: (row: T) => (string | null | undefined)[];
    filters?: Record<string, (row: T, value: string) => boolean>;
    sortable: Record<string, (row: T) => string | number | null>;
    defaultSort: string;
  },
): Page<T> {
  const page = Math.max(1, Number(query.page ?? 1) || 1);
  const limit = Math.min(200, Math.max(1, Number(query.limit ?? 50) || 50));
  let out = rows;
  const q = query.q?.trim().toLowerCase();
  if (q)
    out = out.filter((r) =>
      opts.search(r).some((v) => v?.toLowerCase().includes(q)),
    );
  for (const [name, test] of Object.entries(opts.filters ?? {})) {
    const v = query[name];
    if (v !== undefined && v !== '') out = out.filter((r) => test(r, v));
  }
  const sort = query.sort || opts.defaultSort;
  const desc = sort.startsWith('-');
  const key = opts.sortable[desc ? sort.slice(1) : sort];
  if (!key)
    throw new BadRequestException({
      code: 'invalid_sort',
      message: `sort by one of: ${Object.keys(opts.sortable).join(', ')}`,
    });
  out = [...out].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    const c = x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
    return desc ? -c : c;
  });
  return {
    data: out.slice((page - 1) * limit, page * limit),
    total: out.length,
    page,
    limit,
  };
}
