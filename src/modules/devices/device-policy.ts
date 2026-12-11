/** Device policy — in the format expected by the desktop client. */
export interface DevicePolicy {
  allowRoots: boolean;
  allowWrite: boolean;
  uploadFileTypes: string[];
}

/**
 * Policy across multiple roles (task 10.3): booleans use "at least one role allows",
 * file types use union; `*` subsumes all others.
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

/** Normalize type list: strip leading dot, lowercase, deduplicate; `undefined` indicates an invalid value. */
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
