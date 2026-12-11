import { NextResponse, type NextRequest } from "next/server";
import { PKCE, publicUrl, redirectUri, toSession, tokenRequest, writeSession } from "@/lib/server/session";

/** Login callback: exchanges the code for a cortex session and stores it in an HttpOnly cookie. */
export async function GET(req: NextRequest) {
  const fail = (reason: string) => {
    const res = NextResponse.redirect(`${publicUrl(req)}/?error=${encodeURIComponent(reason)}`);
    res.cookies.set(PKCE, "", { path: "/auth", maxAge: 0 });
    return res;
  };
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const [expected, verifier] = (req.cookies.get(PKCE)?.value ?? "").split(".");
  if (req.nextUrl.searchParams.get("error")) return fail(req.nextUrl.searchParams.get("error") ?? "denied");
  if (!code || !state || !verifier || state !== expected) return fail("state");
  const r = await tokenRequest({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri(req) });
  if (!r.ok) return fail("token");
  const res = NextResponse.redirect(`${publicUrl(req)}/`);
  res.cookies.set(PKCE, "", { path: "/auth", maxAge: 0 });
  writeSession(req, res, toSession(r.t));
  return res;
}
