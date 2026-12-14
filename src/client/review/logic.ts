import type {
  AmendmentRow,
  RecordStatus,
  RequestDetail,
  RequestEvent,
  RequestStatus,
} from "../api";
import { STATUS_TEXT } from "../submit/options";

export type ReviewAction =
  "approve" | "reject" | "return" | "withdraw" | "cancel" | "amend" | "discardAmendment";

/** Actions the reader may take now, from the server's `permissions` (never re-derived). */
export function availableActions(detail: RequestDetail): ReviewAction[] {
  const p = detail.permissions;
  if (detail.status === "approved" || detail.status === "partially_approved") {
    const actions: ReviewAction[] = [];
    if (p.canAmend) actions.push("amend");
    if (p.canDiscardAmendment) actions.push("discardAmendment");
    if (p.canCancel) actions.push("cancel");
    return actions;
  }
  // A returned amendment: its submitter may send it again, or discard it (the server checks).
  if (detail.status === "returned") {
    const open = amendmentOf(detail);
    return open?.status === "open" && p.canResubmit ? ["discardAmendment"] : [];
  }
  if (detail.status !== "in_review") return [];
  const actions: ReviewAction[] = [];
  if (p.decidableItemKeys.length > 0) actions.push("approve", "reject");
  if (p.canReturn) actions.push("return");
  if (p.canWithdraw) actions.push("withdraw");
  return actions;
}

export interface Turn {
  names: string[];
  /** done: every reviewer of the turn finished; now: it is their turn; later: still to come. */
  state: "done" | "now" | "later";
}

/** The turns of a "sequence" step, in order, from the reviewers' turn and task. */
export function stepTurns(step: RequestDetail["steps"][number]): Turn[] {
  const groups = new Map<number, Array<{ name: string; task: string | null }>>();
  for (const r of step.reviewers) {
    const tier = r.tier ?? 0;
    groups.set(tier, [...(groups.get(tier) ?? []), { name: r.name, task: r.task }]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, reviewers]) => ({
      names: reviewers.map((r) => r.name),
      state: reviewers.some((r) => r.task === "pending")
        ? ("now" as const)
        : reviewers.every((r) => r.task === "done")
          ? ("done" as const)
          : ("later" as const),
    }));
}

/** Reject, return, cancel and amend need a comment (the server enforces it too). */
export function commentRequired(action: ReviewAction): boolean {
  return action === "reject" || action === "return" || action === "cancel" || action === "amend";
}

/** The amendment this request submits (an amendment's request), if any. */
export function amendmentOf(detail: RequestDetail): AmendmentRow | undefined {
  if (detail.amendmentId === null || detail.amendmentId === undefined) return undefined;
  return detail.amendments?.find((a) => a.id === detail.amendmentId);
}

/** The open amendment of this approved request, if any. */
export function openAmendmentOn(detail: RequestDetail): AmendmentRow | undefined {
  return detail.amendments?.find((a) => a.status === "open" && a.baseRequestId === detail.id);
}

/** The amendment whose changes this request shows: the one it submits, or the one open on it. */
export function shownAmendment(detail: RequestDetail): AmendmentRow | undefined {
  return amendmentOf(detail) ?? openAmendmentOn(detail);
}

/**
 * Item keys sent with a decision: none for whole-record requests; for line items,
 * the chosen keys limited to those the reader may decide, or all of those.
 */
export function decisionItemKeys(detail: RequestDetail, chosen?: string[]): string[] | undefined {
  if (detail.mode !== "items") return undefined;
  const decidable = detail.permissions.decidableItemKeys;
  if (!chosen) return decidable;
  const allowed = new Set(decidable);
  return chosen.map(String).filter((k) => allowed.has(k));
}

export const STATUS_COLOR: Record<RequestStatus, string> = {
  in_review: "processing",
  approved: "success",
  partially_approved: "warning",
  rejected: "error",
  returned: "warning",
  withdrawn: "default",
  cancelled: "magenta",
};

