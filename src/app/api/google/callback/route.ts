import { callerOf, guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { actorIdFor, withActor } from "@/lib/activity/actorDb";
import { exchangeCode } from "@/lib/google/api";
import { saveConnected } from "@/lib/google/connection";
import { GOOGLE_SCOPES, STATE_COOKIE, openState, safeError } from "@/lib/google/pure";
import { backToPage, configFromRequest } from "@/lib/google/routes";

/**
 * Google sends the admin back here (admin only). Checks the signed state
 * cookie (same state, same admin, not expired), exchanges the code with the
 * PKCE verifier, and stores the refresh token encrypted with the connected
 * account's email and granted scopes. Always returns to the page.
 */
export const dynamic = "force-dynamic";

function cookieValue(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const cfg = configFromRequest(request);
  if (!cfg.ok) return backToPage(request, "not_configured");
  const url = new URL(request.url);
  const finish = (result: string) => {
    const res = backToPage(request, result);
    res.cookies.set(STATE_COOKIE, "", { path: "/api/google", maxAge: 0 });
    return res;
  };
  const { user } = callerOf(request);
  const sealed = openState(cookieValue(request, STATE_COOKIE), cfg.config.key, { state: url.searchParams.get("state"), uid: user.id });
  if (!sealed) return finish("bad_state");
  if (url.searchParams.get("error")) return finish("denied");
  const code = url.searchParams.get("code");
  if (!code || !supabaseAdmin) return finish("failed");
  try {
    const t = await exchangeCode(cfg.config, code, sealed.verifier);
    if (!t.refreshToken) return finish("no_refresh_token");
    if (!t.scope.split(/\s+/).includes(GOOGLE_SCOPES[0])) return finish("scope_missing");
    await saveConnected(withActor(supabaseAdmin, actorIdFor(request)), cfg.config, { refreshToken: t.refreshToken, accessToken: t.accessToken, expiresIn: t.expiresIn, scope: t.scope, by: user.id });
    return finish("connected");
  } catch (e) {
    console.error(`[google] callback: ${safeError(e)}`);
    return finish("failed");
  }
}
