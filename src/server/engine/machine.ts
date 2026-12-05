import { ApprovalError } from "./errors";
import {
  LIMITS,
  type DecisionKind,
  type EngineDecision,
  type EngineEvent,
  type EngineItem,
  type EngineState,
  type FrozenStep,
  type Transition,
  type UserId,
} from "./types";

/** Outcome of one item at one step, derived only from recorded decisions. */
export type StepOutcome = "pending" | "approved" | "rejected";

export function stepOutcome(
  step: FrozenStep,
  stepIndex: number,
  itemId: string,
  decisions: readonly EngineDecision[],
): StepOutcome {
  const reviewers = new Set(step.reviewerIds);
  const votes = new Map<UserId, DecisionKind>();
  for (const d of decisions) {
    if (d.stepIndex === stepIndex && d.itemId === itemId && reviewers.has(d.reviewerId)) {
      votes.set(d.reviewerId, d.decision);
    }
  }
  const approvals = [...votes.values()].filter((v) => v === "approve").length;
  const rejections = votes.size - approvals;
  // "sequence" needs every reviewer too; the turns only decide who may vote when.
  if (step.agreement === "all" || step.agreement === "sequence") {
    if (rejections > 0) return "rejected";
    return approvals === reviewers.size ? "approved" : "pending";
  }
  if (approvals > 0) return "approved";
  return rejections === reviewers.size ? "rejected" : "pending";
}

/** Each item's outcome at a step, with one pass over the decisions (not one per item). */
function outcomesAt(
  step: FrozenStep,
  stepIndex: number,
  decisions: readonly EngineDecision[],
): (itemId: string) => StepOutcome {
  const byItem = new Map<string, EngineDecision[]>();
  for (const d of decisions) {
    if (d.stepIndex !== stepIndex) continue;
    const votes = byItem.get(d.itemId);
    if (votes) votes.push(d);
    else byItem.set(d.itemId, [d]);
  }
  return (itemId) => stepOutcome(step, stepIndex, itemId, byItem.get(itemId) ?? []);
}

/** Creates the initial state for a newly submitted request. */
export function startRequest(steps: FrozenStep[], itemIds: string[]): EngineState {
  if (itemIds.length === 0) throw new ApprovalError("NO_ITEMS", "The request has no items.");
  if (itemIds.length > LIMITS.maxItems) {
    throw new ApprovalError(
      "TOO_MANY_ITEMS",
      `A request can have at most ${LIMITS.maxItems} items.`,
    );
  }
  if (new Set(itemIds).size !== itemIds.length) {
    throw new ApprovalError("DUPLICATE_ITEM", "The request contains duplicate items.");
  }
  if (steps.length === 0) throw new ApprovalError("NO_MATCHING_STEPS", "The request has no steps.");
  return {
    status: "in_review",
    currentStep: 0,
    steps,
    items: itemIds.map((id) => ({ id, status: "pending" })),
    decisions: [],
  };
}

function currentStepOf(state: EngineState): FrozenStep {
  const step = state.steps[state.currentStep];
  if (state.status !== "in_review" || !step) {
    throw new ApprovalError("NOT_IN_REVIEW", "This request is no longer in review.");
  }
  return step;
}

/** The turns of a step: its tiers for "sequence", otherwise all reviewers at once. */
export function tiersOf(step: FrozenStep): UserId[][] {
  return step.agreement === "sequence" && step.tiers?.length ? step.tiers : [step.reviewerIds];
}

/** The current step's open work, computed once per state (not once per reviewer). */
interface CurrentView {
  step: FrozenStep;
  /** Items the reviewer has still to decide at this step, whoever's turn it is. */
  open: (userId: UserId) => string[];
  /** The tier whose turn it is: the first with a reviewer who has an open item; -1 if none. */
  tier: number;
}

