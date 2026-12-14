import { describe, expect, it } from "vitest";
import type { AmendmentRow, RequestDetail } from "../../api";
import {
  availableActions,
  commentRequired,
  decisionItemKeys,
  shownAmendment,
  stepTurns,
  timeline,
} from "../logic";

const detail = (over: Partial<RequestDetail> = {}): RequestDetail => ({
  id: 1,
  processId: 1,
  processTitle: "P",
  customPage: false,
  mode: "record",
  sourceCollection: "orders",
  sourceKey: "1",
  title: "PO-1",
  status: "in_review",
  version: 1,
  currentStep: 0,
  initiator: { id: "2", name: "Sara" },
  createdAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  steps: [
    { id: "a", title: "Manager", agreement: "all", reviewers: [] },
    { id: "b", title: "", agreement: "any", reviewers: [] },
  ],
  items: [],
  events: [],
  permissions: {
    decidableItemKeys: [],
    canReturn: false,
    canWithdraw: false,
    canCancel: false,
    canResubmit: false,
  },
  snapshot: { record: {}, items: [] },
  ...over,
});
const perms = (p: Partial<RequestDetail["permissions"]>) => ({
  permissions: { ...detail().permissions, ...p },
});

describe("availableActions", () => {
  it("offers decisions to a reviewer with something to decide", () => {
    expect(availableActions(detail(perms({ decidableItemKeys: ["1"], canReturn: true })))).toEqual([
      "approve",
      "reject",
      "return",
    ]);
  });

  it("offers withdraw to the initiator", () => {
    expect(availableActions(detail(perms({ canWithdraw: true })))).toEqual(["withdraw"]);
  });

  it("offers nothing once the request is closed", () => {
    expect(
      availableActions(detail({ status: "approved", ...perms({ decidableItemKeys: ["1"] }) })),
    ).toEqual([]);
  });

  it("offers cancel on an approved request to a reader allowed to cancel", () => {
    for (const status of ["approved", "partially_approved"] as const) {
      expect(availableActions(detail({ status, ...perms({ canCancel: true }) }))).toEqual([
        "cancel",
      ]);
    }
    expect(availableActions(detail({ status: "approved" }))).toEqual([]);
    expect(
      availableActions(detail({ status: "cancelled", ...perms({ canCancel: true }) })),
    ).toEqual([]);
  });

  it("requires comments for reject, return and cancel only", () => {
    expect(
      ["approve", "reject", "return", "withdraw", "cancel"].map((a) => commentRequired(a as never)),
    ).toEqual([false, true, true, false, true]);
  });
});

describe("decisionItemKeys", () => {
  it("sends no keys for whole-record requests", () => {
    expect(decisionItemKeys(detail(perms({ decidableItemKeys: ["1"] })), ["1"])).toBeUndefined();
  });

  it("sends all decidable items, or the chosen ones the reader may decide", () => {
    const d = detail({ mode: "items", ...perms({ decidableItemKeys: ["1", "2", "3"] }) });
    expect(decisionItemKeys(d)).toEqual(["1", "2", "3"]);
    expect(decisionItemKeys(d, ["2", "9"])).toEqual(["2"]);
  });
});

describe("timeline", () => {
  it("describes each event", () => {
    const at = "2026-01-01T00:00:00Z";
    const sara = { id: "2", name: "Sara" };
    const d = detail({
      mode: "items",
      events: [
        {
          type: "submitted",
          actor: sara,
          stepIndex: null,
          comment: "go",
          data: null,
          createdAt: at,
        },
        {
          type: "decided",
          actor: sara,
          stepIndex: 0,
          comment: null,
          data: { decision: "approve", itemKeys: ["1", "2"] },
          createdAt: at,
        },
        {
          type: "advanced",
          actor: null,
          stepIndex: 1,
          comment: null,
          data: { fromStep: 0 },
          createdAt: at,
        },
        {
          type: "completed",
          actor: null,
          stepIndex: null,
          comment: null,
          data: { status: "rejected" },
          createdAt: at,
        },
      ],
    });
    expect(timeline(d).map((e) => [e.text, e.params, e.color, e.actor, e.comment])).toEqual([
      ["Submitted", {}, "blue", "Sara", "go"],
      [
        "Items approved at {{step}}: {{count}}",
        { step: "Manager", count: 2 },
        "green",
        "Sara",
        null,
      ],
      ["Moved to {{step}}", { step: "#2" }, "blue", null, null],
      ["Rejected", {}, "red", null, null],
    ]);
  });
  it("says when a workflow submitted the request", () => {
    const at = "2026-01-01T00:00:00Z";
    const event = (type: "submitted" | "resubmitted", data: Record<string, unknown> | null) => ({
      type,
      actor: { id: "2", name: "Sara" },
      stepIndex: 0,
      comment: null,
      data,
      createdAt: at,
    });
    const d = detail({
      events: [
        event("submitted", { via: "workflow" }),
        event("resubmitted", { previousRequestId: "1", via: "workflow" }),
        event("resubmitted", { previousRequestId: "1" }),
      ],
    });
    expect(timeline(d).map((e) => [e.text, e.actor])).toEqual([
      ["Submitted by a workflow", "Sara"],
      ["Submitted again by a workflow", "Sara"],
      ["Submitted again", "Sara"],
    ]);
  });
  it("shows a cancellation with who cancelled and why", () => {
    const d = detail({
      status: "cancelled",
      events: [
        {
          type: "cancelled",
          actor: { id: "3", name: "Omar" },
          stepIndex: null,
          comment: "Supplier withdrew",
          data: { previousStatus: "approved" },
          createdAt: "2026-01-01T00:00:00Z",
        },
      ],
    });
    expect(timeline(d).map((e) => [e.text, e.color, e.actor, e.comment])).toEqual([
      ["Approval cancelled", "red", "Omar", "Supplier withdrew"],
    ]);
  });
});

