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