function currentView(state: EngineState): CurrentView | null {
  if (state.status !== "in_review") return null;
  const step = state.steps[state.currentStep];
  if (!step) return null;
  const outcome = outcomesAt(step, state.currentStep, state.decisions);
  const decided = new Set<string>();
  for (const d of state.decisions) {
    if (d.stepIndex === state.currentStep) decided.add(`${d.itemId}\u0000${d.reviewerId}`);
  }
  const openIds = state.items
    .filter((item) => item.status === "pending" && outcome(item.id) === "pending")
    .map((item) => item.id);
  const open = (userId: UserId) => openIds.filter((id) => !decided.has(`${id}\u0000${userId}`));
  const reviewers = new Set(step.reviewerIds);
  const tier = tiersOf(step).findIndex((t) =>
    t.some((id) => reviewers.has(id) && open(id).length > 0),
  );
  return { step, open, tier };
}

/** Whether the user may act now in the view: a reviewer of the step, in the current turn. */
function inTurn(view: CurrentView, userId: UserId): boolean {
  if (!view.step.reviewerIds.includes(userId)) return false;
  if (view.step.agreement !== "sequence") return true;
  return view.tier >= 0 && (tiersOf(view.step)[view.tier] ?? []).includes(userId);
}

/**
 * The tier whose turn it is at the current step: the first one with a reviewer who still
 * has an item to decide. -1 when the request is not in review or nobody has anything left.
 */
export function activeTier(state: EngineState): number {
  return currentView(state)?.tier ?? -1;
}

/** Whether the user is a reviewer of the current step whose turn it is. */
export function isReviewer(state: EngineState, userId: UserId): boolean {
  const view = currentView(state);
  return !!view && inTurn(view, userId);
}

/** Items the user can still decide on at the current step. */
export function decidableItems(state: EngineState, userId: UserId): string[] {
  const view = currentView(state);
  return view && inTurn(view, userId) ? view.open(userId) : [];
}

/** Reviewers of the current step who still have something to decide now. */
export function pendingReviewers(state: EngineState): UserId[] {
  if (state.status !== "in_review") return [];
  currentStepOf(state);
  const view = currentView(state);
  if (!view) return [];
  return view.step.reviewerIds.filter((id) => inTurn(view, id) && view.open(id).length > 0);
}

/** "sequence" only: reviewers of the current step whose turn is still to come. */
export function waitingReviewers(state: EngineState): UserId[] {
  if (state.status !== "in_review") return [];
  const view = currentView(state);
  if (!view || view.step.agreement !== "sequence" || view.tier < 0) return [];
  return tiersOf(view.step)
    .slice(view.tier + 1)
    .flat()
    .filter((id) => view.step.reviewerIds.includes(id));
}

/** Throws unless the user is a reviewer of the current step whose turn it is. */
function requireTurn(state: EngineState, step: FrozenStep, userId: UserId, message: string): void {
  if (!step.reviewerIds.includes(userId)) {
    throw new ApprovalError("NOT_A_REVIEWER", message);
  }
  if (!isReviewer(state, userId)) {
    throw new ApprovalError(
      "NOT_YOUR_TURN",
      "It is not your turn yet: the reviewers before you have not finished.",
    );
  }
}

function finalStatus(items: readonly EngineItem[]): "approved" | "partially_approved" | "rejected" {
  const approved = items.filter((i) => i.status === "approved").length;
  if (approved === items.length) return "approved";
  if (approved === 0) return "rejected";
  return "partially_approved";
}

/** Advances through steps whose pending items are all resolved; finalises at the end. */
function settle(state: EngineState, events: EngineEvent[]): EngineState {
  let next = state;
  for (;;) {
    const pending = next.items.filter((i) => i.status === "pending");
    if (pending.length === 0) {
      const status = finalStatus(next.items);
      events.push({ type: "completed", status });
      return { ...next, status };
    }
    const step = currentStepOf(next);
    const outcome = outcomesAt(step, next.currentStep, next.decisions);
    const outcomes = pending.map((i) => outcome(i.id));
    if (outcomes.includes("pending")) return next;
    // Every remaining item passed this step.
    if (next.currentStep === next.steps.length - 1) {
      const items = next.items.map((i) =>
        i.status === "pending" ? { ...i, status: "approved" as const } : i,
      );
      const status = finalStatus(items);
      events.push({ type: "completed", status });
      return { ...next, items, status };
    }
    events.push({ type: "advanced", fromStep: next.currentStep, toStep: next.currentStep + 1 });
    next = { ...next, currentStep: next.currentStep + 1 };
  }
}

