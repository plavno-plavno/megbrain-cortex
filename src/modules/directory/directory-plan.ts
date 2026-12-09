import { isUnder, normalizeDn, parseDn } from './ldap';

/**
 * План синхронизации (active-directory-sync, задача 2.2; design, решение 4): чистая функция «снимок каталога +
 * текущее состояние → действия». Без базы и LDAP — её проверяют юнит-тесты; применяет план DirectorySyncService.
 */

/** Учётная запись из каталога, уже нормализованная клиентом. */
export interface DirUser {
  guid: string;
  dn: string;
  mail: string | null;
  upn: string | null;
  sam: string | null;
  firstName: string | null;
  lastName: string | null;
  displayName: string | null;
  disabled: boolean;
  /** Значение атрибута департамента (для источника «атрибут»). */
  department: string | null;
}

/** Подразделение (OU) из каталога. */
export interface DirOu {
  guid: string;
  dn: string;
  name: string;
}

export interface DirectorySnapshot {
  users: DirUser[];
  ous: DirOu[];
}

export interface PlanOptions {
  source: 'ou' | 'attribute';
  /** Корень поиска (`baseDn`). */
  baseDn: string;
  /** Подразделения поиска: если заданы, каждое — корневой департамент. */
  searchOus: string[];
  disableThreshold: number;
  /** Подтверждённый запуск: порог доли отключений не проверяется (пустой каталог — всегда стоп). */
  confirmed: boolean;
}

/** Департамент каталога, уже существующий в cortex. */
export interface KnownDepartment {
  id: number;
  externalId: string;
  name: string;
  parentId: number | null;
  archived: boolean;
}

/** Пользователь cortex: из каталога или кандидат на привязку по e-mail. */
export interface KnownUser {
  id: number;
  email: string;
  directoryId: string | null;
  directorySource: string | null;
  active: boolean;
  disabledByDirectory: boolean;
  firstName: string | null;
  lastName: string | null;
  departmentId: number | null;
  directoryDn: string | null;
  directoryLogins: string[];
}

/** Ссылка на департамент: существующий (`id`) или создаваемый в этом запуске (`key` = externalId). */
export type DeptRef = { id: number } | { key: string } | null;

export interface PlannedDepartment {
  key: string;
  name: string;
  parent: DeptRef;
  /** Глубина от корня — создавать родителей раньше детей. */
  depth: number;
}

export interface UserFields {
  email: string;
  firstName: string | null;
  lastName: string | null;
  directoryId: string;
  directoryDn: string;
  directoryLogins: string[];
  department: DeptRef;
}

export interface SyncPlan {
  departments: {
    create: PlannedDepartment[];
    update: { id: number; name: string; parent: DeptRef; depth: number }[];
    archive: { id: number; name: string }[];
    restore: { id: number; name: string; parent: DeptRef; depth: number }[];
  };
  users: {
    create: (UserFields & { disabled: boolean })[];
    link: (UserFields & { id: number })[];
    update: (UserFields & { id: number; moved: boolean })[];
    disable: { id: number; email: string; reason: 'disabled' | 'missing' }[];
    enable: { id: number; email: string }[];
  };
  errors: { dn: string; code: string; message: string }[];
  counts: { found: number; withoutDepartment: number };
  /** Остановка без изменений: пустой каталог или слишком много отключений. */
  abort: {
    reason: 'directory_empty' | 'directory_mass_disable';
    detail: string;
  } | null;
}

const lower = (s: string | null) => (s ? s.trim().toLowerCase() : null);

/** Логины для входа: UPN и sAMAccountName в нижнем регистре, без повторов. */
export function loginsOf(u: DirUser): string[] {
  return [
    ...new Set([lower(u.upn), lower(u.sam)].filter((x): x is string => !!x)),
  ].sort();
}

/** E-mail учётной записи: `mail`, иначе `userPrincipalName`. */
export function emailOf(u: DirUser): string | null {
  return lower(u.mail) ?? lower(u.upn);
}

function nameOf(u: DirUser): {
  firstName: string | null;
  lastName: string | null;
} {
  if (u.firstName || u.lastName)
    return { firstName: u.firstName, lastName: u.lastName };
  return { firstName: u.displayName ?? u.sam ?? null, lastName: null };
}

interface DesiredDepartment {
  key: string;
  name: string;
  parentKey: string | null;
  depth: number;
}

