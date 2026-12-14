import { ApprovalError } from "./errors";
import type { RequestStatus, UserId } from "./types";

export interface HistoryEntry {
  id: string;
  processId: string;
  initiatorId: UserId;
  status: RequestStatus;
  /** Monotonic sequence assigned by the database; never rely on UUID or timestamp order. */
  sequence: number;
}

/** An amendment of the record that is open: its approved request was reopened for changes. */
export interface OpenAmendment {
  id: string;
  /** The user who requested it: only they submit it. */
  actorId: UserId;
  /** The approved request it amends. */
  baseRequestId: string;
}

export type SubmitDecision =
  | { kind: "new" }
  | {
      kind: "resubmit";
      previousRequestId: string;
      processId: string;
      /** Set when the request it replaces amends an approved request. */
      amendmentId?: string;
    }
  | { kind: "amendment"; amendmentId: string; previousRequestId: string; processId: string };

/**
 * Decides whether a source record may be submitted, from that record's full
 * approval history (across every process).
 *
 * - No history: a new submission.
 * - Any approved / partially approved request blocks forever, and so does a cancelled one
 *   (it was approved, then cancelled: the record is closed).
 * - An in-review request blocks.
 * - Latest returned / rejected / withdrawn: only its original submitter may
 *   submit again, through the same process; the new request is linked to it.
 * - An open amendment (the approved request was reopened for changes): only the user who
 *   requested it submits it, through the approved request's process; the new request is
 *   linked to the record's latest request. Returned, it is submitted again as usual.
 */
export function submissionPolicy(
  history: readonly HistoryEntry[],
  userId: UserId,
  processId: string,
  amendment: OpenAmendment | null = null,
): SubmitDecision {
  if (amendment) return amendmentPolicy(history, userId, processId, amendment);
  if (history.length === 0) return { kind: "new" };
  if (history.some((h) => h.status === "approved" || h.status === "partially_approved")) {
    throw new ApprovalError("ALREADY_APPROVED", "This record has already been approved.");
  }
  if (history.some((h) => h.status === "cancelled")) {
    throw new ApprovalError(
      "ALREADY_CANCELLED",
      "This record's approval was cancelled. It cannot be submitted again.",
    );
  }
  if (history.some((h) => h.status === "in_review")) {
    throw new ApprovalError("SUBMISSION_ACTIVE", "This record is already in review.");
  }
  const latest = history.reduce((a, b) => (b.sequence > a.sequence ? b : a));
  if (latest.initiatorId !== userId) {
    throw new ApprovalError(
      "RESUBMIT_NOT_ALLOWED",
      "Only the original submitter can submit this record again.",
    );
  }
  if (latest.processId !== processId) {
    throw new ApprovalError(
      "RESUBMIT_NOT_ALLOWED",
      "This record must be submitted again through its original process.",
      { processId: latest.processId },
    );
  }
  return { kind: "resubmit", previousRequestId: latest.id, processId: latest.processId };
}

function amendmentPolicy(
  history: readonly HistoryEntry[],
  userId: UserId,
  processId: string,
  amendment: OpenAmendment,
): SubmitDecision {
  if (history.some((h) => h.status === "in_review")) {
    throw new ApprovalError("SUBMISSION_ACTIVE", "This record is already in review.");
  }
  if (amendment.actorId !== userId) {
    throw new ApprovalError(
      "RESUBMIT_NOT_ALLOWED",
      "Only the user who requested the amendment can submit it.",
    );
  }
  const base = history.find((h) => h.id === amendment.baseRequestId);
  const latest = history.reduce<HistoryEntry | null>(
    (a, b) => (a === null || b.sequence > a.sequence ? b : a),
    null,
  );
  if (!base || !latest) {
    throw new ApprovalError("NOT_FOUND", "The approved request of this amendment was not found.");
  }
  if (base.processId !== processId) {
    throw new ApprovalError(
      "RESUBMIT_NOT_ALLOWED",
      "This amendment must be submitted through the process of its approved request.",
      { processId: base.processId },
    );
  }
  // Returned to the submitter: submitted again, linked to the returned request.
  if (latest.id !== base.id && latest.status === "returned") {
    return {
      kind: "resubmit",
      previousRequestId: latest.id,
      processId,
      amendmentId: amendment.id,
    };
  }
  return { kind: "amendment", amendmentId: amendment.id, previousRequestId: latest.id, processId };
}