export interface DecisionInput {
  reviewerId: UserId;
  itemIds: string[];
  decision: DecisionKind;
}

/**
 * Records one reviewer's decision on one or more items at the current step.
 * The whole call is rejected if any item is invalid — decisions are all-or-nothing.
 */
export function decide(state: EngineState, input: DecisionInput): Transition {
  const step = currentStepOf(state);
  requireTurn(state, step, input.reviewerId, "You are not a reviewer of the current step.");
  if (input.itemIds.length === 0) {
    throw new ApprovalError("EMPTY_DECISION", "Select at least one item.");
  }
  if (new Set(input.itemIds).size !== input.itemIds.length) {
    throw new ApprovalError("DUPLICATE_ITEM", "An item was selected more than once.");
  }
  const byId = new Map(state.items.map((i) => [i.id, i]));
  const before = outcomesAt(step, state.currentStep, state.decisions);
  const mine = new Set(
    state.decisions
      .filter((d) => d.stepIndex === state.currentStep && d.reviewerId === input.reviewerId)
      .map((d) => d.itemId),
  );
  for (const itemId of input.itemIds) {
    const item = byId.get(itemId);
    if (!item)
      throw new ApprovalError("UNKNOWN_ITEM", "An item does not belong to this request.", {
        itemId,
      });
    if (item.status !== "pending") {
      throw new ApprovalError("ITEM_NOT_PENDING", "An item was already resolved.", { itemId });
    }
    if (mine.has(itemId)) {
      throw new ApprovalError("ALREADY_DECIDED", "You already decided on an item.", { itemId });
    }
    if (before(itemId) !== "pending") {
      throw new ApprovalError(
        "ITEM_RESOLVED_AT_STEP",
        "An item was already resolved at this step.",
        {
          itemId,
        },
      );
    }
  }

  const added: EngineDecision[] = input.itemIds.map((itemId) => ({
    itemId,
    stepIndex: state.currentStep,
    reviewerId: input.reviewerId,
    decision: input.decision,
  }));
  const decisions = [...state.decisions, ...added];
  const chosen = new Set(input.itemIds);
  const after = outcomesAt(step, state.currentStep, decisions);
  const items = state.items.map((item) =>
    chosen.has(item.id) && after(item.id) === "rejected"
      ? { ...item, status: "rejected" as const }
      : item,
  );
  const events: EngineEvent[] = [
    {
      type: "decided",
      stepIndex: state.currentStep,
      reviewerId: input.reviewerId,
      itemIds: [...input.itemIds],
      decision: input.decision,
    },
  ];
  return { state: settle({ ...state, decisions, items }, events), events };
}

/** A current-step reviewer sends the whole request back to the initiator. */
export function returnRequest(state: EngineState, reviewerId: UserId): Transition {
  const step = currentStepOf(state);
  requireTurn(state, step, reviewerId, "Only a reviewer of the current step can return it.");
  const events: EngineEvent[] = [{ type: "returned", stepIndex: state.currentStep, reviewerId }];
  return { state: { ...state, status: "returned" }, events };
}

/** The initiator withdraws a request that is still in review. */
export function withdrawRequest(
  state: EngineState,
  actorId: UserId,
  initiatorId: UserId,
): Transition {
  currentStepOf(state);
  if (actorId !== initiatorId) {
    throw new ApprovalError("NOT_INITIATOR", "Only the submitter can withdraw this request.");
  }
  const events: EngineEvent[] = [{ type: "withdrawn", actorId }];
  return { state: { ...state, status: "withdrawn" }, events };
}

/**
 * Cancels an approved (or partially approved) request. Items keep their statuses: the
 * history stays as decided. Who may cancel is checked by the server (a capability).
 */
export function cancelRequest(state: EngineState, actorId: UserId): Transition {
  if (state.status !== "approved" && state.status !== "partially_approved") {
    throw new ApprovalError("NOT_CANCELLABLE", "Only an approved request can be cancelled.");
  }
  const events: EngineEvent[] = [{ type: "cancelled", actorId, previousStatus: state.status }];
  return { state: { ...state, status: "cancelled" }, events };
}
