import { isDemoCatalog, localizeDemoData } from "@/lib/server/demo-data";
import { NextResponse, type NextRequest } from "next/server";
import {
  clearSession,
  cortexUrl,
  csrfOk,
  evictRefreshGrace,
  isTimeoutError,
  readSession,
  refreshSessionSingleFlight,
  writeSession,
  type Session,
} from "@/lib/server/session";

const DEFAULT_PROXY_TIMEOUT_MS = 30_000;
const NO_BODY_STATUSES = new Set([204, 205, 304]);

const resolveProxyTimeoutMs = () => {
  const raw = Number(process.env.CORTEX_PROXY_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_PROXY_TIMEOUT_MS;
};

/**
 * Proxy to the cortex admin API: `/api/<path>` -> `${CORTEX_URL}/api/v1/<path>` with the cookie token.
 * Permissions are enforced by cortex; the console only hides unavailable items. 401 from cortex means session expired: cookies are cleared.
 */
async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  if (req.method !== "GET" && !csrfOk(req)) return NextResponse.json({ code: "csrf", message: "CSRF check failed" }, { status: 403 });
  let s: Session | null = readSession(req);
  if (!s) return NextResponse.json({ code: "unauthenticated" }, { status: 401 });
  let refreshed = false;
  if (s.exp - Date.now() < 30_000) {
    const r = await refreshSessionSingleFlight(s.refresh);
    if (!r.ok) {
      if (r.timeout) {
        return NextResponse.json({ code: "upstream_timeout", message: "Upstream token refresh timed out" }, { status: 504 });
      }
      evictRefreshGrace(s.refresh);
      const res = NextResponse.json({ code: "unauthenticated" }, { status: 401 });
      clearSession(res);
      return res;
    }
    s = r.session;
    refreshed = true;
  }
  const url = `${cortexUrl()}/api/v1/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: req.method,
      headers: { authorization: `Bearer ${s.access}`, ...(body ? { "content-type": "application/json" } : {}) },
      body,
      signal: AbortSignal.timeout(resolveProxyTimeoutMs()),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      const res = NextResponse.json({ code: "upstream_timeout", message: "Upstream request timed out" }, { status: 504 });
      if (refreshed) writeSession(req, res, s);
      return res;
    }
    throw err;
  }

  const noBody = req.method === "HEAD" || NO_BODY_STATUSES.has(upstream.status);
  const headers: Record<string, string> = {};
  const contentType = upstream.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;
  else if (!noBody) headers["content-type"] = "application/json";
  for (const h of ["cache-control", "content-security-policy", "x-content-type-options"]) {
    const v = upstream.headers.get(h);
    if (v) headers[h] = v;
  }
  if (noBody) void upstream.body?.cancel().catch(() => undefined);
  const demoEnglish =
    process.env.MERIDIAN_DEMO_DATA === "1" && (req.cookies.get("mb_lang")?.value ?? "en") === "en" &&
    req.method === "GET" && upstream.ok && !noBody && contentType?.includes("application/json") && isDemoCatalog(path);
  const payload = demoEnglish ? localizeDemoData(await upstream.text()) : upstream.body;
  const res = new NextResponse(noBody ? null : payload, { status: upstream.status, headers });
  if (upstream.status === 401) {
    evictRefreshGrace(s.refresh);
    clearSession(res);
  } else if (refreshed) {
    writeSession(req, res, s);
  }
  return res;
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