export const RECORD_STATUS_COLOR: Record<RecordStatus, string> = {
  ...STATUS_COLOR,
  in_amendment: "gold",
};

export interface TimelineEntry {
  key: string;
  color: "blue" | "green" | "red" | "orange" | "gray";
  /** English text (translation key); `{{step}}` and `{{count}}` are filled from params. */
  text: string;
  params: { step?: string; count?: number; revision?: number };
  actor: string | null;
  comment: string | null;
  createdAt: string;
}

function stepTitle(detail: RequestDetail, index: number | null | undefined): string {
  if (index === null || index === undefined) return "";
  return detail.steps[index]?.title || `#${index + 1}`;
}

function entry(detail: RequestDetail, e: RequestEvent): Omit<TimelineEntry, "key"> {
  const base = {
    actor: e.actor?.name ?? null,
    comment: e.comment,
    createdAt: e.createdAt,
  };
  const data = e.data ?? {};
  switch (e.type) {
    case "submitted":
    case "resubmitted": {
      // A workflow submits in the initiator's name.
      const workflow = data.via === "workflow";
      const again = e.type === "resubmitted";
      return {
        ...base,
        color: "blue",
        text: workflow
          ? again
            ? "Submitted again by a workflow"
            : "Submitted by a workflow"
          : again
            ? "Submitted again"
            : "Submitted",
        params: {},
      };
    }
    case "decided": {
      const approve = data.decision === "approve";
      const count = Array.isArray(data.itemKeys) ? data.itemKeys.length : 0;
      const items = detail.mode === "items" && count > 0;
      return {
        ...base,
        color: approve ? "green" : "red",
        text: approve
          ? items
            ? "Items approved at {{step}}: {{count}}"
            : "Approved at {{step}}"
          : items
            ? "Items rejected at {{step}}: {{count}}"
            : "Rejected at {{step}}",
        params: { step: stepTitle(detail, e.stepIndex), ...(items ? { count } : {}) },
      };
    }
    case "advanced":
      return {
        ...base,
        color: "blue",
        text: "Moved to {{step}}",
        params: { step: stepTitle(detail, e.stepIndex) },
      };
    case "returned":
      return { ...base, color: "orange", text: "Returned for changes", params: {} };
    case "withdrawn":
      return { ...base, color: "gray", text: "Withdrawn", params: {} };
    case "cancelled":
      return { ...base, color: "red", text: "Approval cancelled", params: {} };
    case "amendment_started":
      return {
        ...base,
        color: "orange",
        text: "Amendment R{{revision}} requested",
        params: { revision: revisionOf(data) },
      };
    case "amendment_applied":
      return {
        ...base,
        color: "green",
        text: "Amendment R{{revision}} approved",
        params: { revision: revisionOf(data) },
      };
    case "amendment_restored": {
      const how = (data.amendment as { how?: string } | undefined)?.how;
      return {
        ...base,
        color: "gray",
        text:
          how === "rejected"
            ? "Amendment R{{revision}} rejected: the record was set back to this version"
            : how === "withdrawn"
              ? "Amendment R{{revision}} withdrawn: the record was set back to this version"
              : "Amendment R{{revision}} discarded: the record was set back to this version",
        params: { revision: revisionOf(data) },
      };
    }
    case "completed": {
      const status = data.status as RequestStatus;
      return {
        ...base,
        color: status === "approved" ? "green" : status === "rejected" ? "red" : "orange",
        text: STATUS_TEXT[status] ?? String(status),
        params: {},
      };
    }
    default:
      return { ...base, color: "gray", text: String(e.type), params: {} };
  }
}

function revisionOf(data: Record<string, unknown>): number | undefined {
  const revision = (data.amendment as { revision?: unknown } | undefined)?.revision;
  return typeof revision === "number" ? revision : undefined;
}

/** The request's events as timeline entries, oldest first. */
export function timeline(detail: RequestDetail): TimelineEntry[] {
  return detail.events.map((e, i) => ({ key: `${i}`, ...entry(detail, e) }));
}
