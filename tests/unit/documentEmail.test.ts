// Document emails (pure), invented data and example.test addresses:
// placeholders per type, defaults with nothing unresolved, filling (unknown
// and empty placeholders stay visible), HTML escaping, header injection,
// address rules and limits (BCC included), which hidden copies may go out,
// the attachment name and Resend error codes.
import { describe, expect, it } from "vitest";
import {
  BCC_MAX,
  DEFAULT_TEMPLATES,
  EMAIL_DOC_TYPES,
  PLACEHOLDERS,
  RECIPIENTS_MAX,
  SUBJECT_MAX,
  cleanLine,
  errorCodeOf,
  fillPlaceholders,
  fromHeader,
  isValidAddress,
  longNyDate,
  paragraphs,
  parseAddresses,
  renderHtml,
  renderText,
  sampleValues,
  selectBcc,
  unknownPlaceholders,
  unresolvedIn,
  validateBccList,
  validateSend,
  validateTemplate,
} from "@/lib/documentEmail/pure";
import { attachmentName } from "@/lib/documentEmail/attachment";
import { FEATURES } from "@/lib/access/catalog";

const sig = { business_name: "Example Goods Co.", phone: "(555) 010-0142", website: "https://www.example.test" };

describe("placeholders", () => {
  it("one list: the shared ones everywhere, {document_number} only where the type has a number", () => {
    const keys = (t: (typeof EMAIL_DOC_TYPES)[number]) => PLACEHOLDERS[t].map((p) => p.key);
    for (const t of EMAIL_DOC_TYPES) expect(keys(t)).toEqual(expect.arrayContaining(["business_name", "sender_phone", "sender_website"]));
    expect(keys("invoice")).toEqual(["business_name", "sender_phone", "sender_website", "document_number", "contact_name", "company_name", "invoice_total", "due_date", "payment_instructions"]);
    expect(keys("purchase_order")).toEqual(["business_name", "sender_phone", "sender_website", "document_number", "vendor_name", "po_total", "expected_delivery_date"]);
    expect(keys("line_sheet")).toEqual(["business_name", "sender_phone", "sender_website", "retailer_name", "line_sheet_date", "terms"]);
  });

  it("fills known values; unknown and empty ones stay as written and are listed once", () => {
    const r = fillPlaceholders("Hi {contact_name}, {due_date} {nope} {contact_name} {vendor_name}", { contact_name: "Alex Sample", due_date: "  " }, "invoice");
    expect(r.text).toBe("Hi Alex Sample, {due_date} {nope} Alex Sample {vendor_name}");
    expect(r.unresolved).toEqual(["due_date", "nope", "vendor_name"]);
    expect(unknownPlaceholders("{vendor_name} {po_total} {zzz}", "purchase_order")).toEqual(["zzz"]);
    expect(unknownPlaceholders("{document_number}", "line_sheet")).toEqual(["document_number"]);
    expect(unresolvedIn("Sent {due_date} and {due_date}")).toEqual(["due_date"]);
  });

  it("the defaults use only their type's placeholders and leave nothing unresolved with sample data", () => {
    for (const t of EMAIL_DOC_TYPES) {
      const d = DEFAULT_TEMPLATES[t];
      expect(unknownPlaceholders(d.subject + d.body, t)).toEqual([]);
      const s = fillPlaceholders(d.subject, sampleValues(t), t);
      const b = fillPlaceholders(d.body, sampleValues(t), t);
      expect([...s.unresolved, ...b.unresolved]).toEqual([]);
      expect(s.text).not.toMatch(/[{}]/);
      expect(validateTemplate({ subject: d.subject, body: d.body, bcc_addresses: [] }).errors).toEqual({});
    }
  });

  it("long dates in New York, January 5, 2027 style", () => {
    expect(longNyDate("2027-01-06T03:30:00Z")).toBe("January 5, 2027");
    expect(longNyDate("2027-01-06T05:30:00Z")).toBe("January 6, 2027");
  });
});

