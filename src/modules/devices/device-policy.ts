/** Политика устройства — как её ждёт десктоп-клиент. */
export interface DevicePolicy {
  allowRoots: boolean;
  allowWrite: boolean;
  uploadFileTypes: string[];
}

/**
 * Политика для нескольких ролей (задача 10.3): булевы — «хотя бы одна роль разрешает»,
 * типы файлов — объединение; `*` поглощает остальные.
 */
export function mergeDevicePolicy(
  roles: readonly Partial<DevicePolicy>[],
): DevicePolicy {
  const types = new Set<string>();
  for (const r of roles)
    for (const t of r.uploadFileTypes ?? []) types.add(t.toLowerCase());
  return {
    allowRoots: roles.some((r) => r.allowRoots === true),
    allowWrite: roles.some((r) => r.allowWrite === true),
    uploadFileTypes: types.has('*') ? ['*'] : [...types].sort(),
  };
}

const EXT = /^(\*|[a-z0-9]{1,20})$/;

/** Нормализовать список типов: без точки, нижний регистр, без повторов; `undefined` — неверное значение. */
export function normalizeFileTypes(
  list: readonly string[],
): string[] | undefined {
  const out = new Set<string>();
  for (const raw of list) {
    const t = raw.trim().toLowerCase().replace(/^\./, '');
    if (!EXT.test(t)) return undefined;
    out.add(t);
  }
  return out.has('*') ? ['*'] : [...out].sort();
}
