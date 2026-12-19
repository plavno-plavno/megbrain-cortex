import {
  computeWeightedTokenUnits,
  type QuotaExceededDetail,
  type QuotaScope,
  type QuotaTokenBudget,
  type QuotaWeights,
  type QuotaWindowKind,
  type QuotaWindowState,
} from '@megabrain/contracts/cortex';

export const MAX_QUOTA_UNITS = 1_000_000_000_000;

export interface ActiveWindowSnapshot {
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly usedUnits: number;
  readonly bonusUnits: number;
}

export interface WindowBounds {
  readonly windowStart: Date;
  readonly windowEnd: Date;
}

export interface QuotaCandidate {
  readonly scope: QuotaScope;
  readonly scopeId: number;
  readonly window: QuotaWindowKind;
  readonly state: QuotaWindowState;
  readonly departmentName?: string;
}

export interface QuotaCheckVerdict {
  readonly exhausted: boolean;
  readonly exceeded?: QuotaExceededDetail;
  readonly budget?: QuotaTokenBudget;
}

export interface WindowLockKey {
  readonly scopeType: QuotaScope;
  readonly scopeId: number;
  readonly windowKind: QuotaWindowKind;
}

/**
 * Deterministic weighted token units calculation:
 * `ceil((max(0, input - cachedInput) * inputWeight + cachedInput * cachedInputWeight + output * outputWeight) * modelMultiplier)`.
 */
export function computeWeightedUnits(
  usage: {
    readonly inputTokens: number;
    readonly cachedInputTokens?: number;
    readonly outputTokens: number;
  },
  weights: QuotaWeights,
): number {
  return computeWeightedTokenUnits(usage, weights);
}

export const MAX_TZ_CACHE = 128;
const tzFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getTimezoneFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = tzFormatterCache.get(timezone);
  if (cached) return cached;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  });
  if (tzFormatterCache.size >= MAX_TZ_CACHE) {
    const oldest = tzFormatterCache.keys().next().value;
    if (oldest !== undefined) tzFormatterCache.delete(oldest);
  }
  tzFormatterCache.set(timezone, fmt);
  return fmt;
}

/** Test-only helpers to inspect/reset the timezone formatter cache. */
export function clearTimezoneFormatterCache(): void {
  tzFormatterCache.clear();
}

export function getTimezoneFormatterCacheSize(): number {
  return tzFormatterCache.size;
}

/** Validates an IANA timezone string via cached `Intl.DateTimeFormat`. */
export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    getTimezoneFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** Computes lazy N-hour session window bounds starting at `now`. */
export function resolveSessionWindowBounds(
  now: Date,
  sessionWindowHours: number,
): WindowBounds {
  const startMs = now.getTime();
  return {
    windowStart: new Date(startMs),
    windowEnd: new Date(startMs + sessionWindowHours * 3_600_000),
  };
}

const WEEKDAY_TO_ISO: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  isoWeekday: number;
}

function getLocalParts(date: Date, timezone: string): LocalParts {
  const fmt = getTimezoneFormatter(timezone);
  const parts = fmt.formatToParts(date);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? '0';
  const hourRaw = Number.parseInt(get('hour'), 10);
  return {
    year: Number.parseInt(get('year'), 10),
    month: Number.parseInt(get('month'), 10),
    day: Number.parseInt(get('day'), 10),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: Number.parseInt(get('minute'), 10),
    second: Number.parseInt(get('second'), 10),
    isoWeekday: WEEKDAY_TO_ISO[get('weekday')] ?? 1,
  };
}

