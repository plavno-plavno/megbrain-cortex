import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearRefreshGraceCache,
  evictRefreshGrace,
  getRefreshGraceCacheSize,
  REFRESH_GRACE_MAX,
  refreshSessionSingleFlight,
  tokenRequest,
} from "./session";

describe("Admin BFF session single-flight refresh & grace cache (Stage 2, Task 6.1)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearRefreshGraceCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearRefreshGraceCache();
    vi.restoreAllMocks();
  });

  it("coalesces 5 concurrent refreshes of the same refresh_token into exactly 1 /oauth/token call", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    const fetchMock = vi.fn().mockImplementation(async () => {
      await gate;
      return new Response(
        JSON.stringify({
          access_token: "new-access-1",
          refresh_token: "new-refresh-1",
          expires_in: 900,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const promises = Array.from({ length: 5 }, () => refreshSessionSingleFlight("old-refresh-token"));
    release();
    const results = await Promise.all(promises);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/oauth\/token$/);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "old-refresh-token",
    });

    for (const r of results) {
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.session.access).toBe("new-access-1");
        expect(r.session.refresh).toBe("new-refresh-1");
      }
    }
  });

  it("serves trailing requests with the pre-rotation token from grace cache within TTL, then expires", async () => {
    let now = 1_000_000;
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      call += 1;
      return new Response(
        JSON.stringify({
          access_token: `access-${call}`,
          refresh_token: `refresh-${call}`,
          expires_in: 600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const first = await refreshSessionSingleFlight("rt-alpha", { now: () => now });
    expect(first.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 5 seconds later: still inside 10s grace TTL -> 0 new fetch calls
    now += 5_000;
    const second = await refreshSessionSingleFlight("rt-alpha", { now: () => now });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.session.access).toBe("access-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 6 more seconds later (11s total): TTL expired -> calls /oauth/token again
    now += 6_000;
    const third = await refreshSessionSingleFlight("rt-alpha", { now: () => now });
    expect(third.ok).toBe(true);
    if (third.ok) expect(third.session.access).toBe("access-2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("immediately evicts grace cache entries on logout whether given the old or rotated refresh token", async () => {
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      call += 1;
      return new Response(
        JSON.stringify({
          access_token: `acc-${call}`,
          refresh_token: `rt-new-${call}`,
          expires_in: 600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await refreshSessionSingleFlight("rt-old");
    expect(getRefreshGraceCacheSize()).toBe(1);

    // Evict using the *new* rotated refresh token (what the browser cookie now holds on logout)
    evictRefreshGrace("rt-new-1");
    expect(getRefreshGraceCacheSize()).toBe(0);

    // Subsequent call must hit /oauth/token instead of returning stale logged-out session
    await refreshSessionSingleFlight("rt-old");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Evict using the old refresh token directly
    evictRefreshGrace("rt-old");
    expect(getRefreshGraceCacheSize()).toBe(0);
  });

  it("caps grace cache size at REFRESH_GRACE_MAX (500)", async () => {
    let idx = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      idx += 1;
      return new Response(
        JSON.stringify({
          access_token: `a-${idx}`,
          refresh_token: `n-${idx}`,
          expires_in: 600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    for (let i = 0; i < REFRESH_GRACE_MAX + 25; i++) {
      await refreshSessionSingleFlight(`rt-${i}`);
    }
    expect(getRefreshGraceCacheSize()).toBeLessThanOrEqual(REFRESH_GRACE_MAX);
  });

  it("returns 504 timeout outcome without throwing when tokenRequest times out via AbortSignal", async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const err = new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return Promise.reject(err);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const r = await tokenRequest({ grant_type: "refresh_token", refresh_token: "rt-slow" }, { timeoutMs: 25 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(504);
      expect(r.timeout).toBe(true);
      expect(r.body).toMatchObject({ code: "upstream_timeout" });
    }
  });
});
