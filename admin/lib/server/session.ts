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

export type TokenRequestResult = { ok: true; t: TokenResponse } | { ok: false; status: number; body: unknown; timeout?: boolean };

export type RefreshOutcome = { ok: true; session: Session } | { ok: false; status: number; body: unknown; timeout?: boolean };

export const TOKEN_REQUEST_TIMEOUT_MS = 10_000;
export const REFRESH_GRACE_TTL_MS = 10_000;
export const REFRESH_GRACE_MAX = 500;

interface GraceEntry {
  session: Session;
  expiresAt: number;
  newRefreshHash: string;
}

const inflightRefreshes = new Map<string, Promise<RefreshOutcome>>();
const refreshGraceCache = new Map<string, GraceEntry>();
const revokedInflight = new Set<string>();

const hashRefreshToken = (refreshToken: string) => createHash("sha256").update(refreshToken).digest("hex");

const resolveTokenTimeoutMs = () => {
  const raw = Number(process.env.CORTEX_TOKEN_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : TOKEN_REQUEST_TIMEOUT_MS;
};

export function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

export async function tokenRequest(body: Record<string, string>, opts?: { timeoutMs?: number }): Promise<TokenRequestResult> {
  const timeoutMs = opts?.timeoutMs ?? resolveTokenTimeoutMs();
  try {
    const r = await fetch(`${cortexUrl()}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: CLIENT_ID, ...body }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await r.json().catch(() => ({}))) as unknown;
    return r.ok ? { ok: true, t: json as TokenResponse } : { ok: false, status: r.status, body: json };
  } catch (err) {
    if (isTimeoutError(err)) {
      return { ok: false, status: 504, timeout: true, body: { code: "upstream_timeout", message: "Token request timed out" } };
    }
    throw err;
  }
}

export const toSession = (t: TokenResponse): Session => ({ access: t.access_token, refresh: t.refresh_token, exp: Date.now() + t.expires_in * 1000 });

function pruneGraceCache(now: number) {
  for (const [k, v] of refreshGraceCache) {
    if (v.expiresAt <= now) refreshGraceCache.delete(k);
  }
  while (refreshGraceCache.size >= REFRESH_GRACE_MAX) {
    const oldest = refreshGraceCache.keys().next().value;
    if (oldest === undefined) break;
    refreshGraceCache.delete(oldest);
  }
}

/**
 * Single-flight refresh keyed by SHA-256 hash of the refresh token with a short bounded grace cache
 * (TTL <= 10s, max 500 entries) so parallel requests carrying the pre-rotation cookie do not trigger
 * duplicate `/oauth/token` rotations or false 401 logouts.
 */
export async function refreshSessionSingleFlight(
  refreshToken: string,
  opts?: { now?: () => number; ttlMs?: number; timeoutMs?: number },
): Promise<RefreshOutcome> {
  const nowFn = opts?.now ?? Date.now;
  const ttlMs = Math.min(REFRESH_GRACE_TTL_MS, Math.max(1, opts?.ttlMs ?? REFRESH_GRACE_TTL_MS));
  const key = hashRefreshToken(refreshToken);

  const cached = refreshGraceCache.get(key);
  if (cached) {
    if (cached.expiresAt > nowFn()) {
      // Refresh LRU position.
      refreshGraceCache.delete(key);
      refreshGraceCache.set(key, cached);
      return { ok: true, session: cached.session };
    }
    refreshGraceCache.delete(key);
  }

  const existing = inflightRefreshes.get(key);
  if (existing) return existing;

  revokedInflight.delete(key);
  const promise = (async (): Promise<RefreshOutcome> => {
    const r = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, { timeoutMs: opts?.timeoutMs });
    if (!r.ok) {
      return { ok: false, status: r.status, body: r.body, timeout: r.timeout };
    }
    const next = toSession(r.t);
    if (!revokedInflight.has(key)) {
      const now = nowFn();
      pruneGraceCache(now);
      refreshGraceCache.set(key, {
        session: next,
        expiresAt: now + ttlMs,
        newRefreshHash: hashRefreshToken(next.refresh),
      });
    }
    return { ok: true, session: next };
  })();

  inflightRefreshes.set(key, promise);
  try {
    return await promise;
  } finally {
    inflightRefreshes.delete(key);
    revokedInflight.delete(key);
  }
}

/** Evict any grace-cached refresh entries matching a logged-out refresh token (either old or newly rotated). */
export function evictRefreshGrace(refreshToken: string): void {
  const key = hashRefreshToken(refreshToken);
  if (inflightRefreshes.has(key)) revokedInflight.add(key);
  refreshGraceCache.delete(key);
  for (const [k, v] of refreshGraceCache) {
    if (v.newRefreshHash === key) refreshGraceCache.delete(k);
  }
}

/** Clear all in-memory refresh grace cache entries (for tests or full reset). */
export function clearRefreshGraceCache(): void {
  refreshGraceCache.clear();
  revokedInflight.clear();
}

export function getRefreshGraceCacheSize(): number {
  return refreshGraceCache.size;
}

/** Mutating request originated from the console page: CSRF tokens and Origin match. */
export function csrfOk(req: NextRequest): boolean {
  const cookie = req.cookies.get(CSRF)?.value;
  const header = req.headers.get("x-csrf-token");
  if (!cookie || !header || cookie !== header) return false;
  const origin = req.headers.get("origin");
  return !origin || origin === publicUrl(req) || origin === req.nextUrl.origin;
}
