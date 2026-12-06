"use client";

/**
 * Warns before unsaved changes are lost, only while the form is dirty:
 * - closing the tab or reloading (beforeunload);
 * - clicking any same-origin link inside the app, sidebar included (a
 *   capturing click handler, registered only while dirty): "You have unsaved
 *   changes. Leave without saving?" with Stay / Leave, in the existing modal;
 * - the browser Back button, best effort (a placeholder history entry; Back
 *   lands on it and asks).
 * release() lets the page navigate itself after a successful save or a
 * confirmed cancel without asking.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Modal } from "@/components/fulfillment/WarehouseUi";
import { isDirty, isGuardedLinkClick } from "@/lib/dirty";

export const LEAVE_MESSAGE = "You have unsaved changes. Leave without saving?";
const GUARD_STATE = "__kcgUnsavedGuard";

export function useUnsavedChangesGuard(isDirty: boolean): { modal: ReactNode; release: () => void; confirmLeave: () => Promise<boolean> } {
  const [released, setReleased] = useState(false);
  const [pending, setPending] = useState<null | { kind: "link"; anchor: HTMLAnchorElement } | { kind: "back" } | { kind: "ask"; resolve: (ok: boolean) => void }>(null);
  // Once clean again, the next change is guarded again.
  if (!isDirty && released) setReleased(false);
  const active = isDirty && !released;
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // Tab close / reload.
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [active]);

  // In-app links (capture phase: runs before Next's Link handler).
  useEffect(() => {
    if (!active) return;
    const onClick = (e: MouseEvent) => {
      if (!activeRef.current) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      if (!isGuardedLinkClick(e, { href: a.href, target: a.target, hasDownload: a.hasAttribute("download") }, window.location)) return;
      e.preventDefault();
      e.stopPropagation();
      setPending({ kind: "link", anchor: a });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [active]);

  // Back button (best effort).
  useEffect(() => {
    if (!active) return;
    const state = (window.history.state ?? {}) as Record<string, unknown>;
    if (!state[GUARD_STATE]) window.history.pushState({ ...state, [GUARD_STATE]: true }, "", window.location.href);
    const onPop = () => {
      if (!activeRef.current) return;
      const now = (window.history.state ?? {}) as Record<string, unknown>;
      if (now[GUARD_STATE]) return;
      setPending({ kind: "back" });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [active]);

  const release = useCallback(() => {
    activeRef.current = false;
    setReleased(true);
  }, []);

  const confirmLeave = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        if (!activeRef.current) return resolve(true);
        setPending({ kind: "ask", resolve });
      }),
    [],
  );

  const stay = () => {
    if (pending?.kind === "back") {
      const s = (window.history.state ?? {}) as Record<string, unknown>;
      window.history.pushState({ ...s, [GUARD_STATE]: true }, "", window.location.href);
    }
    if (pending?.kind === "ask") pending.resolve(false);
    setPending(null);
  };
  const leave = () => {
    const p = pending;
    setPending(null);
    activeRef.current = false;
    setReleased(true);
    if (!p) return;
    if (p.kind === "link") {
      // Follow the same link again (now unguarded) so the app's own link handling runs.
      if (p.anchor.isConnected) p.anchor.click();
      else window.location.assign(p.anchor.href);
    } else if (p.kind === "back") {
      window.history.back();
    } else {
      p.resolve(true);
    }
  };

  const modal = pending ? (
    <Modal title="Unsaved changes" onClose={stay}>
      <p className="text-sm text-fg" data-testid="unsaved-message">
        {LEAVE_MESSAGE}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={stay} autoFocus className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted">
          Stay
        </button>
        <button type="button" onClick={leave} className="rounded-md bg-red-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-800">
          Leave
        </button>
      </div>
    </Modal>
  ) : null;

  return { modal, release, confirmLeave };
}

/**
 * Whether an open form has changed since it opened. openKey is null while the
 * form is closed; a new key (another record) takes a new starting point.
 */
export function useDirtySince<T>(value: T, openKey: string | null): boolean {
  const [base, setBase] = useState<{ key: string | null; value: T }>({ key: openKey, value });
  if (base.key !== openKey) setBase({ key: openKey, value });
  return openKey !== null && base.key === openKey && isDirty(value, base.value);
}
