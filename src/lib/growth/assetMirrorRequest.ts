/**
 * After a save that changes an asset (new upload, rename, category, archive
 * or restore, bulk changes): ask the server to sync the Drive mirror.
 * Fire-and-forget (keepalive); never waits, never throws, never changes the
 * save. The server does nothing while the mirror is off.
 */
import { supabase } from "@/lib/supabaseClient";

export const ASSET_MIRROR_SYNC_PATH = "/api/google/asset-mirror/sync";

export function requestAssetMirrorSync(): void {
  try {
    void supabase.auth
      .getSession()
      .then(({ data }) => {
        const token = data.session?.access_token;
        if (!token) return;
        return fetch(ASSET_MIRROR_SYNC_PATH, { method: "POST", keepalive: true, headers: { Authorization: `Bearer ${token}` } });
      })
      .catch(() => undefined);
  } catch {
    // Never reaches the save.
  }
}

/** Marketing Hub API paths whose saves change an asset (not uploads in progress, links to view, or thumbnails). */
export const assetPathSyncs = (path: string) =>
  /^\/api\/growth\/marketing\/assets(\/finalize|\/bulk|\/[0-9a-f-]{36})?$/.test(path.split("?")[0]);