describe("stepTurns", () => {
  it("groups a sequence step's reviewers by turn, with each turn's state", () => {
    const r = (id: string, tier: number, task: string | null) => ({ id, name: id, tier, task });
    expect(
      stepTurns({
        id: "s",
        title: "S",
        agreement: "sequence",
        reviewers: [
          r("A", 0, "done"),
          r("B", 1, "pending"),
          r("C", 1, "done"),
          r("D", 2, "waiting"),
        ],
      }),
    ).toEqual([
      { names: ["A"], state: "done" },
      { names: ["B", "C"], state: "now" },
      { names: ["D"], state: "later" },
    ]);
  });
});

describe("amendments", () => {
  const amendment = (over: Partial<AmendmentRow> = {}): AmendmentRow => ({
    id: 5,
    revision: 1,
    status: "open",
    reason: "New prices",
    actor: { id: "2", name: "Sara" },
    baseRequestId: 1,
    requestId: null,
    closedHow: null,
    closedAt: null,
    createdAt: "2026-01-02T00:00:00Z",
    ...over,
  });

  it("offers amend and discard on the approved request from the server's permissions", () => {
    expect(availableActions(detail({ status: "approved", ...perms({ canAmend: true }) }))).toEqual([
      "amend",
    ]);
    expect(
      availableActions(
        detail({ status: "approved", ...perms({ canDiscardAmendment: true, canCancel: false }) }),
      ),
    ).toEqual(["discardAmendment"]);
  });

  it("offers discard on a returned amendment to its submitter only", () => {
    const returned = {
      id: 9,
      status: "returned" as const,
      amendmentId: 5,
      amendments: [amendment({ requestId: 9 })],
    };
    expect(availableActions(detail({ ...returned, ...perms({ canResubmit: true }) }))).toEqual([
      "discardAmendment",
    ]);
    expect(availableActions(detail(returned))).toEqual([]);
    // A plain returned request offers nothing here (submitting again is the record's action).
    expect(
      availableActions(detail({ status: "returned", ...perms({ canResubmit: true }) })),
    ).toEqual([]);
  });

  it("needs a reason to amend", () => {
    expect(commentRequired("amend")).toBe(true);
    expect(commentRequired("discardAmendment")).toBe(false);
  });

  it("finds the amendment a request shows: the one it submits, or the one open on it", () => {
    const open = amendment();
    expect(shownAmendment(detail({ status: "approved", amendments: [open] }))).toBe(open);
    const applied = amendment({ status: "applied", requestId: 9 });
    expect(shownAmendment(detail({ id: 9, amendmentId: 5, amendments: [applied] }))).toBe(applied);
    // A closed amendment of an approved request is not shown on it.
    expect(shownAmendment(detail({ status: "approved", amendments: [applied] }))).toBeUndefined();
  });

  it("describes the amendment events in the timeline", () => {
    const event = (
      type: RequestDetail["events"][number]["type"],
      data: Record<string, unknown>,
    ) => ({
      type,
      actor: { id: "2", name: "Sara" },
      stepIndex: null,
      comment: null,
      data,
      createdAt: "2026-01-02T00:00:00Z",
    });
    const entries = timeline(
      detail({
        events: [
          event("amendment_started", { amendment: { revision: 2 } }),
          event("amendment_applied", { amendment: { revision: 2 } }),
          event("amendment_restored", { amendment: { revision: 3, how: "rejected" } }),
          event("amendment_restored", { amendment: { revision: 4, how: "discarded" } }),
        ],
      }),
    );
    expect(entries.map((e) => [e.text, e.params.revision, e.color])).toEqual([
      ["Amendment R{{revision}} requested", 2, "orange"],
      ["Amendment R{{revision}} approved", 2, "green"],
      ["Amendment R{{revision}} rejected: the record was set back to this version", 3, "gray"],
      ["Amendment R{{revision}} discarded: the record was set back to this version", 4, "gray"],
    ]);
  });
});
