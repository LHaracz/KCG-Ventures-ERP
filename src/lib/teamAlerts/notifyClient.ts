/**
 * After a flag is saved: ask the server to send the team alert email. Fire
 * and forget with keepalive, so leaving the page right away doesn't cancel
 * it; the result and any error are ignored (the daily digest is the backstop).
 */
type SessionSource = { auth: { getSession: () => Promise<{ data: { session: { access_token?: string } | null } }> } };

export function notifyOrderFlagged(supabase: SessionSource, orderId: string): void {
  void (async () => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) return;
      await fetch(`/api/fulfillments/${encodeURIComponent(orderId)}/flag-notify`, {
        method: "POST",
        keepalive: true,
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
    } catch {
      // Ignored on purpose.
    }
  })();
}
