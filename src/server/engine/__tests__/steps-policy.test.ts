import { describe, expect, it } from "vitest";
import {
  ApprovalError,
  matchesCondition,
  readPath,
  resolveSteps,
  submissionPolicy,
  userIdsFrom,
  type HistoryEntry,
  type StepDefinition,
} from "../index";

const record = {
  total: "1500",
  code: "LPO-7",
  manager: { id: 12, name: "M" },
  watchers: [{ id: 3 }, { id: 4 }],
  department: { code: "FIN", head: { id: 7 } },
  lines: [{ qty: 1 }, { qty: 2 }],
  empty: "",
};

describe("readPath", () => {
  it.each([
    ["total", "1500"],
    ["department.code", "FIN"],
    ["department.head.id", 7],
    ["lines.qty", [1, 2]],
    ["missing.path", undefined],
  ])("%s", (path, expected) => {
    expect(readPath(record, path)).toEqual(expected);
  });
});

describe("matchesCondition", () => {
  it.each([
    [{ field: "total", operator: "gte", value: 1000 }, true],
    [{ field: "total", operator: "gt", value: "1500" }, false],
    [{ field: "total", operator: "lt", value: 2000 }, true],
    [{ field: "total", operator: "lte", value: 1500 }, true],
    [{ field: "total", operator: "eq", value: 1500 }, true],
    [{ field: "code", operator: "ne", value: "X" }, true],
    [{ field: "department.code", operator: "in", value: ["HR", "FIN"] }, true],
    [{ field: "department.code", operator: "notIn", value: ["FIN"] }, false],
    [{ field: "empty", operator: "empty" }, true],
    [{ field: "missing", operator: "empty" }, true],
    [{ field: "code", operator: "notEmpty" }, true],
    [{ field: "missing", operator: "gte", value: 0 }, false],
    [{ field: "manager", operator: "eq", value: 12 }, false],
    [{ field: "code", operator: "gt", value: "LPO-1" }, true],
  ] as const)("%j → %s", (condition, expected) => {
    expect(matchesCondition(record, condition)).toBe(expected);
  });
});

describe("userIdsFrom", () => {
  it("accepts ids, objects and lists, and ignores junk", () => {
    expect(userIdsFrom([1, "2", { id: 3 }, null, {}, "", { id: { x: 1 } }])).toEqual([
      "1",
      "2",
      "3",
    ]);
  });
});

describe("resolveSteps", () => {
  const defs: StepDefinition[] = [
    { id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" },
    {
      id: "finance",
      title: "Finance",
      agreement: "any",
      reviewerIds: [1, "2", 1],
      reviewerField: "watchers",
      conditions: [{ field: "total", operator: "gte", value: 1000 }],
    },
    {
      id: "ceo",
      title: "CEO",
      agreement: "all",
      reviewerIds: [99],
      conditions: [{ field: "total", operator: "gte", value: 100000 }],
    },
  ];

  it("keeps matching steps, merges and de-duplicates reviewers", () => {
    expect(resolveSteps(defs, record)).toEqual([
      { id: "manager", title: "Manager", agreement: "all", reviewerIds: ["12"] },
      { id: "finance", title: "Finance", agreement: "any", reviewerIds: ["1", "2", "3", "4"] },
    ]);
  });

  it("errors when no step applies", () => {
    expect(() => resolveSteps([defs[2]!], record)).toThrowError(ApprovalError);
  });

  it("errors when a matching step has no reviewers (never auto-approves)", () => {
    expect(() =>
      resolveSteps([{ id: "x", title: "X", agreement: "all", reviewerField: "nobody" }], record),
    ).toThrow(/no reviewers/);
  });

  it("adds the reviewers found in the approval matrix", () => {
    const cost: StepDefinition = {
      id: "cost",
      title: "Cost",
      agreement: "all",
      fromMatrix: true,
    };
    expect(resolveSteps([cost], record, new Map([["cost", [["5"], ["6"]]]]))).toEqual([
      { id: "cost", title: "Cost", agreement: "all", reviewerIds: ["5", "6"] },
    ]);
    expect(() => resolveSteps([cost], record)).toThrow(
      /approval matrix has no active approver row/,
    );
  });

  it("builds the turns of a sequence step: users, then the field, then the matrix", () => {
    const seq: StepDefinition = {
      id: "seq",
      title: "Seq",
      agreement: "sequence",
      reviewerIds: [3, "1"],
      reviewerField: "reviewers",
      fromMatrix: true,
    };
    const data = { reviewers: [{ id: 7 }, { id: 1 }, { id: 8 }] };
    const matrix = new Map([["seq", [["9", "3"], ["10"]]]]);
    expect(resolveSteps([seq], data, matrix)).toEqual([
      {
        id: "seq",
        title: "Seq",
        agreement: "sequence",
        reviewerIds: ["3", "1", "7", "8", "9", "10"],
        // A reviewer listed twice keeps their first turn; empty turns disappear.
        tiers: [["3"], ["1"], ["7", "8"], ["9"], ["10"]],
      },
    ]);
  });

  it("skips a step without reviewers when it is set to, but never every step", () => {
    const optional: StepDefinition = {
      id: "cm",
      title: "Cost manager",
      agreement: "all",
      fromMatrix: true,
      whenEmpty: "skip",
    };
    expect(resolveSteps([optional, defs[0]!], record).map((s) => s.id)).toEqual(["manager"]);
    expect(() => resolveSteps([optional], record)).toThrow(/No approval step applies/);
  });

  it("enforces limits", () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ ...defs[0]!, id: `s${i}` }));
    expect(() => resolveSteps(many, record)).toThrow(/at most 20/);
    const crowd = Array.from({ length: 101 }, (_, i) => i);
    expect(() =>
      resolveSteps([{ id: "x", title: "X", agreement: "all", reviewerIds: crowd }], record),
    ).toThrow(/more than 100/);
  });
});

