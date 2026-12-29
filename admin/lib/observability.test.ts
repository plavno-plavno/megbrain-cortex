import { describe, expect, it } from "vitest";
import {
  buildAgentTelemetryQuery,
  eventOutcomeTone,
  formatBytes,
  formatDuration,
  formatSuccessRate,
  periodDateRange,
  runStatusMeta,
} from "./observability";

describe("observability helpers", () => {
  it("maps run statuses to labels and tones", () => {
    expect(runStatusMeta("completed")).toEqual({ label: "завершён", tone: "ok" });
    expect(runStatusMeta("running")).toEqual({ label: "идёт", tone: "warn" });
    expect(runStatusMeta("cancelled")).toEqual({ label: "остановлен", tone: "muted" });
    expect(runStatusMeta("failed")).toEqual({ label: "ошибка", tone: "bad" });
    expect(runStatusMeta("timed_out")).toEqual({ label: "ошибка", tone: "bad" });
  });

  it("maps tool/approval outcomes and formats bytes and durations", () => {
    expect(eventOutcomeTone("ok")).toBe("ok");
    expect(eventOutcomeTone("denied")).toBe("bad");
    expect(eventOutcomeTone(null)).toBe("muted");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatDuration(450)).toBe("450 мс");
    expect(formatDuration(125_000)).toBe("2 м 5 с");
    expect(formatDuration(450, "en-GB")).toBe("450 ms");
    expect(formatDuration(125_000, "en-GB")).toMatch(/^2 mins? 5 secs?$/);
    expect(formatDuration(null)).toBe("—");
  });

  it("computes period ranges, success rate and agent telemetry query params", () => {
    const anchor = new Date("2026-12-10T12:00:00.000Z");
    expect(periodDateRange("24h", anchor)).toEqual({
      from: "2026-12-09T12:00:00.000Z",
    });
    expect(periodDateRange("7d", anchor)).toEqual({ from: "2026-12-03" });
    expect(periodDateRange("30d", anchor)).toEqual({ from: "2026-11-10" });
    expect(periodDateRange("", anchor)).toEqual({});

    expect(formatSuccessRate(0, 0)).toBe("—");
    expect(formatSuccessRate(3, 1)).toBe("75%");

    expect(
      buildAgentTelemetryQuery(
        {
          period: "7d",
          user: "  elena ",
          status: "failed",
          kind: "harness",
          spaceId: " space:1 ",
          version: "2",
        },
        anchor,
      ),
    ).toEqual({
      user: "elena",
      status: "failed",
      kind: "harness",
      spaceId: "space:1",
      version: "2",
      from: "2026-12-03",
    });

    expect(
      buildAgentTelemetryQuery(
        {
          period: "custom",
          from: "2026-12-01",
          to: "2026-12-10",
          user: "",
          status: "",
        },
        anchor,
      ),
    ).toEqual({
      from: "2026-12-01",
      to: "2026-12-10",
    });
  });
});
