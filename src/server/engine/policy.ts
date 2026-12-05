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

export type SubmitDecision =
  { kind: "new" } | { kind: "resubmit"; previousRequestId: string; processId: string };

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
 */
export function submissionPolicy(
  history: readonly HistoryEntry[],
  userId: UserId,
  processId: string,
): SubmitDecision {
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
