import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { grantError } from "@/components/sections/roles";
import { deviceState, type DeviceView } from "@/components/sections/devices";

describe("grantError: форма права как в cortex", () => {
  it.each(["tool:use:web.search", "connection:use:erp:stock.get", "agent:run:supplier-monitor", "admin:users:read"])("%s — верно", (g) => {
    expect(grantError(g)).toBeNull();
  });
  it.each(["неправильно", "tool", "Tool:use", "tool:", ":use"])("%s — ошибка", (g) => {
    expect(grantError(g)).toMatch(/ресурс:действие/);
  });
});

describe("deviceState", () => {
  const d = (over: Partial<DeviceView>): DeviceView => ({
    deviceId: "d",
    userId: "user:1",
    name: "n",
    platform: "linux",
    status: "active",
    registeredAt: "2026-12-01T00:00:00Z",
    lastSeenAt: "2026-12-02T00:00:00Z",
    revokedAt: null,
    revokedBy: null,
    ...over,
  });
  it("активно", () => expect(deviceState(d({})).label).toBe("активно"));
  it("отозвано", () => expect(deviceState(d({ status: "revoked", revokedAt: "2026-12-03T00:00:00Z" })).label).toBe("отозвано"));
  it("восстановлено, но входа после отзыва не было — ожидает входа", () =>
    expect(deviceState(d({ revokedAt: "2026-12-03T00:00:00Z" })).label).toBe("ожидает входа"));
  it("вошли после восстановления — активно", () =>
    expect(deviceState(d({ revokedAt: "2026-12-03T00:00:00Z", lastSeenAt: "2026-12-04T00:00:00Z" })).label).toBe("активно"));
});

describe("Admin Console lazy loading & bundle config (Stage 2, Task 5.1)", () => {
  const adminRoot = resolve(__dirname, "..");

  it("lazy-loads all 9 sections in console.tsx via next/dynamic with ssr: false", () => {
    const src = readFileSync(resolve(adminRoot, "components/console.tsx"), "utf8");
    const sections = [
      ["UsersSection", "./sections/users"],
      ["RolesSection", "./sections/roles"],
      ["AgentsSection", "./sections/agents"],
      ["ToolsSection", "./sections/tools"],
      ["DatabasesSection", "./sections/databases"],
      ["DepartmentsSection", "./sections/departments"],
      ["AuditSection", "./sections/audit"],
      ["SpacesSection", "./sections/spaces"],
      ["ContextsSection", "./sections/contexts"],
    ] as const;

    for (const [name, mod] of sections) {
      expect(src).not.toMatch(new RegExp(`^import\\s+.*${name}.*from\\s+["']${mod.replace(".", "\\.")}["']`, "m"));
      expect(src).toContain(`const ${name} = dynamic(() => import("${mod}").then((m) => m.${name}), { ssr: false })`);
    }
  });

  it("lazy-loads JsonEditor (CodeMirror) in role-access.tsx via next/dynamic with ssr: false", () => {
    const src = readFileSync(resolve(adminRoot, "components/role-access.tsx"), "utf8");
    expect(src).not.toMatch(/^import\s+.*JsonEditor.*from\s+["']@\/components\/json-editor["']/m);
    expect(src).toContain('const JsonEditor = dynamic(() => import("@/components/json-editor").then((m) => m.JsonEditor), { ssr: false })');
  });

  it("enables experimental.optimizePackageImports in next.config.mjs while keeping standalone output", async () => {
    const mod = (await import("../next.config.mjs")) as { default: { output?: string; experimental?: { optimizePackageImports?: string[] } } };
    expect(mod.default.output).toBe("standalone");
    expect(mod.default.experimental?.optimizePackageImports).toEqual(expect.arrayContaining(["lucide-react", "radix-ui"]));
  });
});
