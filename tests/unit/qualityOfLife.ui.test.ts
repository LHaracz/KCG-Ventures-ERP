// @vitest-environment jsdom
// Quality-of-life pass, components: the tab title follows the page and the
// badge total, CopyButton (label, Copied feedback, fallback), StatusChip keeps
// each status's colors, Toast (kinds, errors persist, max 4), EmptyState
// (action only for feature holders, filtered variant), Skeleton (busy,
// reduced motion), the unsaved-changes guard (links, tab close, Stay/Leave),
// the "Filters applied" line, and the error / not-found / no-access screens.
// Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({
  pathname: "/fulfillments",
  counts: {} as Record<string, number>,
  features: new Set<string>(["inventory.purchase_orders"]),
  sidebar: {
    top: [{ key: "dash", label: "Dashboard", href: "/" }],
    groups: [
      {
        key: "f",
        label: "Fulfillment",
        items: [
          { key: "ful", label: "Fulfillments", href: "/fulfillments", badges: ["readyToShip"] },
          { key: "pick", label: "Pick List", href: "/fulfillments/pick-list", badges: ["pickList"] },
        ],
      },
    ],
  },
}));
vi.mock("next/navigation", () => ({ usePathname: () => env.pathname, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children),
}));
vi.mock("@/components/navBadgesClient", () => ({ useNavBadgeSnapshot: () => env.counts }));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({ me: { active: true, sidebar: env.sidebar }, has: (f: string) => env.features.has(f), hasAny: () => true, loading: false }),
}));
vi.mock("@/components/InstantProvider", () => ({
  useSupabase: () => ({ user: { id: "u1" }, supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }, isLoading: false }),
}));

import { TabTitle, usePageTitle } from "@/components/TabTitle";
import { CopyButton } from "@/components/ui/CopyButton";
import { CHIP_SHAPE, StatusChip } from "@/components/ui/StatusChip";
import { TOAST_DURATION_MS, Toaster, toast } from "@/components/ui/Toast";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useUnsavedChangesGuard, LEAVE_MESSAGE } from "@/components/ui/useUnsavedChangesGuard";
import { RestoredFiltersLine } from "@/components/ui/usePersistedFilters";
import { PoStatusChip } from "@/components/purchaseOrders/PoStatusChip";
import { StatusBadge } from "@/components/fulfillment/WarehouseUi";
import { PO_STATUS_CHIP, PO_STATUSES } from "@/lib/poTracking";
import { FULFILLMENT_STATUSES, fulfillmentStatusColor } from "@/lib/fulfillmentStatus";
import AppError from "@/app/error";
import NotFound from "@/app/not-found";
import { Forbidden } from "@/components/access/Forbidden";
import { CODE_RE } from "@/lib/errorReport";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  env.pathname = "/fulfillments";
  env.counts = {};
  document.title = "";
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  toast.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const render = async (el: ReactNode) => {
  await act(async () => root.render(el));
};
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel)!;
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
};

describe("tab title", () => {
  it("uses the sidebar page name and the badge total, and updates on navigation", async () => {
    env.counts = { readyToShip: 3, pickList: 4 };
    await render(createElement(TabTitle));
    expect(document.title).toBe("(7) Fulfillments · KCG Ventures ERP");
    env.pathname = "/fulfillments/pick-list";
    env.counts = {};
    await render(createElement(TabTitle, { key: "2" }));
    expect(document.title).toBe("Pick List · KCG Ventures ERP");
  });
  it("a detail page's label wins while it is open", async () => {
    window.history.replaceState(null, "", "/fulfillments/o1");
    env.pathname = "/fulfillments/o1";
    function Detail() {
      usePageTitle("Order #2663 · Fulfillments");
      return null;
    }
    await render(createElement("div", null, createElement(TabTitle), createElement(Detail)));
    expect(document.title).toBe("Order #2663 · Fulfillments · KCG Ventures ERP");
    await render(createElement("div", null, createElement(TabTitle)));
    expect(document.title).toBe("Fulfillments · KCG Ventures ERP");
  });
});

