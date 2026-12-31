import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { authorizationUrl, pkcePair, randomToken, sealState, STATE_COOKIE, STATE_TTL_MS } from "@/lib/google/pure";
import { backToPage, configFromRequest } from "@/lib/google/routes";

/**
 * Starts connecting Google (admin only): OAuth authorization code flow with
 * PKCE, offline access and a consent prompt, scope drive.file only. The
 * state, PKCE verifier and the admin's id go in a signed, short-lived,
 * httpOnly cookie that the callback checks. Missing settings: back to the
 * page with "not configured", never an error page.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const cfg = configFromRequest(request);
  if (!cfg.ok) return backToPage(request, "not_configured");
  const { user } = callerOf(request);
  const state = randomToken(24);
  const { verifier, challenge } = pkcePair();
  const res = NextResponse.redirect(authorizationUrl(cfg.config, state, challenge), 303);
  res.cookies.set(STATE_COOKIE, sealState({ state, verifier, uid: user.id, exp: Date.now() + STATE_TTL_MS }, cfg.config.key), {
    httpOnly: true,
    secure: new URL(request.url).protocol === "https:",
    sameSite: "lax",
    path: "/api/google",
    maxAge: Math.floor(STATE_TTL_MS / 1000),
  });
  return res;
}
