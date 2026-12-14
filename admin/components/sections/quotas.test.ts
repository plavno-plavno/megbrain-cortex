import { describe, expect, it } from "vitest";
import { parseOptionalUnits } from "../quota-bar";
import { toPolicyForm, validatePolicyForm } from "./quotas";

describe("admin quotas policy validation", () => {
  it("принимает корректную политику и преобразует пустые квоты в null", () => {
    const form = toPolicyForm({
      sessionWindowHours: 5,
      weeklyResetDay: 1,
      weeklyResetHour: 0,
      timezone: "Europe/Moscow",
      inputWeight: 0.25,
      cachedInputWeight: 0.05,
      outputWeight: 1,
      defaultSessionQuotaUnits: 2_000_000,
      defaultWeeklyQuotaUnits: null,
      tenantSessionQuotaUnits: null,
      tenantWeeklyQuotaUnits: 500_000_000,
      updatedAt: "2026-12-12T00:00:00.000Z",
    });
    const res = validatePolicyForm(form);
    expect(res.ok).toBe(true);
    expect(res.payload).toEqual({
      sessionWindowHours: 5,
      weeklyResetDay: 1,
      weeklyResetHour: 0,
      timezone: "Europe/Moscow",
      inputWeight: 0.25,
      cachedInputWeight: 0.05,
      outputWeight: 1,
      defaultSessionQuotaUnits: 2_000_000,
      defaultWeeklyQuotaUnits: null,
      tenantSessionQuotaUnits: null,
      tenantWeeklyQuotaUnits: 500_000_000,
    });
  });

  it("отклоняет невалидную таймзону, выход sessionWindowHours за 1..72 и нечисловые лимиты", () => {
    const res = validatePolicyForm({
      sessionWindowHours: "0",
      weeklyResetDay: "8",
      weeklyResetHour: "24",
      timezone: "Mars/Base",
      inputWeight: "-1",
      cachedInputWeight: "11",
      outputWeight: "1",
      defaultSessionQuotaUnits: "abc",
      defaultWeeklyQuotaUnits: "",
      tenantSessionQuotaUnits: "",
      tenantWeeklyQuotaUnits: "",
    });
    expect(res.ok).toBe(false);
    expect(Object.keys(res.errors).sort()).toEqual([
      "cachedInputWeight",
      "defaultSessionQuotaUnits",
      "inputWeight",
      "sessionWindowHours",
      "timezone",
      "weeklyResetDay",
      "weeklyResetHour",
    ]);
  });

  it("parseOptionalUnits корректно парсит пробелы, пустую строку и ошибки", () => {
    expect(parseOptionalUnits("")).toBeNull();
    expect(parseOptionalUnits(" 1 500 000 ")).toBe(1_500_000);
    expect(Number.isNaN(parseOptionalUnits("-5"))).toBe(true);
    expect(Number.isNaN(parseOptionalUnits("1.5"))).toBe(true);
  });
});