/**
 * Желаемые департаменты и департамент каждого пользователя. Источник «подразделения»: путь OU от корня до
 * учётной записи; контейнеры (`CN=Users`) — не департаменты. Источник «атрибут»: значение — корневой департамент.
 */
function desiredDepartments(
  snap: DirectorySnapshot,
  opts: PlanOptions,
): {
  departments: Map<string, DesiredDepartment>;
  userDept: Map<string, string | null>;
} {
  const departments = new Map<string, DesiredDepartment>();
  const userDept = new Map<string, string | null>();
  if (opts.source === 'attribute') {
    for (const u of snap.users) {
      const v = u.department?.trim();
      if (!v) {
        userDept.set(u.guid, null);
        continue;
      }
      const key = `attr:${v.toLowerCase()}`;
      if (!departments.has(key))
        departments.set(key, { key, name: v, parentKey: null, depth: 0 });
      userDept.set(u.guid, key);
    }
    return { departments, userDept };
  }
  const ous = new Map(snap.ous.map((o) => [normalizeDn(o.dn), o]));
  const roots = opts.searchOus.length
    ? opts.searchOus.map((d) => normalizeDn(d))
    : [normalizeDn(opts.baseDn)];
  const rootIsDept = opts.searchOus.length > 0;
  /** Путь OU от корня до `dn` (включительно, если `dn` — OU), или null, если `dn` вне корней. */
  const pathOf = (dn: string): DirOu[] | null => {
    const root = roots
      .filter((r) => isUnder(dn, r))
      .sort((a, b) => b.length - a.length)[0];
    if (root === undefined) return null;
    const rdns = parseDn(dn);
    const path: DirOu[] = [];
    for (let i = 0; i < rdns.length; i++) {
      const at = normalizeDn(rdns.slice(i));
      if (!isUnder(at, root)) break;
      if (at === root && !rootIsDept) break;
      const ou = ous.get(at);
      if (!ou) {
        // Контейнер (CN=…) между OU: департаментом становится только непрерывная цепочка OU от корня.
        path.length = 0;
        continue;
      }
      path.push(ou);
      if (at === root) break;
    }
    return path.reverse();
  };
  for (const u of snap.users) {
    const path = pathOf(normalizeDn(parseDn(u.dn).slice(1)));
    if (!path || !path.length) {
      userDept.set(u.guid, null);
      continue;
    }
    path.forEach((ou, depth) => {
      if (!departments.has(ou.guid))
        departments.set(ou.guid, {
          key: ou.guid,
          name: ou.name,
          parentKey: depth ? path[depth - 1].guid : null,
          depth,
        });
    });
    userDept.set(u.guid, path[path.length - 1].guid);
  }
  return { departments, userDept };
}