describe("rendering", () => {
  it("escapes everything in the HTML (no user HTML, no images, no links added) and keeps a text version", () => {
    const body = `Hello <b>there</b> & "friends"\nline two\n\n<img src="https://tracker.example.test/p.gif"><script>alert(1)</script>`;
    const html = renderHtml(body, { ...sig, business_name: "A <Co> & 'Sons'" });
    expect(html).not.toMatch(/<b>|<img|<script|<a /);
    expect(html).toContain("Hello &lt;b&gt;there&lt;/b&gt; &amp; &quot;friends&quot;<br>line two");
    expect(html).toContain("&lt;img src=&quot;https://tracker.example.test/p.gif&quot;&gt;");
    expect(html).toContain("A &lt;Co&gt; &amp; &#39;Sons&#39;");
    expect(html.match(/<p /g)).toHaveLength(2);
    expect(html).toContain('name="viewport"');
    const text = renderText(body, sig);
    expect(text.endsWith("--\nExample Goods Co.\n(555) 010-0142\nhttps://www.example.test\n")).toBe(true);
    expect(paragraphs("a\n\n\n b \n\nc")).toEqual(["a", "b", "c"]);
  });

  it("header injection: line breaks never reach the subject, names or addresses", () => {
    expect(cleanLine("Invoice 7\r\nBcc: someone@example.test")).toBe("Invoice 7 Bcc: someone@example.test");
    expect(fromHeader('Evil"\r\nBcc: x@example.test <', "orders@example.test")).toBe("Evil Bcc: x@example.test <orders@example.test>");
    expect(parseAddresses("a@example.test\r\nBcc: b@example.test")).toEqual(["a@example.test", "Bcc:", "b@example.test"]);
    const { value, errors } = validateSend({ to: "a@example.test\r\nBcc: b@example.test", cc: "", bcc: [], subject: "Hi\nthere", body: "x" }, []);
    expect(errors.to).toMatch(/Bcc: isn't a valid/);
    expect(value.subject).toBe("Hi there");
  });
});

describe("addresses and limits", () => {
  it("validates addresses", () => {
    for (const ok of ["a@example.test", "first.last+tag@sub.example.test"]) expect(isValidAddress(ok)).toBe(true);
    for (const bad of ["", "a", "a@b", "a b@example.test", "<a@example.test>", "a@example.test,b@example.test", `${"x".repeat(250)}@example.test`]) expect(isValidAddress(bad)).toBe(false);
    expect(parseAddresses(" a@example.test; b@example.test ,A@EXAMPLE.TEST ")).toEqual(["a@example.test", "b@example.test"]);
  });

  it("needs one valid To; at most 10 addresses in all, BCC included; subject and body limits", () => {
    expect(validateSend({ to: "", cc: "", bcc: [], subject: "s", body: "b" }, []).errors.to).toBe("Add at least one recipient.");
    expect(validateSend({ to: "a@example.test", cc: "nope", bcc: [], subject: "s", body: "b" }, []).errors.cc).toMatch(/nope/);
    const many = Array.from({ length: 8 }, (_, i) => `p${i}@example.test`);
    const tpl = ["x1@example.test", "x2@example.test", "x3@example.test"];
    expect(validateSend({ to: many, cc: "", bcc: tpl.slice(0, 2), subject: "s", body: "b" }, tpl).errors).toEqual({});
    expect(validateSend({ to: many, cc: "", bcc: tpl, subject: "s", body: "b" }, tpl).errors.recipients).toMatch(`at most ${RECIPIENTS_MAX}`);
    expect(validateSend({ to: "a@example.test", cc: "", bcc: [], subject: "x".repeat(SUBJECT_MAX + 1), body: "b" }, []).errors.subject).toMatch(/200/);
    expect(validateSend({ to: "a@example.test", cc: "", bcc: [], subject: "s", body: "x".repeat(10_001) }, []).errors.body).toMatch(/10,000/);
    expect(validateSend({ to: "a@example.test", cc: "a@example.test", bcc: [], subject: "s", body: "b" }, []).value.cc).toEqual([]);
  });

  it("the saved copy list: up to 5 valid, unique addresses", () => {
    expect(validateBccList(["a@example.test", "A@example.test"]).list).toEqual(["a@example.test"]);
    expect(validateBccList(["nope"]).error).toMatch(/nope/);
    expect(validateBccList(Array.from({ length: BCC_MAX + 1 }, (_, i) => `c${i}@example.test`)).error).toMatch(/at most 5/);
    expect(validateTemplate({ subject: " Hi\n", body: " x ", bcc_addresses: Array.from({ length: 6 }, (_, i) => `c${i}@example.test`) }).errors).toEqual({ bcc_addresses: "Add at most 5 copy addresses." });
  });

  it("hidden copies: only from the saved list, minus the unticked ones", () => {
    const tpl = ["Owner@example.test", "ops@example.test"];
    expect(selectBcc(tpl, ["owner@example.test"])).toEqual({ bcc: ["Owner@example.test"], notAllowed: [] });
    expect(selectBcc(tpl, [])).toEqual({ bcc: [], notAllowed: [] });
    expect(selectBcc(tpl, ["ops@example.test", "stranger@example.test"])).toEqual({ bcc: ["ops@example.test"], notAllowed: ["stranger@example.test"] });
    expect(validateSend({ to: "a@example.test", cc: "", bcc: ["stranger@example.test"], subject: "s", body: "b" }, tpl).errors.bcc).toMatch(/only go to the addresses saved/);
  });
});

describe("attachment, errors and the permission", () => {
  it("names the attachment like the Drive archive's first version", () => {
    expect(attachmentName("invoice", "INV-2027-0007", "Sample Corner Market", "2027-01-05")).toBe("INV-2027-0007 Sample Corner Market 2027-01-05.pdf");
    expect(attachmentName("purchase_order", "PO-2027-0003", "Sample Supply Co.", "2027-01-05")).toMatch(/^PO-2027-0003 Sample Supply Co.? 2027-01-05\.pdf$/);
    expect(attachmentName("line_sheet", "Spring sheet", "Sample Corner Market", "2027-01-05")).toBe("Line Sheet Sample Corner Market 2027-01-05.pdf");
  });

  it("maps Resend errors to short codes with no personal data", () => {
    expect(errorCodeOf({ name: "validation_error", message: "The example.test domain is not verified. Please add and verify your domain" })).toBe("sender_not_verified");
    expect(errorCodeOf({ name: "invalid_api_key", message: "API key is invalid" })).toBe("sender_not_verified");
    expect(errorCodeOf({ name: "rate_limit_exceeded", message: "Too many requests" })).toBe("resend_rate_limited");
    expect(errorCodeOf({ name: "validation_error", message: "Invalid `to` field: jane@example.test" })).toBe("validation_error");
    expect(errorCodeOf({ message: "boom jane@example.test" })).toBe("send_failed");
    expect(errorCodeOf(null)).toBe("send_failed");
  });

  it("the permission is in the catalog with the specced label and help", () => {
    const f = FEATURES.find((x) => x.key === "documents.send_emails")!;
    expect(f).toMatchObject({ label: "Send document emails", assignable: true, group: "Inventory" });
    expect(f.description).toBe("Can email invoices, purchase orders and line sheets to customers and vendors (they also need access to the document itself)");
    expect(f.key).toMatch(/^[a-z_]+\.[a-z_]+$/);
  });
});
