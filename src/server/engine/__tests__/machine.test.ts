import { describe, expect, it } from "vitest";
import {
  ApprovalError,
  RECORD_ITEM_ID,
  activeTier,
  decidableItems,
  decide,
  isReviewer,
  pendingReviewers,
  returnRequest,
  startRequest,
  waitingReviewers,
  withdrawRequest,
  cancelRequest,
  type ApprovalErrorCode,
  type EngineState,
  type FrozenStep,
} from "../index";

const step = (id: string, agreement: "all" | "any", reviewerIds: string[]): FrozenStep => ({
  id,
  title: id,
  agreement,
  reviewerIds,
});

function expectCode(fn: () => unknown, code: ApprovalErrorCode) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ApprovalError);
    expect((error as ApprovalError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}`);
}

const statuses = (state: EngineState) =>
  Object.fromEntries(state.items.map((i) => [i.id, i.status]));

describe("startRequest", () => {
  it("starts in review at the first step with pending items", () => {
    const state = startRequest([step("s1", "all", ["1"])], ["a", "b"]);
    expect(state).toMatchObject({ status: "in_review", currentStep: 0 });
    expect(statuses(state)).toEqual({ a: "pending", b: "pending" });
  });

  it.each([
    [[], "NO_ITEMS"],
    [["a", "a"], "DUPLICATE_ITEM"],
    [Array.from({ length: 1001 }, (_, i) => String(i)), "TOO_MANY_ITEMS"],
  ] as const)("rejects invalid items %#", (items, code) => {
    expectCode(() => startRequest([step("s1", "all", ["1"])], [...items]), code);
  });

  it("requires at least one step", () => {
    expectCode(() => startRequest([], ["a"]), "NO_MATCHING_STEPS");
  });
});

describe("agreement rules", () => {
  it("All: every reviewer must approve", () => {
    let s = startRequest([step("s1", "all", ["1", "2"])], ["a"]);
    s = decide(s, { reviewerId: "1", itemIds: ["a"], decision: "approve" }).state;
    expect(s.status).toBe("in_review");
    const t = decide(s, { reviewerId: "2", itemIds: ["a"], decision: "approve" });
    expect(t.state.status).toBe("approved");
    expect(t.events.map((e) => e.type)).toEqual(["decided", "completed"]);
  });

  it("All: one rejection rejects the item immediately", () => {
    const s = startRequest([step("s1", "all", ["1", "2"])], ["a", "b"]);
    const t = decide(s, { reviewerId: "1", itemIds: ["a"], decision: "reject" });
    expect(statuses(t.state)).toEqual({ a: "rejected", b: "pending" });
    expect(t.state.status).toBe("in_review");
  });

  it("Any: one approval passes the item", () => {
    const s = startRequest([step("s1", "any", ["1", "2"])], ["a"]);
    expect(decide(s, { reviewerId: "2", itemIds: ["a"], decision: "approve" }).state.status).toBe(
      "approved",
    );
  });

  it("Any: every reviewer must reject", () => {
    let s = startRequest([step("s1", "any", ["1", "2"])], ["a"]);
    s = decide(s, { reviewerId: "1", itemIds: ["a"], decision: "reject" }).state;
    expect(statuses(s)).toEqual({ a: "pending" });
    s = decide(s, { reviewerId: "2", itemIds: ["a"], decision: "reject" }).state;
    expect(s.status).toBe("rejected");
  });

  it("Any: a resolved item cannot be voted on again", () => {
    let s = startRequest([step("s1", "any", ["1", "2"]), step("s2", "all", ["3"])], ["a", "b"]);
    s = decide(s, { reviewerId: "1", itemIds: ["a"], decision: "approve" }).state;
    expect(decidableItems(s, "2")).toEqual(["b"]);
    expectCode(
      () => decide(s, { reviewerId: "2", itemIds: ["a"], decision: "reject" }),
      "ITEM_RESOLVED_AT_STEP",
    );
  });
});

describe("multi-step line items", () => {
  const steps = [step("manager", "all", ["m"]), step("finance", "any", ["f1", "f2"])];

  it("advances only when every remaining item is resolved, and ends partially approved", () => {
    let s = startRequest(steps, ["a", "b", "c"]);
    s = decide(s, { reviewerId: "m", itemIds: ["a", "b"], decision: "approve" }).state;
    expect(s.currentStep).toBe(0);
    const t = decide(s, { reviewerId: "m", itemIds: ["c"], decision: "reject" });
    expect(t.events.map((e) => e.type)).toEqual(["decided", "advanced"]);
    s = t.state;
    expect(s.currentStep).toBe(1);
    expect(decidableItems(s, "f1")).toEqual(["a", "b"]);
    s = decide(s, { reviewerId: "f1", itemIds: ["a"], decision: "approve" }).state;
    s = decide(s, { reviewerId: "f1", itemIds: ["b"], decision: "reject" }).state;
    expect(s.status).toBe("in_review");
    s = decide(s, { reviewerId: "f2", itemIds: ["b"], decision: "reject" }).state;
    expect(s.status).toBe("partially_approved");
    expect(statuses(s)).toEqual({ a: "approved", b: "rejected", c: "rejected" });
  });

  it("finishes rejected without visiting later steps when every item is rejected", () => {
    const s = startRequest(steps, ["a", "b"]);
    const t = decide(s, { reviewerId: "m", itemIds: ["a", "b"], decision: "reject" });
    expect(t.state).toMatchObject({ status: "rejected", currentStep: 0 });
  });

  it("a reviewer on two steps decides separately at each step", () => {
    let s = startRequest([step("s1", "all", ["x"]), step("s2", "all", ["x"])], ["a"]);
    s = decide(s, { reviewerId: "x", itemIds: ["a"], decision: "approve" }).state;
    expect(s.currentStep).toBe(1);
    expect(decidableItems(s, "x")).toEqual(["a"]);
    s = decide(s, { reviewerId: "x", itemIds: ["a"], decision: "approve" }).state;
    expect(s.status).toBe("approved");
  });

  it("only current-step reviewers are pending", () => {
    const s = startRequest(steps, ["a"]);
    expect(pendingReviewers(s)).toEqual(["m"]);
    expect(decidableItems(s, "f1")).toEqual([]);
  });
});

describe("whole record", () => {
  it("uses a single synthetic item", () => {
    const s = startRequest([step("s1", "all", ["1"])], [RECORD_ITEM_ID]);
    const t = decide(s, { reviewerId: "1", itemIds: [RECORD_ITEM_ID], decision: "reject" });
    expect(t.state.status).toBe("rejected");
  });
});

describe("decision validation", () => {
  const base = () => startRequest([step("s1", "all", ["1", "2"])], ["a", "b"]);

  it.each([
    ["9", ["a"], "NOT_A_REVIEWER"],
    ["1", [], "EMPTY_DECISION"],
    ["1", ["a", "a"], "DUPLICATE_ITEM"],
    ["1", ["zzz"], "UNKNOWN_ITEM"],
  ] as const)("reviewer %s on %j → %s", (reviewerId, itemIds, code) => {
    expectCode(
      () => decide(base(), { reviewerId, itemIds: [...itemIds], decision: "approve" }),
      code,
    );
  });

  it("refuses a repeated decision", () => {
    const s = decide(base(), { reviewerId: "1", itemIds: ["a"], decision: "approve" }).state;
    expectCode(
      () => decide(s, { reviewerId: "1", itemIds: ["a"], decision: "reject" }),
      "ALREADY_DECIDED",
    );
  });

  it("refuses decisions on rejected items", () => {
    const s = decide(base(), { reviewerId: "1", itemIds: ["a"], decision: "reject" }).state;
    expectCode(
      () => decide(s, { reviewerId: "2", itemIds: ["a"], decision: "approve" }),
      "ITEM_NOT_PENDING",
    );
  });

  it("is all-or-nothing: one bad item leaves the state untouched", () => {
    const s = base();
    expectCode(
      () => decide(s, { reviewerId: "1", itemIds: ["a", "zzz"], decision: "approve" }),
      "UNKNOWN_ITEM",
    );
    expect(s.decisions).toEqual([]);
  });

  it("refuses any action after completion", () => {
    let s = startRequest([step("s1", "any", ["1"])], ["a"]);
    s = decide(s, { reviewerId: "1", itemIds: ["a"], decision: "approve" }).state;
    expectCode(
      () => decide(s, { reviewerId: "1", itemIds: ["a"], decision: "approve" }),
      "NOT_IN_REVIEW",
    );
    expectCode(() => returnRequest(s, "1"), "NOT_IN_REVIEW");
    expectCode(() => withdrawRequest(s, "u", "u"), "NOT_IN_REVIEW");
    expect(pendingReviewers(s)).toEqual([]);
    expect(decidableItems(s, "1")).toEqual([]);
  });
});

describe("return and withdraw", () => {
  const base = () => startRequest([step("s1", "all", ["1"])], ["a"]);

  it("a current reviewer can return", () => {
    const t = returnRequest(base(), "1");
    expect(t.state.status).toBe("returned");
    expect(t.events).toEqual([{ type: "returned", stepIndex: 0, reviewerId: "1" }]);
  });

  it("others cannot return", () => {
    expectCode(() => returnRequest(base(), "2"), "NOT_A_REVIEWER");
  });

  it("only the initiator can withdraw", () => {
    expect(withdrawRequest(base(), "u", "u").state.status).toBe("withdrawn");
    expectCode(() => withdrawRequest(base(), "x", "u"), "NOT_INITIATOR");
  });
});

describe("cancel", () => {
  const approvedState = (status: "approved" | "partially_approved"): EngineState => ({
    ...startRequest([step("s1", "all", ["1"])], ["a", "b"]),
    status,
    items: [
      { id: "a", status: "approved" },
      { id: "b", status: status === "approved" ? "approved" : "rejected" },
    ],
  });

  it.each(["approved", "partially_approved"] as const)(
    "cancels a %s request and keeps the items as decided",
    (status) => {
      const before = approvedState(status);
      const t = cancelRequest(before, "x");
      expect(t.state.status).toBe("cancelled");
      expect(t.state.items).toEqual(before.items);
      expect(t.events).toEqual([{ type: "cancelled", actorId: "x", previousStatus: status }]);
    },
  );

  it.each(["in_review", "rejected", "returned", "withdrawn", "cancelled"] as const)(
    "refuses a %s request",
    (status) => {
      const s = { ...startRequest([step("s1", "all", ["1"])], ["a"]), status };
      expectCode(() => cancelRequest(s, "x"), "NOT_CANCELLABLE");
    },
  );
});

describe("sequence agreement", () => {
  const seq = (tiers: string[][]): FrozenStep => ({
    id: "seq",
    title: "seq",
    agreement: "sequence",
    reviewerIds: tiers.flat(),
    tiers,
  });

  it("asks one turn at a time and finishes after the last turn", () => {
    let s = startRequest([seq([["1"], ["2", "3"], ["4"]])], [RECORD_ITEM_ID]);
    expect(pendingReviewers(s)).toEqual(["1"]);
    expect(waitingReviewers(s)).toEqual(["2", "3", "4"]);
    expectCode(
      () => decide(s, { reviewerId: "2", itemIds: [RECORD_ITEM_ID], decision: "approve" }),
      "NOT_YOUR_TURN",
    );
    expectCode(() => returnRequest(s, "4"), "NOT_YOUR_TURN");
    s = decide(s, { reviewerId: "1", itemIds: [RECORD_ITEM_ID], decision: "approve" }).state;
    // Equal turns decide together, like "all".
    expect(pendingReviewers(s)).toEqual(["2", "3"]);
    expect(activeTier(s)).toBe(1);
    s = decide(s, { reviewerId: "3", itemIds: [RECORD_ITEM_ID], decision: "approve" }).state;
    expect(pendingReviewers(s)).toEqual(["2"]);
    expect(waitingReviewers(s)).toEqual(["4"]);
    s = decide(s, { reviewerId: "2", itemIds: [RECORD_ITEM_ID], decision: "approve" }).state;
    expect(pendingReviewers(s)).toEqual(["4"]);
    expect(isReviewer(s, "1")).toBe(false);
    s = decide(s, { reviewerId: "4", itemIds: [RECORD_ITEM_ID], decision: "approve" }).state;
    expect(s.status).toBe("approved");
  });

  it("a rejection ends the step; later turns are never asked", () => {
    let s = startRequest([seq([["1"], ["2"]]), step("next", "all", ["9"])], [RECORD_ITEM_ID]);
    s = decide(s, { reviewerId: "1", itemIds: [RECORD_ITEM_ID], decision: "reject" }).state;
    expect(s.status).toBe("rejected");
    expect(s.decisions.map((d) => d.reviewerId)).toEqual(["1"]);
  });

  it("line items: the next turn decides only the items still pending", () => {
    let s = startRequest([seq([["1"], ["2"]])], ["a", "b", "c"]);
    s = decide(s, { reviewerId: "1", itemIds: ["a"], decision: "reject" }).state;
    // The turn is not over until every remaining item is decided.
    expect(pendingReviewers(s)).toEqual(["1"]);
    s = decide(s, { reviewerId: "1", itemIds: ["b", "c"], decision: "approve" }).state;
    expect(pendingReviewers(s)).toEqual(["2"]);
    expect(decidableItems(s, "2")).toEqual(["b", "c"]);
    s = decide(s, { reviewerId: "2", itemIds: ["b"], decision: "reject" }).state;
    s = decide(s, { reviewerId: "2", itemIds: ["c"], decision: "approve" }).state;
    expect(statuses(s)).toEqual({ a: "rejected", b: "rejected", c: "approved" });
    expect(s.status).toBe("partially_approved");
  });

  it("every item rejected along the turns rejects the request", () => {
    let s = startRequest([seq([["1"], ["2"]])], ["a", "b"]);
    s = decide(s, { reviewerId: "1", itemIds: ["a"], decision: "reject" }).state;
    s = decide(s, { reviewerId: "1", itemIds: ["b"], decision: "approve" }).state;
    s = decide(s, { reviewerId: "2", itemIds: ["b"], decision: "reject" }).state;
    expect(s.status).toBe("rejected");
  });

  it("the current turn can return the request; an earlier turn cannot", () => {
    let s = startRequest([seq([["1"], ["2"]])], [RECORD_ITEM_ID]);
    s = decide(s, { reviewerId: "1", itemIds: [RECORD_ITEM_ID], decision: "approve" }).state;
    expectCode(() => returnRequest(s, "1"), "NOT_YOUR_TURN");
    expect(returnRequest(s, "2").state.status).toBe("returned");
  });
});
