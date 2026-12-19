import { NextResponse, type NextRequest } from "next/server";
import { clearSession, cortexUrl, csrfOk, evictRefreshGrace, publicUrl, readSession, TOKEN_REQUEST_TIMEOUT_MS } from "@/lib/server/session";

/** Logout: cortex session is revoked, grace cache entries are evicted, and cookies are cleared. */
export async function POST(req: NextRequest) {
  if (!csrfOk(req)) return NextResponse.json({ code: "csrf" }, { status: 403 });
  const s = readSession(req);
  if (s) {
    evictRefreshGrace(s.refresh);
    await fetch(`${cortexUrl()}/api/v1/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.access}` },
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    }).catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true, next: `${publicUrl(req)}/` });
  clearSession(res);
  return res;
}
