import { describe, expect, it } from "vitest";
import {
  filterContextsByTab,
  isContextExpired,
  isExpiringWithinDays,
  sensitivityLabel,
  sensitivityTone,
  validateCreateOrgContext,
  type AdminContextSummary,
} from "./contexts";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");

const SAMPLE: AdminContextSummary[] = [
  {
    id: "ctx_1",
    level: "company",
    scopeId: "company:acme",
    name: "Стандарты компании",
    description: "",
    isDefault: true,
    verified: true,
    sensitivity: "internal",
    expiresAt: "2027-06-01T00:00:00.000Z",
    memberCount: 5,
    shareCount: 0,
    createdBy: "user:1",
    updatedAt: "2026-12-17T00:00:00.000Z",
  },
  {
    id: "ctx_2",
    level: "department",
    scopeId: "dept:10",
    departmentName: "Финансы",
    name: "Регламент Финансов",
    description: "",
    isDefault: false,
    verified: true,
    sensitivity: "confidential",
    expiresAt: "2026-12-25T00:00:00.000Z",
    memberCount: 2,
    shareCount: 1,
    createdBy: "user:2",
    updatedAt: "2026-12-17T00:00:00.000Z",
  },
  {
    id: "ctx_3",
    level: "space",
    scopeId: "shared:spc_1",
    name: "Тендер Q4",
    description: "",
    isDefault: false,
    verified: false,
    sensitivity: "public",
    expiresAt: "2026-11-01T00:00:00.000Z",
    memberCount: 3,
    shareCount: 2,
    createdBy: "user:3",
    updatedAt: "2026-12-17T00:00:00.000Z",
  },
];

describe("ContextsSection pure helpers (Stage 5, Task 5.1)", () => {
  it("filters contexts accurately by tab (company, department, space, expiring) and search query", () => {
    expect(filterContextsByTab(SAMPLE, "company", "", NOW).map((c) => c.id)).toEqual(["ctx_1"]);
    expect(filterContextsByTab(SAMPLE, "department", "", NOW).map((c) => c.id)).toEqual(["ctx_2"]);
    expect(filterContextsByTab(SAMPLE, "space", "", NOW).map((c) => c.id)).toEqual(["ctx_3"]);
    expect(filterContextsByTab(SAMPLE, "expiring", "", NOW).map((c) => c.id)).toEqual(["ctx_2", "ctx_3"]);
    expect(filterContextsByTab(SAMPLE, "all", "финанс", NOW).map((c) => c.id)).toEqual(["ctx_2"]);
  });

  it("evaluates expiry and sensitivity labels cleanly", () => {
    expect(isContextExpired("2026-11-01T00:00:00.000Z", NOW)).toBe(true);
    expect(isContextExpired("2026-12-25T00:00:00.000Z", NOW)).toBe(false);
    expect(isExpiringWithinDays("2026-12-25T00:00:00.000Z", 30, NOW)).toBe(true);
    expect(isExpiringWithinDays("2027-06-01T00:00:00.000Z", 30, NOW)).toBe(false);
    expect(sensitivityTone("confidential")).toBe("bad");
    expect(sensitivityLabel("confidential")).toBe("Конфиденциально");
  });

  it("validates org context creation payload for company and department levels", () => {
    const emptyName = validateCreateOrgContext({
      level: "company",
      departmentId: "",
      name: "   ",
      description: "",
      verified: true,
      sensitivity: "internal",
      expiresAt: "",
    });
    expect(emptyName.ok).toBe(false);

    const missingDept = validateCreateOrgContext({
      level: "department",
      departmentId: "",
      name: "База продаж",
      description: "",
      verified: true,
      sensitivity: "internal",
      expiresAt: "",
    });
    expect(missingDept.ok).toBe(false);

    const validDept = validateCreateOrgContext({
      level: "department",
      departmentId: "10",
      name: "База Финансов",
      description: "Документы отдела",
      verified: true,
      sensitivity: "confidential",
      expiresAt: "2027-12-31",
    });
    expect(validDept).toEqual({
      ok: true,
      payload: {
        level: "department",
        departmentId: 10,
        name: "База Финансов",
        description: "Документы отдела",
        verified: true,
        sensitivity: "confidential",
        expiresAt: "2027-12-31T23:59:59.000Z",
      },
    });
  });
});