function localAsUtcMs(p: LocalParts): number {
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * Converts a local wall-clock `(year, month, day, hour:00:00)` in `timezone` into a UTC `Date`,
 * handling both fall-back (ambiguous hour -> picks first occurrence) and spring-forward (gap -> next valid instant).
 */
function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  timezone: string,
): Date {
  // Normalize calendar date overflow/underflow (e.g., day <= 0 or day > daysInMonth)
  const norm = new Date(Date.UTC(year, month - 1, day, hour, 0, 0));
  const targetY = norm.getUTCFullYear();
  const targetM = norm.getUTCMonth() + 1;
  const targetD = norm.getUTCDate();
  const targetMs = Date.UTC(targetY, targetM - 1, targetD, hour, 0, 0);

  const offsetAt = (utcMs: number): number =>
    localAsUtcMs(getLocalParts(new Date(utcMs), timezone)) - utcMs;

  const t1 = targetMs - offsetAt(targetMs);
  const t2 = targetMs - offsetAt(t1);

  const p1 = getLocalParts(new Date(t1), timezone);
  const p2 = getLocalParts(new Date(t2), timezone);
  const matches = (p: LocalParts) =>
    p.year === targetY &&
    p.month === targetM &&
    p.day === targetD &&
    p.hour === hour &&
    p.minute === 0;

  if (matches(p1) && matches(p2)) {
    return new Date(Math.min(t1, t2));
  }
  if (matches(p2)) return new Date(t2);
  if (matches(p1)) return new Date(t1);
  // Spring-forward gap: target wall-clock hour does not exist; `t2` lands on the first valid local instant after the jump.
  return new Date(t2);
}

/**
 * Computes `[windowStart, windowEnd)` for the active calendar week containing `now`,
 * resetting on ISO `weeklyResetDay` (`1`=Mon..`7`=Sun) at `weeklyResetHour` (`0..23`) in IANA `timezone` (DST-safe).
 */
export function resolveWeeklyWindow(
  now: Date,
  weeklyResetDay: number,
  weeklyResetHour: number,
  timezone: string,
): WindowBounds {
  const p = getLocalParts(now, timezone);
  const daysBack = (p.isoWeekday - weeklyResetDay + 7) % 7;

  let startCal = new Date(Date.UTC(p.year, p.month - 1, p.day - daysBack));
  let start = zonedWallClockToUtc(
    startCal.getUTCFullYear(),
    startCal.getUTCMonth() + 1,
    startCal.getUTCDate(),
    weeklyResetHour,
    timezone,
  );

  if (now.getTime() < start.getTime()) {
    startCal = new Date(Date.UTC(p.year, p.month - 1, p.day - daysBack - 7));
    start = zonedWallClockToUtc(
      startCal.getUTCFullYear(),
      startCal.getUTCMonth() + 1,
      startCal.getUTCDate(),
      weeklyResetHour,
      timezone,
    );
  }

  const endCal = new Date(
    Date.UTC(
      startCal.getUTCFullYear(),
      startCal.getUTCMonth(),
      startCal.getUTCDate() + 7,
    ),
  );
  const end = zonedWallClockToUtc(
    endCal.getUTCFullYear(),
    endCal.getUTCMonth() + 1,
    endCal.getUTCDate(),
    weeklyResetHour,
    timezone,
  );

  return { windowStart: start, windowEnd: end };
}

/** Computes the user-facing & enforcement state of a single window bucket. */
export function evaluateWindowState(
  window: QuotaWindowKind,
  limit: number | null,
  activeRow: ActiveWindowSnapshot | undefined,
  now: Date,
  weeklyBounds: WindowBounds,
): QuotaWindowState {
  const isActive =
    activeRow !== undefined && now.getTime() < activeRow.windowEnd.getTime();
  const used = isActive ? Math.max(0, activeRow.usedUnits) : 0;
  const bonus = isActive ? Math.max(0, activeRow.bonusUnits) : 0;
  const effectiveLimit = limit === null ? null : Math.max(0, limit) + bonus;
  const remaining =
    effectiveLimit === null ? null : Math.max(0, effectiveLimit - used);
  const percent =
    effectiveLimit === null
      ? null
      : effectiveLimit === 0
        ? 100
        : Math.min(100, Math.round((used / effectiveLimit) * 1000) / 10);

  const windowStart = isActive
    ? activeRow.windowStart.toISOString()
    : window === 'weekly'
      ? weeklyBounds.windowStart.toISOString()
      : null;
  const resetsAt = isActive
    ? activeRow.windowEnd.toISOString()
    : window === 'weekly'
      ? weeklyBounds.windowEnd.toISOString()
      : null;

  return {
    window,
    limit,
    bonus,
    effectiveLimit,
    used,
    remaining,
    percent,
    windowStart,
    resetsAt,
    exhausted: remaining !== null && remaining <= 0,
  };
}

const SCOPE_PRIORITY: Record<QuotaScope, number> = {
  tenant: 0,
  department: 1,
  user: 2,
};