describe("submissionPolicy", () => {
  const h = (over: Partial<HistoryEntry>): HistoryEntry => ({
    id: "r1",
    processId: "p1",
    initiatorId: "u",
    status: "rejected",
    sequence: 1,
    ...over,
  });

  it("allows a first submission", () => {
    expect(submissionPolicy([], "u", "p1")).toEqual({ kind: "new" });
  });

  it.each([
    [[h({ status: "approved" })], "ALREADY_APPROVED"],
    [[h({ status: "partially_approved" }), h({ id: "r2", sequence: 2 })], "ALREADY_APPROVED"],
    [[h({ status: "in_review" })], "SUBMISSION_ACTIVE"],
    [[h({ status: "cancelled" })], "ALREADY_CANCELLED"],
    // Cancelled stays closed even by the original submitter, through the same process.
    [
      [h({ status: "cancelled" }), h({ id: "r0", sequence: 0, status: "returned" })],
      "ALREADY_CANCELLED",
    ],
  ] as const)("blocks %#", (history, code) => {
    expect(() => submissionPolicy([...history], "u", "p1")).toThrowError(
      expect.objectContaining({ code }),
    );
  });

  it("lets the original submitter resubmit the latest attempt via the same process", () => {
    const history = [
      h({ id: "r2", sequence: 2, status: "returned" }),
      h({ id: "r1", sequence: 1 }),
    ];
    expect(submissionPolicy(history, "u", "p1")).toEqual({
      kind: "resubmit",
      previousRequestId: "r2",
      processId: "p1",
    });
  });

  it("refuses another user or another process", () => {
    expect(() => submissionPolicy([h({ status: "withdrawn" })], "other", "p1")).toThrow(
      /original submitter/,
    );
    expect(() => submissionPolicy([h({})], "u", "p2")).toThrow(/original process/);
  });
  describe("with an open amendment", () => {
    const amendment = { id: "a1", actorId: "amy", baseRequestId: "r1" };
    const approved = h({ id: "r1", status: "approved", initiatorId: "u" });

    it("lets the user who requested it submit it, linked to the latest request", () => {
      expect(submissionPolicy([approved], "amy", "p1", amendment)).toEqual({
        kind: "amendment",
        amendmentId: "a1",
        previousRequestId: "r1",
        processId: "p1",
      });
      // After an earlier amendment that was rejected: linked to that request.
      const rejected = h({ id: "r2", sequence: 2, status: "rejected", initiatorId: "amy" });
      expect(submissionPolicy([approved, rejected], "amy", "p1", amendment)).toMatchObject({
        kind: "amendment",
        previousRequestId: "r2",
      });
    });

    it("resubmits it once returned", () => {
      const returned = h({ id: "r2", sequence: 2, status: "returned", initiatorId: "amy" });
      expect(submissionPolicy([approved, returned], "amy", "p1", amendment)).toEqual({
        kind: "resubmit",
        previousRequestId: "r2",
        processId: "p1",
        amendmentId: "a1",
      });
    });

    it("refuses another user, another process, and a second submission", () => {
      expect(() => submissionPolicy([approved], "u", "p1", amendment)).toThrowError(
        expect.objectContaining({ code: "RESUBMIT_NOT_ALLOWED" }),
      );
      expect(() => submissionPolicy([approved], "amy", "p2", amendment)).toThrowError(
        expect.objectContaining({ code: "RESUBMIT_NOT_ALLOWED" }),
      );
      const inReview = h({ id: "r2", sequence: 2, status: "in_review", initiatorId: "amy" });
      expect(() => submissionPolicy([approved, inReview], "amy", "p1", amendment)).toThrowError(
        expect.objectContaining({ code: "SUBMISSION_ACTIVE" }),
      );
    });
  });
});
