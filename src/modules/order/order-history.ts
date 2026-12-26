import type {
  OrderStatus,
  OrderStatusHistoryEntry,
} from "./order.model.js";

type OrderWithHistory = {
  statusHistory?: OrderStatusHistoryEntry[];
};

export function createStatusHistoryEntry(
  status: OrderStatus,
  note?: string,
  changedAt: Date = new Date()
): OrderStatusHistoryEntry {
  const entry: OrderStatusHistoryEntry = {
    status,
    changedAt,
  };

  const trimmedNote = note?.trim();
  if (trimmedNote) {
    entry.note = trimmedNote;
  }

  return entry;
}

/**
 * Append a status history entry to an order document. Legacy orders created
 * before the history field existed may not have an array yet, so initialize it
 * when missing.
 */
export function appendOrderStatusHistory(
  order: OrderWithHistory,
  status: OrderStatus,
  note?: string,
  changedAt: Date = new Date()
): void {
  const entry = createStatusHistoryEntry(status, note, changedAt);

  if (Array.isArray(order.statusHistory)) {
    order.statusHistory.push(entry);
  } else {
    order.statusHistory = [entry];
  }
}
