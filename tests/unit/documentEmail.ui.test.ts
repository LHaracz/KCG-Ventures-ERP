// @vitest-environment jsdom
// Document emails in the browser (invented data, example.test addresses):
// the Email button is hidden without Send document emails or access to the
// type, and disabled with a note when there's no sender address; the dialog
// keeps edits after a failed send, needs Send again for an emailed document,
// asks before sending unresolved placeholders and sends once; the Emailed
// chip; the Employees and roles checkbox shows and saves; the Business
// Profiles "Document emails" card is admin only and Reset keeps the copies.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ isAdmin: false, features: new Set<string>() }));
const fakeSb = vi.hoisted(() => ({
  auth: { getSession: async () => ({ data: { session: { access_token: "tok" } } }) },
  rpc: vi.fn(async () => ({ data: [] as unknown[], error: null })),
}));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({ me: { active: true, isAdmin: env.isAdmin }, has: (k: string) => env.isAdmin || env.features.has(k), hasAny: () => true, loading: false }),
}));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u1" }, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: fakeSb }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: ReactNode }) => children }));

import { EmailDocumentButton, EmailedChip } from "@/components/documentEmail/EmailDocument";
import { DocumentEmailsCard } from "@/components/documentEmail/DocumentEmailsCard";
import EmployeesPage from "@/app/employees/client-page";
import { toast } from "@/components/ui/Toast";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(el));
  for (let i = 0; i < 4; i++) await flush();
};
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  for (let i = 0; i < 3; i++) await flush();
};
const setValue = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let responder: (c: Call) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
const prepared = (over: Record<string, unknown> = {}) => ({
  from: "Example Goods Co. <orders@example.test>",
  sender: { name: "Example Goods Co.", address: "orders@example.test" },
  to: ["vendor@example.test"],
  bcc: ["orders@example.test", "owner@example.test"],
  subject: "Purchase order PO-2027-0003 from Example Goods Co.",
  body: "Hello Sample Supply Co.,\n\nDeliver by {expected_delivery_date}.",
  unresolved: ["expected_delivery_date"],
  attachment: { name: "PO-2027-0003 Sample Supply Co. 2027-01-05.pdf", size: 48_000, tooLarge: false },
  signature: ["Example Goods Co.", "(555) 010-0142"],
  last: null,
  ...over,
});

