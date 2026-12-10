import { describe, expect, it } from "vitest";
import { eventOutcomeTone, formatBytes, formatDuration, runStatusMeta } from "./observability";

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
    expect(formatDuration(null)).toBe("—");
  });
});
