import { NextResponse, type NextRequest } from "next/server";
import { CLIENT_ID, PKCE, cortexPublicUrl, pkce, publicUrl, redirectUri } from "@/lib/server/session";

/** Login initiation: PKCE and redirect to cortex login (via OIDC client). */
export function GET(req: NextRequest) {
  const p = pkce();
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(req),
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  });
  // Login page language matches the console language in this browser (OIDC `ui_locales`); without it, cortex checks Accept-Language.
  const lang = req.cookies.get("mb_lang")?.value;
  if (lang && /^[a-z]{2}$/.test(lang)) q.set("ui_locales", lang);
  const res = NextResponse.redirect(`${cortexPublicUrl()}/oauth/authorize?${q}`);
  res.cookies.set(PKCE, `${p.state}.${p.verifier}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: publicUrl(req).startsWith("https://"),
    path: "/auth",
    maxAge: 600,
  });
  return res;
}
