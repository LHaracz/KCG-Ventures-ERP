/**
 * The order rules the fulfillment pages list by, in one place, so the
 * sidebar's count badges always equal what the pages show.
 *
 * - Pick List: orders waiting to be picked (status Preparing Shipment).
 *   Flagged ones are hidden unless the page's "include flagged" is on.
 * - Ready to ship: past picking and not yet fulfilled (picked, label
 *   generated, label printed), and not flagged.
 * - Open flagged: flagged and not fulfilled (unflagging resolves a flag).
 */
import type { FulfillmentStatus } from "@/lib/fulfillmentStatus";

export type QueueOrder = { status: FulfillmentStatus | string; isFlagged: boolean };

/** Past picking, not yet fulfilled (what Shipping Assignments shows). */
export function isPastPickingNotFulfilled(o: QueueOrder): boolean {
  return o.status === "picked" || o.status === "label_generated" || o.status === "label_printed";
}

/** On the Pick List: waiting to be picked; flagged ones only when the page includes them. */
export function isOnPickList(o: QueueOrder, opts: { includeFlagged?: boolean } = {}): boolean {
  return o.status === "preparing_shipment" && (!!opts.includeFlagged || !o.isFlagged);
}

/** Flagged and waiting to be picked (the Pick List's "flagged, hidden" count). */
export function isFlaggedAwaitingPick(o: QueueOrder): boolean {
  return o.status === "preparing_shipment" && o.isFlagged;
}

export function isReadyToShip(o: QueueOrder): boolean {
  return isPastPickingNotFulfilled(o) && !o.isFlagged;
}

export function isOpenFlagged(o: QueueOrder): boolean {
  return o.isFlagged && o.status !== "fulfilled";
}

export type QueueCounts = { pickList: number; readyToShip: number; flagged: number };

export function queueCounts(orders: QueueOrder[]): QueueCounts {
  let pickList = 0;
  let readyToShip = 0;
  let flagged = 0;
  for (const o of orders) {
    if (isOnPickList(o)) pickList++;
    if (isReadyToShip(o)) readyToShip++;
    if (isOpenFlagged(o)) flagged++;
  }
  return { pickList, readyToShip, flagged };
}
