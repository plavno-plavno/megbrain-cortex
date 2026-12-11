import { createHash, randomBytes } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

/**
 * Console session (admin-console, task 11.2). cortex tokens live only in `HttpOnly` cookies and on the Next server:
 * page scripts cannot access them. Mutating requests are protected by double-submit CSRF token
 * (`mb_csrf` cookie + `x-csrf-token` header) and `Origin` verification.
 */
export const CLIENT_ID = "megabrain-admin";
export const SESSION = "mb_session";
export const CSRF = "mb_csrf";
export const PKCE = "mb_pkce";

export const cortexUrl = () => (process.env.CORTEX_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
/** Browser-visible cortex URL (for login redirects). */
export const cortexPublicUrl = () => (process.env.CORTEX_PUBLIC_URL ?? cortexUrl()).replace(/\/+$/, "");
export const publicUrl = (req: NextRequest) => (process.env.ADMIN_PUBLIC_URL ?? req.nextUrl.origin).replace(/\/+$/, "");
export const redirectUri = (req: NextRequest) => `${publicUrl(req)}/auth/callback`;

export interface Session {
  access: string;
  refresh: string;
  /** Access token expiration time, ms. */
  exp: number;
}

const secure = (req: NextRequest) => publicUrl(req).startsWith("https://");

export function readSession(req: NextRequest): Session | null {
  const raw = req.cookies.get(SESSION)?.value;
  if (!raw) return null;
  try {
    const s = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Session;
    return typeof s.access === "string" && typeof s.refresh === "string" ? s : null;
  } catch {
    return null;
  }
}

export function writeSession(req: NextRequest, res: NextResponse, s: Session) {
  res.cookies.set(SESSION, Buffer.from(JSON.stringify(s)).toString("base64url"), {
    httpOnly: true,
    sameSite: "lax",
    secure: secure(req),
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  if (!req.cookies.get(CSRF)?.value)
    res.cookies.set(CSRF, randomBytes(24).toString("base64url"), { httpOnly: false, sameSite: "strict", secure: secure(req), path: "/" });
}

export function clearSession(res: NextResponse) {
  res.cookies.set(SESSION, "", { path: "/", maxAge: 0 });
  res.cookies.set(CSRF, "", { path: "/", maxAge: 0 });
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url"), state: randomBytes(16).toString("base64url") };
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export async function tokenRequest(body: Record<string, string>): Promise<{ ok: true; t: TokenResponse } | { ok: false; status: number; body: unknown }> {
  const r = await fetch(`${cortexUrl()}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID, ...body }),
  });
  const json = (await r.json().catch(() => ({}))) as unknown;
  return r.ok ? { ok: true, t: json as TokenResponse } : { ok: false, status: r.status, body: json };
}

export const toSession = (t: TokenResponse): Session => ({ access: t.access_token, refresh: t.refresh_token, exp: Date.now() + t.expires_in * 1000 });

/** Mutating request originated from the console page: CSRF tokens and Origin match. */
export function csrfOk(req: NextRequest): boolean {
  const cookie = req.cookies.get(CSRF)?.value;
  const header = req.headers.get("x-csrf-token");
  if (!cookie || !header || cookie !== header) return false;
  const origin = req.headers.get("origin");
  return !origin || origin === publicUrl(req) || origin === req.nextUrl.origin;
}
