/**
 * Google HTTP calls (OAuth token, revoke, Drive). fetch is replaceable in
 * tests. Tokens are passed in and never logged.
 */
import { GOOGLE_REVOKE_URL, GOOGLE_TOKEN_URL, type GoogleConfig } from "./pure";

type Fetch = typeof fetch;
let doFetch: Fetch = (...a) => fetch(...a);
/** Tests: replace the network. */
export function setGoogleFetchForTests(f: Fetch | null) {
  doFetch = f ?? ((...a) => fetch(...a));
}
export const gfetch: Fetch = (...a) => doFetch(...a);

export class GoogleAuthError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }
}
export class GoogleHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GoogleHttpError";
  }
}

async function tokenCall(body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await gfetch(GOOGLE_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = String(json.error ?? `http_${res.status}`);
    throw new GoogleAuthError(`Google refused the request (${code}).`, code);
  }
  return json;
}

export type CodeExchange = { accessToken: string; refreshToken: string | null; expiresIn: number; scope: string };
export async function exchangeCode(c: GoogleConfig, code: string, verifier: string): Promise<CodeExchange> {
  const j = await tokenCall({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri, grant_type: "authorization_code", code_verifier: verifier });
  return { accessToken: String(j.access_token ?? ""), refreshToken: j.refresh_token ? String(j.refresh_token) : null, expiresIn: Number(j.expires_in ?? 3600), scope: String(j.scope ?? "") };
}

export async function refreshAccessToken(c: GoogleConfig, refreshToken: string): Promise<{ accessToken: string; expiresIn: number }> {
  const j = await tokenCall({ refresh_token: refreshToken, client_id: c.clientId, client_secret: c.clientSecret, grant_type: "refresh_token" });
  return { accessToken: String(j.access_token ?? ""), expiresIn: Number(j.expires_in ?? 3600) };
}

/** Best effort: Google revokes the grant. */
export async function revokeToken(token: string): Promise<boolean> {
  try {
    const res = await gfetch(GOOGLE_REVOKE_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString() });
    return res.ok;
  } catch {
    return false;
  }
}

/** The connected account's email (Drive's about, allowed with drive.file). */
export async function driveAccountEmail(accessToken: string): Promise<string | null> {
  const res = await gfetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return null;
  const j = (await res.json().catch(() => ({}))) as { user?: { emailAddress?: string } };
  return j.user?.emailAddress ?? null;
}
