/**
 * The Google connection (server, service role): saving the encrypted
 * refresh token, getting an access token (refreshed as needed and kept only
 * in memory), marking "needs reconnect" when Google rejects the grant, and
 * disconnecting. Never logs or returns a token to a client.
 */
import { GoogleAuthError, driveAccountEmail, refreshAccessToken, revokeToken } from "./api";
import { decryptToken, encryptToken, safeError, type GoogleConfig } from "./pure";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export type ConnectionStatus = "connected" | "needs_reconnect" | "disconnected";
export type ConnectionRow = {
  account_email: string | null;
  granted_scopes: string | null;
  encrypted_refresh_token: string | null;
  token_iv: string | null;
  status: ConnectionStatus;
  last_error: string | null;
  connected_by: string | null;
  connected_at: string | null;
  updated_at: string;
  archive_purchase_orders: boolean;
  archive_invoices: boolean;
  archive_line_sheets: boolean;
};
/** What the page may see: no token columns. */
export type PublicConnection = Omit<ConnectionRow, "encrypted_refresh_token" | "token_iv">;

const COLS =
  "account_email, granted_scopes, encrypted_refresh_token, token_iv, status, last_error, connected_by, connected_at, updated_at, archive_purchase_orders, archive_invoices, archive_line_sheets";

export async function loadConnection(db: Db): Promise<ConnectionRow | null> {
  const { data, error } = await db.from("google_connection").select(COLS).eq("id", 1).maybeSingle();
  if (error) throw new Error(`Could not read the Google connection: ${error.message}`);
  return (data as ConnectionRow | null) ?? null;
}
export function publicConnection(c: ConnectionRow | null): PublicConnection | null {
  if (!c) return null;
  const { encrypted_refresh_token: _t, token_iv: _i, ...rest } = c;
  void _t;
  void _i;
  return rest;
}

async function update(db: Db, patch: Record<string, unknown>) {
  const { error } = await db.from("google_connection").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", 1);
  if (error) throw new Error(`Could not update the Google connection: ${error.message}`);
}

// Access token kept in memory per server instance (never stored).
let cached: { token: string; expiresAt: number; iv: string } | null = null;
export function clearAccessTokenCache() {
  cached = null;
}

/** Saves a new grant (encrypted) and the account it belongs to. */
export async function saveConnected(db: Db, c: GoogleConfig, g: { refreshToken: string; accessToken: string; expiresIn: number; scope: string; by: string }) {
  const email = await driveAccountEmail(g.accessToken).catch(() => null);
  const enc = encryptToken(g.refreshToken, c.key);
  await update(db, {
    encrypted_refresh_token: enc.ciphertext,
    token_iv: enc.iv,
    account_email: email,
    granted_scopes: g.scope,
    status: "connected",
    last_error: null,
    connected_by: g.by,
    connected_at: new Date().toISOString(),
  });
  cached = { token: g.accessToken, expiresAt: Date.now() + Math.max(60, g.expiresIn - 60) * 1000, iv: enc.iv };
  return { email };
}

/** An access token, or null when not connected (or Google no longer accepts the grant: then "needs reconnect"). */
export async function getAccessToken(db: Db, c: GoogleConfig, now = Date.now()): Promise<string | null> {
  const row = await loadConnection(db);
  if (!row || row.status !== "connected" || !row.encrypted_refresh_token || !row.token_iv) return null;
  if (cached && cached.iv === row.token_iv && cached.expiresAt > now) return cached.token;
  let refresh: string;
  try {
    refresh = decryptToken(row.encrypted_refresh_token, row.token_iv, c.key);
  } catch {
    await update(db, { status: "needs_reconnect", last_error: "The saved Google grant can't be read (the encryption key changed). Reconnect." });
    return null;
  }
  try {
    const t = await refreshAccessToken(c, refresh);
    cached = { token: t.accessToken, expiresAt: now + Math.max(60, t.expiresIn - 60) * 1000, iv: row.token_iv };
    return t.accessToken;
  } catch (e) {
    if (e instanceof GoogleAuthError && e.code === "invalid_grant") {
      cached = null;
      await update(db, { status: "needs_reconnect", last_error: "Google no longer accepts the saved grant. Reconnect." });
      return null;
    }
    throw new Error(safeError(e));
  }
}

/** Revokes the grant at Google (best effort), deletes the stored token and marks it disconnected. Files in Drive stay. */
export async function disconnect(db: Db, c: GoogleConfig | null): Promise<void> {
  const row = await loadConnection(db);
  if (row?.encrypted_refresh_token && row.token_iv && c) {
    try {
      await revokeToken(decryptToken(row.encrypted_refresh_token, row.token_iv, c.key));
    } catch {
      // Unreadable token: nothing to revoke; it is deleted below anyway.
    }
  }
  cached = null;
  await update(db, { encrypted_refresh_token: null, token_iv: null, status: "disconnected", last_error: null });
}

export async function setArchiveToggles(db: Db, t: { archive_purchase_orders: boolean; archive_invoices: boolean; archive_line_sheets: boolean }) {
  await update(db, t);
}