export function planSync(
  snap: DirectorySnapshot,
  opts: PlanOptions,
  known: { departments: KnownDepartment[]; users: KnownUser[] },
): SyncPlan {
  const plan: SyncPlan = {
    departments: { create: [], update: [], archive: [], restore: [] },
    users: { create: [], link: [], update: [], disable: [], enable: [] },
    errors: [],
    counts: { found: snap.users.length, withoutDepartment: 0 },
    abort: null,
  };
  if (!snap.users.length) {
    plan.abort = {
      reason: 'directory_empty',
      detail: 'the directory returned no users',
    };
    return plan;
  }

  // Департаменты.
  const { departments, userDept } = desiredDepartments(snap, opts);
  const knownDept = new Map(known.departments.map((d) => [d.externalId, d]));
  const ref = (key: string | null): DeptRef => {
    if (key === null) return null;
    const k = knownDept.get(key);
    return k ? { id: k.id } : { key };
  };
  for (const d of departments.values()) {
    const k = knownDept.get(d.key);
    const parent = ref(d.parentKey);
    if (!k) {
      plan.departments.create.push({
        key: d.key,
        name: d.name,
        parent,
        depth: d.depth,
      });
      continue;
    }
    const parentId = parent && 'id' in parent ? parent.id : null;
    const sameParent =
      parent === null
        ? k.parentId === null
        : 'id' in parent && k.parentId === parentId;
    if (k.archived)
      plan.departments.restore.push({
        id: k.id,
        name: d.name,
        parent,
        depth: d.depth,
      });
    else if (k.name !== d.name || !sameParent)
      plan.departments.update.push({
        id: k.id,
        name: d.name,
        parent,
        depth: d.depth,
      });
  }
  for (const k of known.departments)
    if (!k.archived && !departments.has(k.externalId))
      plan.departments.archive.push({ id: k.id, name: k.name });
  plan.departments.create.sort((a, b) => a.depth - b.depth);
  plan.departments.restore.sort((a, b) => a.depth - b.depth);
  plan.departments.update.sort((a, b) => a.depth - b.depth);

  // Пользователи.
  const byGuid = new Map(
    known.users.filter((u) => u.directoryId).map((u) => [u.directoryId!, u]),
  );
  const byEmail = new Map(known.users.map((u) => [u.email.toLowerCase(), u]));
  const seenEmail = new Set<string>();
  const seenGuid = new Set<string>();
  for (const du of snap.users) {
    const email = emailOf(du);
    if (!email) {
      plan.errors.push({
        dn: du.dn,
        code: 'no_email',
        message: 'neither mail nor userPrincipalName is set',
      });
      continue;
    }
    if (seenEmail.has(email)) {
      plan.errors.push({
        dn: du.dn,
        code: 'duplicate_email',
        message: `${email} is used by another account`,
      });
      continue;
    }
    seenEmail.add(email);
    seenGuid.add(du.guid);
    const deptKey = userDept.get(du.guid) ?? null;
    if (deptKey === null) plan.counts.withoutDepartment++;
    const fields: UserFields = {
      email,
      ...nameOf(du),
      directoryId: du.guid,
      directoryDn: du.dn,
      directoryLogins: loginsOf(du),
      department: ref(deptKey),
    };
    const existing = byGuid.get(du.guid);
    if (existing) {
      const holder = byEmail.get(email);
      if (holder && holder.id !== existing.id) {
        plan.errors.push({
          dn: du.dn,
          code: 'email_taken',
          message: `${email} belongs to another user`,
        });
        continue;
      }
      const deptId =
        fields.department && 'id' in fields.department
          ? fields.department.id
          : null;
      const moved =
        fields.department === null
          ? existing.departmentId !== null
          : !('id' in fields.department) || existing.departmentId !== deptId;
      const changed =
        moved ||
        existing.email !== email ||
        existing.firstName !== fields.firstName ||
        existing.lastName !== fields.lastName ||
        existing.directoryDn !== du.dn ||
        existing.directoryLogins.join(',') !== fields.directoryLogins.join(',');
      if (changed)
        plan.users.update.push({ ...fields, id: existing.id, moved });
      if (du.disabled && existing.active)
        plan.users.disable.push({ id: existing.id, email, reason: 'disabled' });
      if (!du.disabled && !existing.active && existing.disabledByDirectory)
        plan.users.enable.push({ id: existing.id, email });
      continue;
    }
    const holder = byEmail.get(email);
    if (holder) {
      if (holder.directoryId) {
        plan.errors.push({
          dn: du.dn,
          code: 'email_taken',
          message: `${email} belongs to another directory account`,
        });
        continue;
      }
      plan.users.link.push({ ...fields, id: holder.id });
      if (du.disabled && holder.active)
        plan.users.disable.push({ id: holder.id, email, reason: 'disabled' });
      continue;
    }
    plan.users.create.push({ ...fields, disabled: du.disabled });
  }
  for (const u of known.users)
    if (
      u.directorySource === 'ad' &&
      u.directoryId &&
      !seenGuid.has(u.directoryId) &&
      u.active
    )
      plan.users.disable.push({ id: u.id, email: u.email, reason: 'missing' });

  // Защита от массовых отключений: доля от активных пользователей каталога.
  const activeFromDirectory = known.users.filter(
    (u) => u.directorySource === 'ad' && u.active,
  ).length;
  const share = activeFromDirectory
    ? plan.users.disable.length / activeFromDirectory
    : 0;
  if (
    !opts.confirmed &&
    plan.users.disable.length &&
    share > opts.disableThreshold
  )
    plan.abort = {
      reason: 'directory_mass_disable',
      detail: `${plan.users.disable.length} of ${activeFromDirectory} directory users would be disabled`,
    };
  return plan;
}

/** Пустой ли план: повторный запуск без изменений в каталоге ничего не меняет. */
export function isEmptyPlan(p: SyncPlan): boolean {
  const d = p.departments;
  const u = p.users;
  return ![
    d.create,
    d.update,
    d.archive,
    d.restore,
    u.create,
    u.link,
    u.update,
    u.disable,
    u.enable,
  ].some((x) => x.length);
}
