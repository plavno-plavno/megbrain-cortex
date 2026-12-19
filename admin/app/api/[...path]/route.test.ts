import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearRefreshGraceCache, CSRF, SESSION, type Session } from "@/lib/server/session";
import { GET } from "./route";

function makeReq(path: string, session?: Session, method = "GET"): NextRequest {
  const headers: Record<string, string> = {};
  const cookies: string[] = [];
  if (session) {
    cookies.push(`${SESSION}=${Buffer.from(JSON.stringify(session)).toString("base64url")}`);
    cookies.push(`${CSRF}=csrf-token-1`);
  }
  if (cookies.length) headers.cookie = cookies.join("; ");
  return new NextRequest(`http://admin.local/api/${path}`, { method, headers });
}

describe("Admin BFF /api/[...path] proxy (Stage 2, Task 6.2)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearRefreshGraceCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearRefreshGraceCache();
    vi.restoreAllMocks();
  });

  it("streams upstream.body directly without calling arrayBuffer() and preserves security headers", async () => {
    const encoder = new TextEncoder();
    const chunks = [encoder.encode("PNG-PART-1-"), encoder.encode("PNG-PART-2")];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    const upstream = new Response(stream, {
      status: 200,
      headers: {
        "content-type": "image/png",
        "cache-control": "public, max-age=3600",
        "content-security-policy": "default-src 'none'",
        "x-content-type-options": "nosniff",
        "content-length": "999999",
        "content-encoding": "gzip",
      },
    });
    const arrayBufferSpy = vi.spyOn(upstream, "arrayBuffer");

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      expect(url).toBe("http://127.0.0.1:3000/api/v1/connections/catalog/42/icon");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Promise.resolve(upstream);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = makeReq("connections/catalog/42/icon", {
      access: "valid-token",
      refresh: "rt-1",
      exp: Date.now() + 300_000,
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["connections", "catalog", "42", "icon"] }) });

    expect(res.status).toBe(200);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-length")).toBeNull();
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(await res.text()).toBe("PNG-PART-1-PNG-PART-2");
  });

  it("handles 204 No Content without attempting to stream a body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = makeReq("admin/ping", {
      access: "valid-token",
      refresh: "rt-1",
      exp: Date.now() + 300_000,
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["admin", "ping"] }) });

    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
  });

  it("clears session cookies when upstream returns 401", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = makeReq("admin/users", {
      access: "expired-token",
      refresh: "rt-revoked",
      exp: Date.now() + 300_000,
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["admin", "users"] }) });

    expect(res.status).toBe(401);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith(`${SESSION}=;`) && c.includes("Max-Age=0"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith(`${CSRF}=;`) && c.includes("Max-Age=0"))).toBe(true);
  });

  it("returns 504 JSON on upstream timeout without clearing the valid session cookie", async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = makeReq("admin/users", {
      access: "valid-token",
      refresh: "rt-valid",
      exp: Date.now() + 300_000,
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["admin", "users"] }) });

    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ code: "upstream_timeout" });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("returns 504 without clearing session cookie when token refresh times out", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = makeReq("admin/users", {
      access: "soon-expiring",
      refresh: "rt-valid-slow",
      exp: Date.now() + 5_000,
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["admin", "users"] }) });

    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ code: "upstream_timeout" });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("performs exactly 1 /oauth/token refresh across 5 concurrent expiring requests and returns 200 for all 5", async () => {
    let releaseRefresh!: () => void;
    const gate = new Promise<void>((r) => {
      releaseRefresh = r;
    });
    let tokenCalls = 0;
    let apiCalls = 0;

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/oauth/token")) {
        tokenCalls += 1;
        await gate;
        return new Response(
          JSON.stringify({
            access_token: "fresh-access-token",
            refresh_token: "fresh-refresh-token",
            expires_in: 900,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      apiCalls += 1;
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer fresh-access-token");
      return new Response(JSON.stringify({ ok: true, n: apiCalls }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const expiringSession: Session = {
      access: "old-access",
      refresh: "shared-refresh-token",
      exp: Date.now() + 5_000,
    };

    const requests = Array.from({ length: 5 }, (_, i) =>
      GET(makeReq(`admin/item-${i}`, expiringSession), {
        params: Promise.resolve({ path: ["admin", `item-${i}`] }),
      }),
    );
    releaseRefresh();
    const responses = await Promise.all(requests);

    expect(tokenCalls).toBe(1);
    expect(apiCalls).toBe(5);
    for (const res of responses) {
      expect(res.status).toBe(200);
      const setCookies = res.headers.getSetCookie();
      expect(setCookies.some((c) => c.startsWith(`${SESSION}=`) && !c.includes("Max-Age=0"))).toBe(true);
    }
  });
});