beforeEach(() => {
  env.isAdmin = false;
  env.features = new Set(["inventory.purchase_orders", "documents.send_emails"]);
  calls = [];
  fakeSb.rpc.mockReset();
  fakeSb.rpc.mockResolvedValue({ data: [], error: null });
  responder = (c) => {
    if (c.url.includes("only=sender")) return { status: 200, body: { sender: { name: "Example Goods Co.", address: "orders@example.test" } } };
    if (c.url.startsWith("/api/documents/email/prepare")) return { status: 200, body: prepared() };
    return { status: 200, body: { ok: true, to: "vendor@example.test", sent_at: "2027-01-05T15:00:00Z", duplicate: false } };
  };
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
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const sends = () => calls.filter((c) => c.url === "/api/documents/email/send");
const openDialog = async () => {
  await render(createElement(EmailDocumentButton, { docType: "purchase_order", docId: "po-1" }));
  await click(byTestId("email-document-button")!);
};

describe("the Email button", () => {
  it("is hidden without the permission, without access to the type, and on deleted documents", async () => {
    env.features = new Set(["inventory.purchase_orders"]);
    await render(createElement(EmailDocumentButton, { docType: "purchase_order", docId: "po-1" }));
    expect(byTestId("email-document-button")).toBeNull();
    env.features = new Set(["documents.send_emails"]);
    await render(createElement(EmailDocumentButton, { docType: "purchase_order", docId: "po-2" }));
    expect(byTestId("email-document-button")).toBeNull();
    env.features = new Set(["inventory.purchase_orders", "documents.send_emails"]);
    await render(createElement(EmailDocumentButton, { docType: "invoice", docId: "inv-1" })); // invoices: admins only
    expect(byTestId("email-document-button")).toBeNull();
    await render(createElement(EmailDocumentButton, { docType: "purchase_order", docId: "po-3", deleted: true }));
    expect(byTestId("email-document-button")).toBeNull();
    env.isAdmin = true;
    env.features = new Set();
    await render(createElement(EmailDocumentButton, { docType: "invoice", docId: "inv-2" }));
    expect(byTestId("email-document-button")).not.toBeNull();
  });

  it("is disabled with a note when the business has no sender address", async () => {
    responder = () => ({ status: 200, body: { sender: null } });
    await render(createElement(EmailDocumentButton, { docType: "purchase_order", docId: "po-1" }));
    expect((byTestId("email-document-button") as HTMLButtonElement).disabled).toBe(true);
    expect(byTestId("email-no-sender")!.textContent).toBe("Add a sender address in Business Profiles");
  });
});

describe("the dialog", () => {
  it("prefills, lists unresolved placeholders, asks before sending them, sends once and toasts", async () => {
    const ok = vi.spyOn(toast, "success");
    await openDialog();
    expect((document.querySelector('input[aria-label="From"]') as HTMLInputElement).value).toBe("Example Goods Co. <orders@example.test>");
    expect(byTestId("attachment-name")!.textContent).toBe("PO-2027-0003 Sample Supply Co. 2027-01-05.pdf");
    expect(byTestId("unresolved-list")!.textContent).toMatch(/\{expected_delivery_date\}/);
    // Untick one hidden copy.
    await click(document.querySelector('input[aria-label="Send a hidden copy to owner@example.test"]')!);
    await click(byTestId("send-button")!);
    expect(sends()).toHaveLength(0);
    expect(byTestId("confirm-unresolved")).not.toBeNull();
    expect(byTestId("send-button")!.textContent).toBe("Send anyway");
    // A double click sends once.
    await act(async () => {
      byTestId("send-button")!.click();
      byTestId("send-button")!.click();
    });
    for (let i = 0; i < 4; i++) await flush();
    expect(sends()).toHaveLength(1);
    const body = JSON.parse(String(sends()[0].init.body));
    expect(body).toMatchObject({ doc_type: "purchase_order", doc_id: "po-1", to: ["vendor@example.test"], bcc: ["orders@example.test"], send_again: false });
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
    expect(ok).toHaveBeenCalledWith("Email sent to vendor@example.test");
    expect(byTestId("email-dialog")).toBeNull();
  });

  it("keeps the edits after a failure and shows the error", async () => {
    responder = (c) =>
      c.url.includes("only=sender")
        ? { status: 200, body: { sender: { name: "x", address: "orders@example.test" } } }
        : c.url.startsWith("/api/documents/email/prepare")
          ? { status: 200, body: prepared({ body: "Hello", unresolved: [] }) }
          : { status: 502, body: { error: "That sender address's domain isn't verified in Resend. Ask an admin to check it.", code: "sender_not_verified" } };
    await openDialog();
    const subject = [...document.querySelectorAll("input")].find((i) => i.value.startsWith("Purchase order"))!;
    await setValue(subject, "Edited subject for this email");
    await setValue(document.querySelector("textarea")!, "Edited message");
    await click(byTestId("send-button")!);
    expect(byTestId("send-error")!.textContent).toMatch(/isn't verified in Resend/);
    expect(byTestId("email-dialog")).not.toBeNull();
    expect(subject.value).toBe("Edited subject for this email");
    expect(document.querySelector("textarea")!.value).toBe("Edited message");
    // The retry is a new attempt (new key).
    const k1 = JSON.parse(String(sends()[0].init.body)).idempotency_key;
    await click(byTestId("send-button")!);
    expect(JSON.parse(String(sends()[1].init.body)).idempotency_key).not.toBe(k1);
  });

  it("an already emailed document shows when and to whom, and needs Send again", async () => {
    responder = (c) =>
      c.url.includes("only=sender")
        ? { status: 200, body: { sender: { name: "x", address: "orders@example.test" } } }
        : c.url.startsWith("/api/documents/email/prepare")
          ? { status: 200, body: prepared({ body: "Hello", unresolved: [], last: { sent_at: "2027-01-05T15:00:00Z", sender_name: "Sam Example", first_recipient: "vendor@example.test" } }) }
          : { status: 200, body: { ok: true, to: "vendor@example.test", sent_at: "2027-01-06T15:00:00Z", duplicate: false } };
    await openDialog();
    expect(byTestId("last-emailed")!.textContent).toMatch(/Last emailed January 5, 2027 by Sam Example to vendor@example.test/);
    await click(byTestId("send-button")!);
    expect(sends()).toHaveLength(0);
    expect(document.body.textContent).toMatch(/Tick Send again/);
    const again = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim() === "Send again")!.querySelector("input")!;
    await click(again);
    await click(byTestId("send-button")!);
    expect(sends()).toHaveLength(1);
    expect(JSON.parse(String(sends()[0].init.body)).send_again).toBe(true);
  });

  it("the Emailed chip shows the last send", async () => {
    fakeSb.rpc.mockResolvedValue({ data: [{ sent_at: "2027-01-05T15:00:00Z", sender_name: "Sam Example", first_recipient: "vendor@example.test" }], error: null });
    await render(createElement(EmailedChip, { docType: "purchase_order", docId: "po-1" }));
    expect(byTestId("emailed-chip")!.textContent).toBe("Emailed January 5, 2027");
    expect(fakeSb.rpc).toHaveBeenCalledWith("emailed_status_for_document", { p_doc_type: "purchase_order", p_doc_id: "po-1" });
  });
});

describe("Employees and roles", () => {
  it("shows the Send document emails checkbox and saves it with the role", async () => {
    env.isAdmin = true;
    responder = (c) => {
      if (c.url === "/api/admin/employees") return { status: 200, body: { employees: [] } };
      if (c.url === "/api/admin/roles" && !c.init.body) return { status: 200, body: { roles: [] } };
      if (c.url === "/api/admin/activity") return { status: 200, body: { activity: [] } };
      if (c.url === "/api/admin/unrecognized") return { status: 200, body: { logins: [] } };
      return { status: 200, body: { role: { id: "r1" } } };
    };
    await render(createElement(EmployeesPage));
    await click([...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Roles")!);
    await click(button("New role")!);
    const box = document.querySelector('input[aria-label="Send document emails"]') as HTMLInputElement;
    expect(box).not.toBeNull();
    expect(box.checked).toBe(false);
    expect(box.closest("label")!.textContent).toMatch(/they also need access to the document itself/);
    await setValue(document.getElementById("role-name") as HTMLInputElement, "Buyer");
    await click(box);
    await click(button("Create role")!);
    const post = calls.find((c) => c.url === "/api/admin/roles" && c.init.method === "POST")!;
    expect(JSON.parse(String(post.init.body)).features).toEqual(["documents.send_emails"]);
  });
});

describe("Business Profiles › Document emails", () => {
  const templates = () => ({
    businesses: ["botaniqals", "minileaf"].map((b) => ({
      business_key: b,
      label: b === "botaniqals" ? "BotanIQals" : "MiniLeaf",
      signature: { business_name: "Example Goods Co.", phone: "(555) 010-0142", website: null },
      types: Object.fromEntries(
        ["invoice", "purchase_order", "line_sheet"].map((t) => [t, { sender_address: "orders@example.test", template: { subject: "Custom subject", body: "Custom body {nope}", bcc_addresses: ["owner@example.test"], saved: true, updated_at: "2027-01-05T15:00:00Z" } }]),
      ),
    })),
  });

  it("is admin only", async () => {
    await render(createElement(DocumentEmailsCard, { business: "botaniqals" }));
    expect(byTestId("document-emails-card")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("flags unknown placeholders, inserts chips, and Reset restores subject and message but keeps the copies", async () => {
    env.isAdmin = true;
    responder = (c) => {
      if (c.url === "/api/documents/email/templates" && c.init.method === "PUT") {
        const b = JSON.parse(String(c.init.body));
        return { status: 200, body: { template: { subject: b.subject, body: b.body, bcc_addresses: b.bcc_addresses, saved: true, updated_at: "2027-01-06T15:00:00Z" } } };
      }
      if (c.url === "/api/documents/email/templates") return { status: 200, body: templates() };
      return { status: 200, body: { rows: [{ id: "l1", created_at: "2027-01-05T15:00:00Z", doc_type: "purchase_order", doc_number: "PO-2027-0003", sender_name: "Sam Example", recipients: ["vendor@example.test"], hidden_copies: 1, status: "sent", error_code: null }] } };
    };
    await render(createElement(DocumentEmailsCard, { business: "botaniqals" }));
    expect(byTestId("unknown-placeholders")!.textContent).toMatch(/\{nope\}/);
    expect(byTestId("template-preview")!.querySelector('[data-testid="unresolved-mark"]')!.textContent).toBe("{nope}");
    expect(byTestId("email-log")!.textContent).toMatch(/PO-2027-0003.*Sam Example.*vendor@example.test/);
    // Add a copy address, then Reset: subject and body go back to the default, copies stay.
    await setValue(document.querySelector('input[aria-label="Add a copy address"]') as HTMLInputElement, "ops@example.test");
    await click(button("Add")!);
    await click(byTestId("reset-template")!);
    const subject = document.querySelector('[data-testid="document-emails-card"] input') as HTMLInputElement;
    expect(subject.value).toBe("Invoice {document_number} from {business_name}");
    expect(byTestId("bcc-list")!.textContent).toMatch(/owner@example\.test.*ops@example\.test/);
    // Chip inserts at the cursor.
    await act(async () => subject.focus());
    subject.setSelectionRange(0, 0);
    await click([...document.querySelectorAll('[data-testid="placeholder-chips"] button')].find((b) => b.textContent === "{due_date}")!);
    await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
    await click(byTestId("save-template")!);
    const put = JSON.parse(String(calls.find((c) => c.init.method === "PUT")!.init.body));
    expect(put).toMatchObject({ business_key: "botaniqals", doc_type: "invoice", bcc_addresses: ["owner@example.test", "ops@example.test"] });
    expect(put.body).toBe("Hi {contact_name},\n\nPlease find attached invoice {document_number} for {invoice_total}, due {due_date}.\n\nThank you for your business. Reply to this email with any questions.");
    expect(put.subject).toMatch(/\{due_date\}/);
  });
});