describe("CopyButton", () => {
  it("is labelled, copies exactly the shown text and says Copied for 1.5 s", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await render(createElement(CopyButton, { text: " #2663 ", what: "order number" }));
    const btn = q<HTMLButtonElement>('[data-testid="copy-button"]');
    expect(btn.getAttribute("aria-label")).toBe("Copy order number");
    await click(btn);
    expect(writeText).toHaveBeenCalledWith("#2663");
    expect(q('[data-testid="copy-tooltip"]').textContent).toBe("Copied");
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("Copied order number");
    await act(async () => vi.advanceTimersByTime(1600));
    expect(host.querySelector('[data-testid="copy-tooltip"]')).toBeNull();
  });
  it("falls back when the Clipboard API is missing, and hides until hover/focus in dense tables", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    await render(createElement(CopyButton, { text: "PO-0042", what: "PO number", reveal: "hover" }));
    const btn = q('[data-testid="copy-button"]');
    expect(btn.className).toContain("opacity-0");
    expect(btn.className).toContain("focus-visible:opacity-100");
    await click(btn);
    expect(exec).toHaveBeenCalledWith("copy");
    expect(q('[data-testid="copy-tooltip"]').textContent).toBe("Copied");
  });
  it("renders nothing for an empty value", async () => {
    await render(createElement(CopyButton, { text: "", what: "tracking number" }));
    expect(host.querySelector("button")).toBeNull();
  });
});

describe("StatusChip", () => {
  it("one shape; every PO and fulfillment status keeps its own colors and wording", async () => {
    for (const s of PO_STATUSES) {
      await render(createElement(PoStatusChip, { status: s }));
      const el = q("[data-po-status]");
      expect(el.className.startsWith(CHIP_SHAPE)).toBe(true);
      for (const c of PO_STATUS_CHIP[s].split(" ")) expect(el.classList.contains(c)).toBe(true);
    }
    for (const s of FULFILLMENT_STATUSES) {
      await render(createElement(StatusBadge, { status: s }));
      const el = q("span");
      expect(el.className.startsWith(CHIP_SHAPE)).toBe(true);
      for (const c of fulfillmentStatusColor(s).split(" ")) expect(el.classList.contains(c)).toBe(true);
    }
    await render(createElement(StatusChip, { label: "Open", colorClass: "bg-sky-100 text-fg" }));
    expect(q("span").textContent).toBe("Open");
  });
});

describe("Toast", () => {
  it("success and info fade, errors stay, announcements use status/alert, at most 4", async () => {
    vi.useFakeTimers();
    await render(createElement(Toaster));
    await act(async () => {
      toast.success("Saved");
      toast.error("Couldn't save");
    });
    expect(q('[role="status"]').textContent).toContain("Saved");
    expect(q('[role="alert"]').textContent).toContain("Couldn't save");
    await act(async () => vi.advanceTimersByTime(TOAST_DURATION_MS + 10));
    expect(host.textContent).not.toContain("Saved");
    expect(host.textContent).toContain("Couldn't save");
    await act(async () => {
      for (let i = 0; i < 6; i++) toast.info(`Note ${i}`);
    });
    expect(host.querySelectorAll('[data-testid="toast"]')).toHaveLength(4);
    expect(host.textContent).toContain("Couldn't save");
    await click(host.querySelector('[role="alert"] button[aria-label="Dismiss message"]')!);
    expect(host.textContent).not.toContain("Couldn't save");
  });
});

describe("EmptyState", () => {
  it("shows the action only to holders of the feature", async () => {
    await render(createElement(EmptyState, { message: "No purchase orders yet.", action: { label: "New purchase order", href: "/inventory/purchase-orders/new", feature: "inventory.purchase_orders" } }));
    expect(host.textContent).toContain("No purchase orders yet.");
    expect(q("a").getAttribute("href")).toBe("/inventory/purchase-orders/new");
    await render(createElement(EmptyState, { message: "No entries yet.", action: { label: "New Entry", href: "/x", feature: "compliance.logs" } }));
    expect(host.querySelector("a")).toBeNull();
  });
  it("the filtered variant offers Clear filters", async () => {
    const clear = vi.fn();
    await render(createElement(EmptyState, { variant: "filtered", onClearFilters: clear }));
    expect(host.textContent).toContain("No results match your filters.");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Clear filters")!);
    expect(clear).toHaveBeenCalled();
  });
});

describe("Skeleton", () => {
  it("is busy, says Loading to screen readers, and only animates when motion is allowed", async () => {
    await render(createElement(Skeleton, { variant: "table", rows: 3, columns: 4, label: "Loading orders" }));
    const el = q('[role="status"]');
    expect(el.getAttribute("aria-busy")).toBe("true");
    expect(el.textContent).toContain("Loading orders");
    const block = q('[data-testid="skeleton-block"]');
    expect(block.className).toContain("motion-safe:animate-pulse");
    expect(block.className).not.toMatch(/(^|\s)animate-pulse/);
    for (const variant of ["card", "detail"] as const) {
      await render(createElement(Skeleton, { variant }));
      expect(host.querySelectorAll('[data-testid="skeleton-block"]').length).toBeGreaterThan(0);
    }
  });
});

