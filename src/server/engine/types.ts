/**
 * Pure approval-engine types. Nothing here touches the database or NocoBase;
 * the server layer loads rows, calls the engine, and persists the result.
 */

export type UserId = string;

export type Agreement = "all" | "any";

export type ConditionOperator =
  | "eq"
  | "ne"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "notIn"
  | "empty"
  | "notEmpty";

export interface StepCondition {
  /** Dot path on the source record, e.g. `total` or `department.code`. */
  field: string;
  operator: ConditionOperator;
  value?: unknown;
}

/** A step as configured on a process (before it is resolved for a record). */
export interface StepDefinition {
  id: string;
  title: string;
  agreement: Agreement;
  /** Fixed reviewers. */
  reviewerIds?: Array<string | number>;
  /** Dot path on the source record that holds a user id, a user object or a list of them. */
  reviewerField?: string;
  /** Every condition must match for the step to apply. Empty = always applies. */
  conditions?: StepCondition[];
  /** Reviewers from the process's approval matrix: rows with one of these roles. */
  matrixRoles?: string[];
  /** When no reviewer is found: refuse the submission (default) or skip the step. */
  whenEmpty?: "fail" | "skip";
}

/** A step frozen on a request at submission time. Later process edits never change it. */
export interface FrozenStep {
  id: string;
  title: string;
  agreement: Agreement;
  reviewerIds: UserId[];
}

export type ItemStatus = "pending" | "approved" | "rejected";

export type RequestStatus =
  | "in_review"
  | "approved"
  | "partially_approved"
  | "rejected"
  | "returned"
  | "withdrawn";

export const TERMINAL_STATUSES: readonly RequestStatus[] = [
  "approved",
  "partially_approved",
  "rejected",
  "returned",
  "withdrawn",
];

export type DecisionKind = "approve" | "reject";

export interface EngineItem {
  id: string;
  status: ItemStatus;
}

export interface EngineDecision {
  itemId: string;
  stepIndex: number;
  reviewerId: UserId;
  decision: DecisionKind;
}

export interface EngineState {
  status: RequestStatus;
  currentStep: number;
  steps: FrozenStep[];
  items: EngineItem[];
  decisions: EngineDecision[];
}

export type EngineEvent =
  | {
      type: "decided";
      stepIndex: number;
      reviewerId: UserId;
      itemIds: string[];
      decision: DecisionKind;
    }
  | { type: "advanced"; fromStep: number; toStep: number }
  | { type: "completed"; status: "approved" | "partially_approved" | "rejected" }
  | { type: "returned"; stepIndex: number; reviewerId: UserId }
  | { type: "withdrawn"; actorId: UserId };

export interface Transition {
  state: EngineState;
  events: EngineEvent[];
}

/** Whole-record approvals use a single synthetic item with this id. */
export const RECORD_ITEM_ID = "__record__";

export const LIMITS = {
  maxSteps: 20,
  maxReviewersPerStep: 100,
  maxItems: 1000,
  maxCommentLength: 2000,
} as const;
