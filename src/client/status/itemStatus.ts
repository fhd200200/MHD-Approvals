import type { ApprovalsApi, RequestDetail } from "../api";
import type { RequestTarget } from "../review/useRecordRequest";

/** What the item status column shows for one line item. */
export interface ItemStatusView {
  /** English text (translated by the caller). */
  text: string;
  color: string;
}

const ITEM: Record<string, ItemStatusView> = {
  pending: { text: "Pending", color: "processing" },
  approved: { text: "Approved", color: "success" },
  rejected: { text: "Rejected", color: "error" },
};

/**
 * The status of one line item of a request, or null when the row is not one of its
 * items (another collection, a whole-record request, an item added since). While the
 * request is returned or withdrawn, undecided items show that instead of "Pending".
 */
export function itemStatusOf(
  detail: RequestDetail | null | undefined,
  collectionName: string | undefined,
  itemKey: string | number | undefined,
): ItemStatusView | null {
  if (!detail || detail.mode !== "items" || itemKey === undefined || itemKey === null) return null;
  if (detail.itemsCollection && collectionName && detail.itemsCollection !== collectionName) {
    return null;
  }
  const item = detail.items.find((i) => String(i.key) === String(itemKey));
  if (!item) return null;
  if (item.status === "pending" && detail.status === "returned") {
    return { text: "Returned", color: "warning" };
  }
  if (item.status === "pending" && detail.status === "withdrawn") {
    return { text: "Withdrawn", color: "default" };
  }
  return ITEM[item.status] ?? { text: item.status, color: "default" };
}

/** The key of a request target, for caching. */
export function targetKey(t: RequestTarget): string | null {
  if (t.requestId !== undefined) return `id:${t.requestId}`;
  if (t.collectionName && t.sourceKey !== undefined && t.sourceKey !== null) {
    return `record:${t.collectionName}\u0000${String(t.sourceKey)}`;
  }
  return null;
}

/**
 * Loads each request once for all the cells of a table (by id, or the record's latest
 * request), until `clear()`. A request the reader may not see resolves to null.
 */
export class RequestCache {
  private cache = new Map<string, Promise<RequestDetail | null>>();

  constructor(private readonly api: ApprovalsApi) {}

  get(target: RequestTarget): Promise<RequestDetail | null> {
    const key = targetKey(target);
    if (!key) return Promise.resolve(null);
    let promise = this.cache.get(key);
    if (!promise) {
      promise = this.load(target).catch(() => null);
      this.cache.set(key, promise);
    }
    return promise;
  }

  clear() {
    this.cache.clear();
  }

  private async load(t: RequestTarget): Promise<RequestDetail | null> {
    if (t.requestId !== undefined) return this.api.get(t.requestId);
    const { latest } = await this.api.eligibility(
      t.collectionName as string,
      t.sourceKey as string,
    );
    return latest ? this.api.get(latest.id) : null;
  }
}
