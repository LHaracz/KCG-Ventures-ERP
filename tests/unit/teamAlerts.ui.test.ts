// @vitest-environment jsdom
// Team alert emails in the browser (invented data, example.test addresses):
// the Notification Settings card is hidden from non-admins; for admins it
// loads, validates, saves (Save disabled while saving, toast), guards unsaved
// changes, sends a test (and shows the once-a-minute limit), shows the last
// digest and the last 10 results, and never shows the sender's key. The order
// page's flag save is unchanged and asks for the email afterwards, fire and
// forget with keepalive.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ isAdmin: true }));
const fakeUser = vi.hoisted(() => ({ id: "u-admin" }));
const fakeSb = vi.hoisted(() => ({
  auth: { getSession: async () => ({ data: { session: { access_token: "tok" } } }) },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
}));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: { isAdmin: env.isAdmin }, has: () => true, hasAny: () => true, loading: false }) }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: ReactNode }) => children }));

import { TeamAlertsCard } from "@/components/teamAlerts/TeamAlertsCard";
import NotificationSettingsPage from "@/app/settings/notifications/client-page";
import { toast } from "@/components/ui/Toast";
import { LEAVE_MESSAGE } from "@/components/ui/useUnsavedChangesGuard";
import { notifyOrderFlagged } from "@/lib/teamAlerts/notifyClient";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(el));
  await flush();
  await flush();
};
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const typeInto = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let responder: (c: Call) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
const settings = { recipient_email: "team@example.test", enabled: true, send_flagged: true, send_reorder: true, send_expiry: false, send_aging: true, updated_at: "2026-12-20T12:00:00Z" };
const logRows = Array.from({ length: 10 }, (_, i) => ({ id: `l${i}`, alert_type: i === 0 ? "digest" : "flagged", subject_key: i === 0 ? "2026-12-20" : `#26${i}@2026-12-20T1${i % 10}:00:00.000Z`, sent_at: `2026-12-20T1${i % 10}:00:00Z`, result: i === 3 ? "failed" : i === 4 ? "skipped_rate_limit" : "sent", error: null }));