/**
 * Evaluates all applicable quota windows across the 4-level hierarchy (`tenant → departments → user`).
 * Returns `{ exhausted: false }` with `budget: undefined` when no limits are configured anywhere
 * (preserving backwards compatibility of JWT claims).
 */
export function evaluateHierarchy(
  candidates: readonly QuotaCandidate[],
  weights: QuotaWeights,
  fallbackSessionResetsAt: string,
): QuotaCheckVerdict {
  const limited = candidates.filter((c) => c.state.effectiveLimit !== null);
  if (limited.length === 0) return { exhausted: false };

  const exhaustedList = limited.filter((c) => c.state.exhausted);
  if (exhaustedList.length > 0) {
    // Pick the strictest blocker: latest `resetsAt` (when access will actually return); ties by scope & window.
    const sorted = [...exhaustedList].sort((a, b) => {
      const timeDiff =
        Date.parse(b.state.resetsAt ?? fallbackSessionResetsAt) -
        Date.parse(a.state.resetsAt ?? fallbackSessionResetsAt);
      if (timeDiff !== 0) return timeDiff;
      const scopeDiff = SCOPE_PRIORITY[a.scope] - SCOPE_PRIORITY[b.scope];
      if (scopeDiff !== 0) return scopeDiff;
      return a.window === b.window ? 0 : a.window === 'weekly' ? -1 : 1;
    });
    const pick = sorted[0]!;
    return {
      exhausted: true,
      exceeded: {
        scope: pick.scope,
        window: pick.window,
        limit: pick.state.effectiveLimit ?? 0,
        used: pick.state.used,
        remaining: 0,
        resetsAt: pick.state.resetsAt ?? fallbackSessionResetsAt,
        ...(pick.departmentName ? { departmentName: pick.departmentName } : {}),
      },
    };
  }

  // Pick the most constrained window: smallest remaining units; ties by earliest resetsAt.
  const sorted = [...limited].sort((a, b) => {
    const remDiff =
      (a.state.remaining ?? Number.MAX_SAFE_INTEGER) -
      (b.state.remaining ?? Number.MAX_SAFE_INTEGER);
    if (remDiff !== 0) return remDiff;
    return (
      Date.parse(a.state.resetsAt ?? fallbackSessionResetsAt) -
      Date.parse(b.state.resetsAt ?? fallbackSessionResetsAt)
    );
  });
  const limiting = sorted[0]!;
  return {
    exhausted: false,
    budget: {
      remainingUnits: limiting.state.remaining ?? 0,
      limitingScope: limiting.scope,
      limitingWindow: limiting.window,
      resetsAt: limiting.state.resetsAt ?? fallbackSessionResetsAt,
      ...(limiting.departmentName
        ? { departmentName: limiting.departmentName }
        : {}),
      weights,
    },
  };
}

/**
 * Deterministic lock ordering for transactional Postgres upserts:
 * `tenant < department(scopeId asc) < user`, then `session < weekly`.
 * Prevents deadlocks under concurrent department charges.
 */
export function sortWindowLockKeys(
  keys: readonly WindowLockKey[],
): WindowLockKey[] {
  return [...keys].sort((a, b) => {
    const scopeDiff = SCOPE_PRIORITY[a.scopeType] - SCOPE_PRIORITY[b.scopeType];
    if (scopeDiff !== 0) return scopeDiff;
    if (a.scopeId !== b.scopeId) return a.scopeId - b.scopeId;
    return a.windowKind === b.windowKind
      ? 0
      : a.windowKind === 'session'
        ? -1
        : 1;
  });
}

/** Resolves effective user limit per window: `active override ?? roleMax ?? policyDefault`. */
export function resolveUserEffectiveLimit(
  overrideLimit: number | null | undefined,
  roleMaxLimit: number | null | undefined,
  policyDefaultLimit: number | null | undefined,
): number | null {
  if (overrideLimit !== null && overrideLimit !== undefined) {
    return overrideLimit;
  }
  if (roleMaxLimit !== null && roleMaxLimit !== undefined) {
    return roleMaxLimit;
  }
  if (policyDefaultLimit !== null && policyDefaultLimit !== undefined) {
    return policyDefaultLimit;
  }
  return null;
}

export function parseBigIntNullable(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}
