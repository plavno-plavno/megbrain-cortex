import { NextResponse, type NextRequest } from "next/server";
import { clearSession, cortexUrl, csrfOk, publicUrl, readSession } from "@/lib/server/session";

/** Logout: cortex session is revoked and cookies are cleared. */
export async function POST(req: NextRequest) {
  if (!csrfOk(req)) return NextResponse.json({ code: "csrf" }, { status: 403 });
  const s = readSession(req);
  if (s) await fetch(`${cortexUrl()}/api/v1/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${s.access}` } }).catch(() => undefined);
  const res = NextResponse.json({ ok: true, next: `${publicUrl(req)}/` });
  clearSession(res);
  return res;
}