beforeEach(() => {
  env.isAdmin = true;
  calls = [];
  responder = (c) => (c.init.method === "PUT" ? { status: 200, body: { settings: JSON.parse(String(c.init.body)) } } : { status: 200, body: { settings, log: logRows, lastDigestAt: "2026-12-20T12:31:00Z" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const c = { url, init };
      calls.push(c);
      const r = await responder(c);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    }),
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Team alert emails card", () => {
  it("is hidden from non-admins (and loads nothing)", async () => {
    env.isAdmin = false;
    await render(createElement(TeamAlertsCard));
    expect(host.innerHTML).toBe("");
    expect(calls).toEqual([]);
    await render(createElement(NotificationSettingsPage));
    expect(host.querySelector('[data-testid="team-alerts-card"]')).toBeNull();
  });

  it("admins see the settings, helper text, last digest and the last 10 results, never the sender's key", async () => {
    await render(createElement(NotificationSettingsPage));
    const card = host.querySelector('[data-testid="team-alerts-card"]')!;
    expect(card.querySelector("h2")!.textContent).toBe("Team alert emails");
    expect(calls[0].url).toBe("/api/team-alerts");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(card.querySelector<HTMLInputElement>('[role="switch"]')!.checked).toBe(true);
    expect(card.querySelector<HTMLInputElement>('[name="recipient_email"]')!.value).toBe("team@example.test");
    expect(card.textContent).toContain("Use a shared address such as a Google Group so adding people is managed in Google.");
    expect([...card.querySelectorAll('fieldset input[type="checkbox"]')].map((c) => [(c as HTMLInputElement).name, (c as HTMLInputElement).checked])).toEqual([
      ["send_flagged", true],
      ["send_reorder", true],
      ["send_expiry", false],
      ["send_aging", true],
    ]);
    expect(card.textContent).toContain("Last digest sent: 12/20/2026, 7:31 AM (New York)");
    const items = [...card.querySelectorAll('[data-testid="team-alerts-log"] li')].map((li) => li.textContent);
    expect(items).toHaveLength(10);
    expect(items[0]).toContain("Daily digest · 2026-12-20 · Sent");
    expect(items[3]).toContain("Failed");
    expect(items[4]).toContain("Skipped (hourly limit)");
    expect(card.textContent).not.toMatch(/RESEND|api key|re_/i);
  });

  it("validates, saves with Save disabled while saving and a toast", async () => {
    const ok = vi.spyOn(toast, "success").mockImplementation(() => 0);
    await render(createElement(TeamAlertsCard));
    const email = host.querySelector<HTMLInputElement>('[name="recipient_email"]')!;
    await typeInto(email, "team@");
    await click(button("Save team alerts"));
    expect(host.textContent).toContain("Enter a valid email address.");
    expect(calls.filter((c) => c.init.method === "PUT")).toHaveLength(0);
    await typeInto(email, "");
    await click(button("Save team alerts"));
    expect(host.textContent).toContain("Add the recipient address before turning team alerts on.");

    let release: () => void = () => undefined;
    responder = (c) =>
      c.init.method === "PUT"
        ? new Promise((r) => (release = () => r({ status: 200, body: { settings: JSON.parse(String(c.init.body)) } })))
        : { status: 200, body: { settings, log: [], lastDigestAt: null } };
    await typeInto(email, "group@example.test");
    await click(button("Save team alerts"));
    expect(button("Saving…").disabled).toBe(true);
    const put = calls.find((c) => c.init.method === "PUT")!;
    expect(JSON.parse(String(put.init.body))).toEqual({ recipient_email: "group@example.test", enabled: true, send_flagged: true, send_reorder: true, send_expiry: false, send_aging: true });
    await act(async () => release());
    await flush();
    expect(ok).toHaveBeenCalledWith("Team alert settings saved.");
    expect(button("Save team alerts").disabled).toBe(false);
  });

  it("warns before leaving with unsaved changes", async () => {
    await render(createElement(TeamAlertsCard));
    const a = document.createElement("a");
    a.href = "/inventory";
    a.addEventListener("click", (e) => e.preventDefault());
    document.body.appendChild(a);
    await click(a);
    expect(document.body.textContent).not.toContain(LEAVE_MESSAGE);
    await click(host.querySelector('[name="send_aging"]')!);
    expect(host.textContent).toContain("Unsaved changes");
    await click(a);
    expect(document.body.textContent).toContain(LEAVE_MESSAGE);
    a.remove();
  });

  it("sends a test email, and shows the once-a-minute limit", async () => {
    const ok = vi.spyOn(toast, "success").mockImplementation(() => 0);
    const err = vi.spyOn(toast, "error").mockImplementation(() => 0);
    await render(createElement(TeamAlertsCard));
    responder = (c) => (c.url === "/api/team-alerts/test" ? { status: 200, body: { ok: true } } : { status: 200, body: { settings, log: [], lastDigestAt: null } });
    await click(button("Send test email"));
    expect(calls.some((c) => c.url === "/api/team-alerts/test" && c.init.method === "POST")).toBe(true);
    expect(ok).toHaveBeenCalledWith("Test email sent to team@example.test.");
    responder = (c) => (c.url === "/api/team-alerts/test" ? { status: 429, body: { error: "One test a minute. Try again in 42 seconds." } } : { status: 200, body: { settings, log: [], lastDigestAt: null } });
    await click(button("Send test email"));
    expect(err).toHaveBeenCalledWith("One test a minute. Try again in 42 seconds.");
  });
});

describe("the order page's flag save", () => {
  it("asks for the email after a successful save, fire and forget with keepalive", async () => {
    responder = () => ({ status: 204, body: null });
    notifyOrderFlagged(fakeSb, "gid://shopify/Order/1");
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/fulfillments/gid%3A%2F%2Fshopify%2FOrder%2F1/flag-notify");
    expect(calls[0].init).toMatchObject({ method: "POST", keepalive: true, headers: { Authorization: "Bearer tok" } });
    expect(calls[0].init.body).toBeUndefined(); // nothing from the client
  });
  it("ignores failures completely", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    expect(() => notifyOrderFlagged(fakeSb, "o-1")).not.toThrow();
    await flush();
  });
  it("the flag write itself is unchanged, and the email is requested only after it succeeds", () => {
    const src = readFileSync("src/app/fulfillments/[orderId]/client-page.tsx", "utf8");
    const start = src.indexOf("const handleSubmitFlag");
    const block = src.slice(start, src.indexOf("const handleUnflag"));
    expect(block).toContain(`await supabase.from("order_status").upsert(
        {
          shopify_order_id: orderId,
          is_flagged: true,
          flagged_reason: reason,
          flagged_at: nowIso,
          // The database records the signed-in employee's name and account.
          flagged_by: me?.fullName ?? null,
          updated_at: nowIso,
        },
        { onConflict: "shopify_order_id" },
      );
      if (error) throw new Error(error.message);
      notifyOrderFlagged(supabase, orderId);`);
    expect(block.match(/notifyOrderFlagged/g)).toHaveLength(1);
    expect(block.indexOf("notifyOrderFlagged")).toBeLessThan(block.indexOf("catch (err"));
  });
});
