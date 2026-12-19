import {
  clearTimezoneFormatterCache,
  computeWeightedUnits,
  evaluateHierarchy,
  evaluateWindowState,
  getTimezoneFormatterCacheSize,
  isValidIanaTimezone,
  MAX_TZ_CACHE,
  resolveSessionWindowBounds,
  resolveUserEffectiveLimit,
  resolveWeeklyWindow,
  sortWindowLockKeys,
} from './quota-calc';

const DEFAULT_WEIGHTS = {
  input: 0.25,
  cachedInput: 0.05,
  output: 1.0,
  modelMultiplier: 1.0,
};

describe('token-quotas: quota-calc pure math', () => {
  describe('computeWeightedUnits', () => {
    it('взвешивает входные, кэшированные и выходные токены (200k in, 150k cached, 1k out -> 21_000)', () => {
      expect(
        computeWeightedUnits(
          {
            inputTokens: 200_000,
            cachedInputTokens: 150_000,
            outputTokens: 1_000,
          },
          DEFAULT_WEIGHTS,
        ),
      ).toBe(21_000);
    });

    it('применяет повышенный множитель стоимости модели (costMultiplier = 3.0)', () => {
      expect(
        computeWeightedUnits(
          { inputTokens: 0, cachedInputTokens: 0, outputTokens: 10_000 },
          { ...DEFAULT_WEIGHTS, modelMultiplier: 3.0 },
        ),
      ).toBe(30_000);
    });

    it('округляет дробные значения вверх (Math.ceil) и ограничивает uncached нулём при cached > input', () => {
      expect(
        computeWeightedUnits(
          { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 },
          DEFAULT_WEIGHTS,
        ),
      ).toBe(1);
      // cachedInputTokens (500) > inputTokens (100): uncached = 0, cached = 500 * 0.05 = 25
      expect(
        computeWeightedUnits(
          { inputTokens: 100, cachedInputTokens: 500, outputTokens: 0 },
          DEFAULT_WEIGHTS,
        ),
      ).toBe(25);
      expect(
        computeWeightedUnits(
          { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          DEFAULT_WEIGHTS,
        ),
      ).toBe(0);
    });
  });

  describe('resolveSessionWindowBounds & evaluateWindowState', () => {
    it('ленивый старт: при отсутствии или истечении окна resetsAt = null и used = 0', () => {
      const now = new Date('2026-12-12T12:00:00.000Z');
      const week = resolveWeeklyWindow(now, 1, 0, 'UTC');

      const fresh = evaluateWindowState(
        'session',
        50_000,
        undefined,
        now,
        week,
      );
      expect(fresh).toMatchObject({
        window: 'session',
        limit: 50_000,
        bonus: 0,
        effectiveLimit: 50_000,
        used: 0,
        remaining: 50_000,
        percent: 0,
        windowStart: null,
        resetsAt: null,
        exhausted: false,
      });

      const expired = evaluateWindowState(
        'session',
        50_000,
        {
          windowStart: new Date('2026-12-12T07:00:00.000Z'),
          windowEnd: new Date('2026-12-12T12:00:00.000Z'), // now >= windowEnd
          usedUnits: 50_000,
          bonusUnits: 5_000,
        },
        now,
        week,
      );
      expect(expired.used).toBe(0);
      expect(expired.bonus).toBe(0);
      expect(expired.remaining).toBe(50_000);
      expect(expired.resetsAt).toBeNull();
      expect(expired.exhausted).toBe(false);
    });

    it('активное сессионное окно сохраняет windowEnd = T + sessionWindowHours и учитывает bonus', () => {
      const t0 = new Date('2026-12-12T10:00:00.000Z');
      const bounds = resolveSessionWindowBounds(t0, 5);
      expect(bounds.windowEnd.toISOString()).toBe('2026-12-12T15:00:00.000Z');

      const t2 = new Date('2026-12-12T12:00:00.000Z');
      const week = resolveWeeklyWindow(t2, 1, 0, 'UTC');
      const active = evaluateWindowState(
        'session',
        20_000,
        {
          windowStart: bounds.windowStart,
          windowEnd: bounds.windowEnd,
          usedUnits: 20_000,
          bonusUnits: 5_000,
        },
        t2,
        week,
      );
      expect(active.effectiveLimit).toBe(25_000);
      expect(active.remaining).toBe(5_000);
      expect(active.percent).toBe(80);
      expect(active.resetsAt).toBe('2026-12-12T15:00:00.000Z');
      expect(active.exhausted).toBe(false);
    });
  });

  describe('resolveWeeklyWindow (IANA & DST)', () => {
    it('вычисляет границу недели в Europe/Moscow (Вс 23:55 MSK vs Пн 00:01 MSK)', () => {
      // 2026-12-13 is Sunday. 23:55 MSK = 20:55 UTC. Next reset: Mon 2026-12-14 00:00 MSK = 2026-12-13 21:00 UTC
      const sunLate = resolveWeeklyWindow(
        new Date('2026-12-13T20:55:00.000Z'),
        1,
        0,
        'Europe/Moscow',
      );
      expect(sunLate.windowStart.toISOString()).toBe(
        '2026-12-06T21:00:00.000Z',
      );
      expect(sunLate.windowEnd.toISOString()).toBe('2026-12-13T21:00:00.000Z');

      // Mon 2026-12-14 00:01 MSK = 2026-12-13 21:01 UTC -> new week!
      const monEarly = resolveWeeklyWindow(
        new Date('2026-12-13T21:01:00.000Z'),
        1,
        0,
        'Europe/Moscow',
      );
      expect(monEarly.windowStart.toISOString()).toBe(
        '2026-12-13T21:00:00.000Z',
      );
      expect(monEarly.windowEnd.toISOString()).toBe('2026-12-20T21:00:00.000Z');
    });

    it('корректно проходит весенний (167h) и осенний (169h) DST-переход в America/New_York', () => {
      // 2026 US Spring Forward: Sunday 2026-03-08 02:00 EST -> 03:00 EDT
      // Week Mon 2026-03-02 00:00 EST (05:00Z) .. Mon 2026-03-09 00:00 EDT (04:00Z) => 167 hours
      const spring = resolveWeeklyWindow(
        new Date('2026-03-07T15:00:00.000Z'),
        1,
        0,
        'America/New_York',
      );
      expect(spring.windowStart.toISOString()).toBe('2026-03-02T05:00:00.000Z');
      expect(spring.windowEnd.toISOString()).toBe('2026-03-09T04:00:00.000Z');
      expect(
        (spring.windowEnd.getTime() - spring.windowStart.getTime()) / 3_600_000,
      ).toBe(167);

      // 2026 US Fall Back: Sunday 2026-11-01 02:00 EDT -> 01:00 EST
      // Week Mon 2026-10-26 00:00 EDT (04:00Z) .. Mon 2026-11-02 00:00 EST (05:00Z) => 169 hours
      const fall = resolveWeeklyWindow(
        new Date('2026-10-31T15:00:00.000Z'),
        1,
        0,
        'America/New_York',
      );
      expect(fall.windowStart.toISOString()).toBe('2026-10-26T04:00:00.000Z');
      expect(fall.windowEnd.toISOString()).toBe('2026-11-02T05:00:00.000Z');
      expect(
        (fall.windowEnd.getTime() - fall.windowStart.getTime()) / 3_600_000,
      ).toBe(169);
    });

    it('валидирует IANA timezone', () => {
      expect(isValidIanaTimezone('UTC')).toBe(true);
      expect(isValidIanaTimezone('Europe/Moscow')).toBe(true);
      expect(isValidIanaTimezone('Mars/Olympus')).toBe(false);
      expect(isValidIanaTimezone('')).toBe(false);
    });

    it('кэширует Intl.DateTimeFormat (1 вызов на таймзону), не кэширует невалидные и ограничивает размер кэша', () => {
      clearTimezoneFormatterCache();
      const OriginalDTF = Intl.DateTimeFormat;
      let constructed = 0;
      const spy = jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(((
        locales?: string | string[],
        options?: Intl.DateTimeFormatOptions,
      ) => {
        constructed += 1;
        return new OriginalDTF(locales, options);
      }) as never);

      try {
        // Multiple resolveWeeklyWindow + isValidIanaTimezone calls for the same timezone construct once
        expect(isValidIanaTimezone('America/New_York')).toBe(true);
        const spring = resolveWeeklyWindow(
          new Date('2026-03-07T15:00:00.000Z'),
          1,
          0,
          'America/New_York',
        );
        const fall = resolveWeeklyWindow(
          new Date('2026-10-31T15:00:00.000Z'),
          1,
          0,
          'America/New_York',
        );
        expect(spring.windowStart.toISOString()).toBe(
          '2026-03-02T05:00:00.000Z',
        );
        expect(fall.windowEnd.toISOString()).toBe('2026-11-02T05:00:00.000Z');
        expect(constructed).toBe(1);
        expect(getTimezoneFormatterCacheSize()).toBe(1);

        // Invalid timezones are rejected and never cached
        expect(isValidIanaTimezone('Invalid/Zone_1')).toBe(false);
        expect(isValidIanaTimezone('Not/A_Zone')).toBe(false);
        expect(getTimezoneFormatterCacheSize()).toBe(1);
      } finally {
        spy.mockRestore();
      }

      // Bounded cache size across > MAX_TZ_CACHE unique valid timezones
      clearTimezoneFormatterCache();
      const supported =
        (
          Intl as unknown as { supportedValuesOf?: (k: string) => string[] }
        ).supportedValuesOf?.('timeZone') ?? [];
      expect(supported.length).toBeGreaterThan(MAX_TZ_CACHE);
      for (const tz of supported.slice(0, MAX_TZ_CACHE + 25)) {
        expect(isValidIanaTimezone(tz)).toBe(true);
      }
      expect(getTimezoneFormatterCacheSize()).toBeLessThanOrEqual(MAX_TZ_CACHE);
    });
  });

  describe('evaluateHierarchy, resolveUserEffectiveLimit & sortWindowLockKeys', () => {
    it('разрешает приоритет override ?? roleMax ?? policyDefault', () => {
      expect(resolveUserEffectiveLimit(30_000, 20_000, 10_000)).toBe(30_000);
      expect(resolveUserEffectiveLimit(null, 20_000, 10_000)).toBe(20_000);
      expect(resolveUserEffectiveLimit(null, null, 10_000)).toBe(10_000);
      expect(resolveUserEffectiveLimit(null, null, null)).toBeNull();
    });

    it('при отсутствии лимитов возвращает exhausted=false без budget (совместимость JWT)', () => {
      const now = new Date('2026-12-12T12:00:00.000Z');
      const week = resolveWeeklyWindow(now, 1, 0, 'UTC');
      const res = evaluateHierarchy(
        [
          {
            scope: 'user',
            scopeId: 1,
            window: 'session',
            state: evaluateWindowState('session', null, undefined, now, week),
          },
        ],
        DEFAULT_WEIGHTS,
        '2026-12-12T17:00:00.000Z',
      );
      expect(res).toEqual({ exhausted: false });
    });

    it('при нескольких исчерпанных окнах выбирает блокировку с самым поздним resetsAt', () => {
      const now = new Date('2026-12-12T12:00:00.000Z');
      const week = resolveWeeklyWindow(now, 1, 0, 'UTC');
      const userSess = evaluateWindowState(
        'session',
        1_000,
        {
          windowStart: new Date('2026-12-12T10:00:00.000Z'),
          windowEnd: new Date('2026-12-12T15:00:00.000Z'),
          usedUnits: 1_000,
          bonusUnits: 0,
        },
        now,
        week,
      );
      const deptWeek = evaluateWindowState(
        'weekly',
        50_000,
        {
          windowStart: week.windowStart,
          windowEnd: week.windowEnd,
          usedUnits: 50_000,
          bonusUnits: 0,
        },
        now,
        week,
      );

      const res = evaluateHierarchy(
        [
          { scope: 'user', scopeId: 42, window: 'session', state: userSess },
          {
            scope: 'department',
            scopeId: 10,
            window: 'weekly',
            state: deptWeek,
            departmentName: 'Продажи',
          },
        ],
        DEFAULT_WEIGHTS,
        '2026-12-12T17:00:00.000Z',
      );
      expect(res.exhausted).toBe(true);
      expect(res.exceeded).toEqual({
        scope: 'department',
        window: 'weekly',
        limit: 50_000,
        used: 50_000,
        remaining: 0,
        resetsAt: week.windowEnd.toISOString(),
        departmentName: 'Продажи',
      });
    });

    it('при положительном остатке выбирает минимальный remainingUnits среди всех уровней', () => {
      const now = new Date('2026-12-12T12:00:00.000Z');
      const week = resolveWeeklyWindow(now, 1, 0, 'UTC');
      const userSess = evaluateWindowState(
        'session',
        10_000,
        {
          windowStart: new Date('2026-12-12T10:00:00.000Z'),
          windowEnd: new Date('2026-12-12T15:00:00.000Z'),
          usedUnits: 2_000,
          bonusUnits: 0,
        },
        now,
        week,
      );
      const deptWeek = evaluateWindowState(
        'weekly',
        50_000,
        {
          windowStart: week.windowStart,
          windowEnd: week.windowEnd,
          usedUnits: 48_500,
          bonusUnits: 0,
        },
        now,
        week,
      );

      const res = evaluateHierarchy(
        [
          { scope: 'user', scopeId: 42, window: 'session', state: userSess },
          {
            scope: 'department',
            scopeId: 10,
            window: 'weekly',
            state: deptWeek,
            departmentName: 'Продажи',
          },
        ],
        DEFAULT_WEIGHTS,
        '2026-12-12T17:00:00.000Z',
      );
      expect(res.exhausted).toBe(false);
      expect(res.budget).toEqual({
        remainingUnits: 1_500,
        limitingScope: 'department',
        limitingWindow: 'weekly',
        resetsAt: week.windowEnd.toISOString(),
        departmentName: 'Продажи',
        weights: DEFAULT_WEIGHTS,
      });
    });

    it('сортирует ключи блокировок в детерминированном порядке tenant < department(id asc) < user', () => {
      const sorted = sortWindowLockKeys([
        { scopeType: 'user', scopeId: 42, windowKind: 'weekly' },
        { scopeType: 'department', scopeId: 20, windowKind: 'session' },
        { scopeType: 'tenant', scopeId: 1, windowKind: 'weekly' },
        { scopeType: 'department', scopeId: 5, windowKind: 'weekly' },
        { scopeType: 'user', scopeId: 42, windowKind: 'session' },
        { scopeType: 'tenant', scopeId: 1, windowKind: 'session' },
      ]);
      expect(sorted).toEqual([
        { scopeType: 'tenant', scopeId: 1, windowKind: 'session' },
        { scopeType: 'tenant', scopeId: 1, windowKind: 'weekly' },
        { scopeType: 'department', scopeId: 5, windowKind: 'weekly' },
        { scopeType: 'department', scopeId: 20, windowKind: 'session' },
        { scopeType: 'user', scopeId: 42, windowKind: 'session' },
        { scopeType: 'user', scopeId: 42, windowKind: 'weekly' },
      ]);
    });
  });
});
