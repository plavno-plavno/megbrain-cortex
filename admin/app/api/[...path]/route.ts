import { NextResponse, type NextRequest } from "next/server";
import { clearSession, cortexUrl, csrfOk, readSession, toSession, tokenRequest, writeSession, type Session } from "@/lib/server/session";

/**
 * Прокси к админ-API cortex: `/api/<путь>` → `${CORTEX_URL}/api/v1/<путь>` с токеном из cookie.
 * Права проверяет cortex; консоль лишь скрывает недоступное. 401 от cortex — сессия кончилась: cookie стираются.
 */
async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  if (req.method !== "GET" && !csrfOk(req)) return NextResponse.json({ code: "csrf", message: "CSRF check failed" }, { status: 403 });
  let s: Session | null = readSession(req);
  if (!s) return NextResponse.json({ code: "unauthenticated" }, { status: 401 });
  let refreshed = false;
  if (s.exp - Date.now() < 30_000) {
    const r = await tokenRequest({ grant_type: "refresh_token", refresh_token: s.refresh });
    if (!r.ok) {
      const res = NextResponse.json({ code: "unauthenticated" }, { status: 401 });
      clearSession(res);
      return res;
    }
    s = toSession(r.t);
    refreshed = true;
  }
  const url = `${cortexUrl()}/api/v1/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
  const upstream = await fetch(url, {
    method: req.method,
    headers: { authorization: `Bearer ${s.access}`, ...(body ? { "content-type": "application/json" } : {}) },
    body,
  });
  const text = await upstream.text();
  const res = new NextResponse(text || null, { status: upstream.status, headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" } });
  if (upstream.status === 401) clearSession(res);
  else if (refreshed) writeSession(req, res, s);
  return res;
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
