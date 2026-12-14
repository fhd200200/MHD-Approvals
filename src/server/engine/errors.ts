export type ApprovalErrorCode =
  | "NO_MATCHING_STEPS"
  | "NO_REVIEWERS"
  | "TOO_MANY_STEPS"
  | "TOO_MANY_REVIEWERS"
  | "TOO_MANY_ITEMS"
  | "NO_ITEMS"
  | "NOT_IN_REVIEW"
  | "NOT_A_REVIEWER"
  | "NOT_YOUR_TURN"
  | "NOT_INITIATOR"
  | "EMPTY_DECISION"
  | "DUPLICATE_ITEM"
  | "UNKNOWN_ITEM"
  | "ITEM_NOT_PENDING"
  | "ALREADY_DECIDED"
  | "ITEM_RESOLVED_AT_STEP"
  | "SUBMISSION_ACTIVE"
  | "ALREADY_APPROVED"
  | "ALREADY_CANCELLED"
  | "NOT_CANCELLABLE"
  | "CANCEL_BLOCKED"
  | "RESUBMIT_NOT_ALLOWED"
  | "AMENDMENT_DISABLED"
  | "NOT_AMENDABLE"
  | "AMENDMENT_OPEN"
  | "RESTORE_FAILED"
  // Server-layer codes
  | "INVALID_INPUT"
  | "INVALID_PROCESS"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "SOURCE_FORBIDDEN"
  | "NOT_ELIGIBLE"
  | "PROCESS_DISABLED"
  | "PROCESS_IN_USE"
  | "STALE_REQUEST"
  | "RECORD_LOCKED"
  | "COMMENT_REQUIRED"
  | "TRANSACTION_REQUIRED"
  | "STATUS_FIELD_PROTECTED"
  | "FIXED_IN_AMENDMENT"
  | "APPROVED_LINE";

const HTTP_STATUS: Record<ApprovalErrorCode, number> = {
  NO_MATCHING_STEPS: 422,
  NO_REVIEWERS: 422,
  TOO_MANY_STEPS: 422,
  TOO_MANY_REVIEWERS: 422,
  TOO_MANY_ITEMS: 422,
  NO_ITEMS: 422,
  NOT_IN_REVIEW: 409,
  NOT_A_REVIEWER: 403,
  NOT_YOUR_TURN: 409,
  NOT_INITIATOR: 403,
  EMPTY_DECISION: 400,
  DUPLICATE_ITEM: 400,
  UNKNOWN_ITEM: 400,
  ITEM_NOT_PENDING: 409,
  ALREADY_DECIDED: 409,
  ITEM_RESOLVED_AT_STEP: 409,
  SUBMISSION_ACTIVE: 409,
  ALREADY_APPROVED: 409,
  ALREADY_CANCELLED: 409,
  NOT_CANCELLABLE: 409,
  CANCEL_BLOCKED: 409,
  RESUBMIT_NOT_ALLOWED: 403,
  AMENDMENT_DISABLED: 409,
  NOT_AMENDABLE: 409,
  AMENDMENT_OPEN: 409,
  RESTORE_FAILED: 409,
  INVALID_INPUT: 400,
  INVALID_PROCESS: 422,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  SOURCE_FORBIDDEN: 403,
  NOT_ELIGIBLE: 403,
  PROCESS_DISABLED: 409,
  PROCESS_IN_USE: 409,
  STALE_REQUEST: 409,
  RECORD_LOCKED: 423,
  COMMENT_REQUIRED: 400,
  TRANSACTION_REQUIRED: 409,
  STATUS_FIELD_PROTECTED: 403,
  FIXED_IN_AMENDMENT: 409,
  APPROVED_LINE: 409,
};

/** A rule violation with a stable machine code and a message safe to show the user. */
export class ApprovalError extends Error {
  readonly code: ApprovalErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  /** Lets Koa and the NocoBase error handler show the message instead of a generic 500. */
  readonly expose = true;

  constructor(code: ApprovalErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApprovalError";
    this.code = code;
    this.status = HTTP_STATUS[code];
    if (details) this.details = details;
  }
}