describe("unsaved-changes guard", () => {
  function Form() {
    const [text, setText] = useState("");
    const guard = useUnsavedChangesGuard(text !== "");
    return createElement(
      "div",
      null,
      guard.modal,
      createElement("input", { "data-testid": "field", value: text, onChange: (e: { target: { value: string } }) => setText(e.target.value) }),
      createElement("button", { "data-testid": "type", onClick: () => setText("changed") }, "type"),
      createElement("a", { href: "/inventory", "data-testid": "away" }, "Raw Materials"),
    );
  }
  const followed: string[] = [];
  const record = (e: MouseEvent) => {
    const a = (e.target as Element).closest("a");
    if (a && !e.defaultPrevented) followed.push(a.getAttribute("href")!);
    e.preventDefault(); // jsdom can't navigate
  };
  beforeEach(() => {
    followed.length = 0;
    document.addEventListener("click", record);
  });
  afterEach(() => document.removeEventListener("click", record));

  it("does nothing while the form is clean", async () => {
    await render(createElement(Form));
    await click(q('[data-testid="away"]'));
    expect(followed).toEqual(["/inventory"]);
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
  it("asks before following a link or closing the tab; Stay keeps you, Leave goes", async () => {
    await render(createElement(Form));
    await click(q('[data-testid="type"]'));
    const ev = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await click(q('[data-testid="away"]'));
    expect(followed).toEqual([]);
    expect(q('[data-testid="unsaved-message"]').textContent).toBe(LEAVE_MESSAGE);
    expect(LEAVE_MESSAGE).toBe("You have unsaved changes. Leave without saving?");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Stay")!);
    expect(host.querySelector('[data-testid="unsaved-message"]')).toBeNull();
    expect(followed).toEqual([]);
    await click(q('[data-testid="away"]'));
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Leave")!);
    expect(followed).toEqual(["/inventory"]);
  });
});

describe("remembered filters line", () => {
  it('says "Filters applied: …" with Reset', async () => {
    const reset = vi.fn();
    await render(createElement(RestoredFiltersLine, { summary: "Status Open, 100 rows per page", onReset: reset }));
    expect(q('[data-testid="filters-restored"]').textContent).toBe("Filters applied: Status Open, 100 rows per page. Reset");
    await click(q("button"));
    expect(reset).toHaveBeenCalled();
    await render(createElement(RestoredFiltersLine, { summary: null, onReset: reset }));
    expect(host.querySelector('[data-testid="filters-restored"]')).toBeNull();
  });
});

describe("error, not-found and no-access screens", () => {
  it("a server error shows the digest's first 8 characters, Try again and Back to Dashboard, never details", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const reset = vi.fn();
    const err = Object.assign(new Error("secret stack detail"), { digest: "9f8e7d6c5b4a" });
    await render(createElement(AppError, { error: err, reset }));
    expect(q('[data-testid="error-code"]').textContent).toBe("Reference code: 9F8E7D6C");
    expect(host.textContent).not.toContain("secret stack detail");
    expect(q('a[href="/"]').textContent).toBe("Back to Dashboard");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Try again")!);
    expect(reset).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a browser error gets a random code, sends it once, and still shows it when sending fails", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState(null, "", "/orders/5?email=x#top");
    const boom = new Error("Boom");
    await render(createElement(AppError, { error: boom, reset: () => undefined }));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    const code = q('[data-testid="error-code"]').textContent!.replace("Reference code: ", "");
    expect(code).toMatch(CODE_RE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/client-errors");
    expect(JSON.parse(String(init.body))).toEqual({ code, path: "/orders/5", message: "Boom" });
    await render(createElement(AppError, { error: boom, reset: () => undefined }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("not found and no access use the same friendly look", async () => {
    await render(createElement(NotFound));
    expect(host.textContent).toContain("We couldn't find that page");
    expect(q('a[href="/"]').textContent).toBe("Back to Dashboard");
    await render(createElement(Forbidden));
    expect(q('[data-testid="forbidden"]').textContent).toContain("You don't have access to this feature");
    expect(q('a[href="/"]').textContent).toBe("Back to Dashboard");
  });
});
