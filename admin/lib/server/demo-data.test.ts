import { describe, expect, it } from "vitest";
import { isDemoCatalog, localizeDemoData } from "./demo-data";

describe("English stand catalogs", () => {
  it("keeps identifiers, paths and user text unchanged", () => {
    const sourceId = "docs/Протокол штаба.md";
    const row = { id: "employee", description: "Сотрудник", text: "Сотрудник", sourceId };
    expect(JSON.parse(localizeDemoData(JSON.stringify({ data: [row] })))).toEqual({
      data: [{ ...row, description: "Employee", sourceLabel: "docs/Executive meeting minutes.md" }],
    });
  });

  it("adds a label to a sync report while keeping directory identifiers intact", () => {
    const dn = "CN=Без Почты,OU=ИТ,OU=Москва,DC=corp,DC=local";
    const data = { bindDn: dn, lastRun: { errors: [{ dn }] } };
    expect(isDemoCatalog(["admin", "directory"])).toBe(true);
    expect(JSON.parse(localizeDemoData(JSON.stringify(data)))).toEqual({
      bindDn: dn, lastRun: { errors: [{ dn, displayDn: "Missing email · IT · Moscow · corp.local" }] },
    });
  });

  it("excludes private configuration, audit history and editable agent drafts", () => {
    expect(isDemoCatalog(["admin", "agents"])).toBe(true);
    expect(isDemoCatalog(["admin", "roles"])).toBe(true);
    expect(isDemoCatalog(["audit"])).toBe(false);
    expect(isDemoCatalog(["admin", "settings", "directory"])).toBe(false);
    expect(isDemoCatalog(["admin", "agents", "atlas-launch", "draft"])).toBe(false);
    expect(isDemoCatalog(["admin", "agents", "atlas-launch", "versions"])).toBe(false);
  });
});
