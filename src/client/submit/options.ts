import type { Eligibility, RecordStatus, RequestStatus } from "../api";

/** English text (also the translation key) for each status. */
export const STATUS_TEXT: Record<RequestStatus, string> = {
  in_review: "In review",
  approved: "Approved",
  partially_approved: "Partially approved",
  rejected: "Rejected",
  returned: "Returned",
  withdrawn: "Withdrawn",
  cancelled: "Cancelled",
};

/** Status texts of a record: its latest request's status, or "Under amendment". */
export const RECORD_STATUS_TEXT: Record<RecordStatus, string> = {
  ...STATUS_TEXT,
  in_amendment: "Under amendment",
};

/** English text (also the translation key) for why a process cannot be used. */
export function reasonText(code: string | null): string {
  switch (code) {
    case "NOT_ELIGIBLE":
      return "You are not allowed to submit with this process.";
    case "ALREADY_APPROVED":
      return "This record has already been approved.";
    case "ALREADY_CANCELLED":
      return "This record's approval was cancelled. It cannot be submitted again.";
    case "SUBMISSION_ACTIVE":
      return "This record is already in review.";
    case "RESUBMIT_NOT_ALLOWED":
      return "Only the original submitter can submit this record again, through the same process.";
    case "PROCESS_DISABLED":
      return "This process is disabled.";
    default:
      return "This process cannot be used for this record.";
  }
}

/** Reasons about the record itself rather than one process, most important first. */
const RECORD_REASONS = ["ALREADY_CANCELLED", "ALREADY_APPROVED", "SUBMISSION_ACTIVE"];

export interface SubmitChoices {
  /** Processes the user can submit with. */
  available: Array<{ id: number; title: string }>;
  /** Processes the user cannot use, with the reason. */
  unavailable: Array<{ id: number; title: string; reason: string }>;
  /** Preselected process: the only available one, if there is exactly one. */
  defaultId: number | null;
  /** Why nothing can be submitted (English key), or null when something can. */
  blocked: string | null;
}

/** What the submit dialog offers, from `eligibility`. */
export function submitChoices(e: Eligibility): SubmitChoices {
  const available = e.processes
    .filter((p) => p.canSubmit)
    .map((p) => ({ id: p.id, title: p.title }));
  const unavailable = e.processes
    .filter((p) => !p.canSubmit)
    .map((p) => ({ id: p.id, title: p.title, reason: reasonText(p.reason) }));
  let blocked: string | null = null;
  if (available.length === 0) {
    if (e.processes.length === 0) blocked = "No enabled approval process applies to these records.";
    else {
      // The record's own state (in review, approved) applies to every process.
      const codes = e.processes.map((p) => p.reason);
      const recordReason = RECORD_REASONS.find((code) => codes.includes(code));
      const reasons = [...new Set(unavailable.map((p) => p.reason))];
      if (recordReason) blocked = reasonText(recordReason);
      else if (reasons.length === 1 && reasons[0]) blocked = reasons[0];
      else blocked = "None of the approval processes can be used for this record.";
    }
  }
  return {
    available,
    unavailable,
    defaultId: available.length === 1 ? (available[0]?.id ?? null) : null,
    blocked,
  };
}
