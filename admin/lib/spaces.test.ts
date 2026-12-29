import { describe, expect, it } from "vitest";
import { buildSpaceQuery, formatQuotaBytes, spaceRoleLabel, spaceStatusMeta } from "./spaces";

describe("spaces helpers", () => {
  it("formats quota bytes cleanly", () => {
    expect(formatQuotaBytes(1024, (unit) => unit === "КБ" ? "KB" : unit)).toBe("1 KB");
    expect(formatQuotaBytes(0)).toBe("0 Б");
    expect(formatQuotaBytes(512)).toBe("512 Б");
    expect(formatQuotaBytes(5 * 1024 * 1024 * 1024)).toBe("5 ГБ");
    expect(formatQuotaBytes(1536 * 1024)).toBe("1.5 МБ");
  });

  it("maps space status metadata and role labels", () => {
    expect(spaceStatusMeta("active")).toEqual({ label: "активно", tone: "ok" });
    expect(spaceStatusMeta("archived")).toEqual({ label: "в архиве", tone: "muted" });
    expect(spaceRoleLabel("owner")).toBe("владелец");
    expect(spaceRoleLabel("editor")).toBe("редактор");
    expect(spaceRoleLabel("viewer")).toBe("наблюдатель");
  });

  it("builds normalized query params omitting empty filters", () => {
    expect(buildSpaceQuery({ q: "  team ", status: "", orphaned: "true", page: 2 })).toEqual({
      q: "team",
      status: undefined,
      orphaned: "true",
      page: 2,
      limit: 25,
    });
  });
});
