import type { ApprovalsApi, ListView, RequestDetail } from "../api";
import { decisionItemKeys } from "../review/logic";

/** Tabs of the "Approval requests" block. */
export const LIST_VIEWS: Array<{ key: ListView; label: string }> = [
  { key: "pending", label: "Waiting for me" },
  { key: "mine", label: "Submitted by me" },
  { key: "involved", label: "Involving me" },
  { key: "all", label: "All" },
];

export type ListColumn =
  | "number"
  | "title"
  | "process"
  | "status"
  | "currentStep"
  | "initiator"
  | "createdAt"
  | "completedAt";

/** Columns of the block's table (labels are translated by the caller). */
export const LIST_COLUMNS: Array<{ key: ListColumn; label: string }> = [
  { key: "number", label: "Request no." },
  { key: "title", label: "Title" },
  { key: "process", label: "Approval process" },
  { key: "status", label: "Status" },
  { key: "currentStep", label: "Current step" },
  { key: "initiator", label: "Submitted by" },
  { key: "createdAt", label: "Submitted at" },
  { key: "completedAt", label: "Completed at" },
];

/** What the UI editor can change on the block. */
export interface ListSettings {
  /** Tabs shown, in this order (the first one opens). */
  views: ListView[];
  /** Columns shown, in this order. */
  columns: ListColumn[];
  pageSize: number;
  /** The search box and filters. */
  search: boolean;
  /** Approve or reject several requests at once, on "Waiting for me". */
  bulk: boolean;
}

export const DEFAULT_LIST_SETTINGS: ListSettings = {
  views: ["pending", "mine", "involved", "all"],
  columns: ["number", "title", "process", "status", "currentStep", "initiator", "createdAt"],
  pageSize: 20,
  search: true,
  bulk: false,
};

const PAGE_SIZES = [10, 20, 50, 100];

/** Saved settings made safe: known values only, no duplicates, at least one tab and column. */
export function normalizeSettings(saved: Partial<ListSettings> | undefined): ListSettings {
  const pick = <T extends string>(values: unknown, known: readonly T[], fallback: T[]): T[] => {
    if (!Array.isArray(values)) return fallback;
    const list = [...new Set(values.filter((v): v is T => known.includes(v as T)))];
    return list.length ? list : fallback;
  };
  const d = DEFAULT_LIST_SETTINGS;
  return {
    views: pick(
      saved?.views,
      LIST_VIEWS.map((v) => v.key),
      d.views,
    ),
    columns: pick(
      saved?.columns,
      LIST_COLUMNS.map((c) => c.key),
      d.columns,
    ),
    pageSize: PAGE_SIZES.includes(Number(saved?.pageSize)) ? Number(saved?.pageSize) : d.pageSize,
    search: typeof saved?.search === "boolean" ? saved.search : d.search,
    bulk: typeof saved?.bulk === "boolean" ? saved.bulk : d.bulk,
  };
}

/** The item keys to send when deciding a whole request, or null when the reader cannot. */
export function bulkItemKeys(detail: RequestDetail): string[] | undefined | null {
  if (detail.status !== "in_review" || detail.permissions.decidableItemKeys.length === 0) {
    return null;
  }
  return decisionItemKeys(detail);
}

export interface BulkResult {
  done: number[];
  skipped: number[];
  failed: Array<{ id: number; message: string }>;
}

/**
 * Approves or rejects each request (everything the reader may decide on it), one after
 * the other with its current version. Requests the reader can no longer decide are
 * skipped; errors are collected rather than stopping the rest.
 */
export async function decideMany(
  api: ApprovalsApi,
  ids: number[],
  decision: "approve" | "reject",
  comment?: string,
): Promise<BulkResult> {
  const result: BulkResult = { done: [], skipped: [], failed: [] };
  for (const id of ids) {
    try {
      const detail = await api.get(id);
      const keys = bulkItemKeys(detail);
      if (keys === null) {
        result.skipped.push(id);
        continue;
      }
      await api.decide(id, detail.version, decision, keys, comment);
      result.done.push(id);
    } catch (error) {
      result.failed.push({ id, message: (error as { message?: string }).message ?? "Failed" });
    }
  }
  return result;
}

/** The start and end of the chosen days, in the reader's time zone, as ISO date-times. */
export function dayRange(from?: Date | null, to?: Date | null) {
  const start = from ? new Date(from.getFullYear(), from.getMonth(), from.getDate()) : null;
  const end = to ? new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999) : null;
  return {
    ...(start ? { submittedFrom: start.toISOString() } : {}),
    ...(end ? { submittedTo: end.toISOString() } : {}),
  };
}
