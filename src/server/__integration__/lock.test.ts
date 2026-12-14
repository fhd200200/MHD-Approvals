import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Op, type Model } from "@nocobase/database";
import { call, idOf, createWorld, type Agent, type World } from "./helpers";

/**
 * Locks set from the process: a record's lines are locked with it, some fields stay
 * writable (some only to given values), some fields are fixed in an amendment, approved
 * lines cannot be removed in an amendment, the result of a request writes fields, and
 * records approved before their locks can be locked afterwards.
 */

let w: World;
let root: Agent;
let keeperId: number;
let processId: number;
let looseProcessId: number;

type Summary = { id: number; version: number; status: string };

const keeper = () => w.app.agent().login(keeperId, "keeper");

const steps = () => [
  { id: "finance", title: "Finance", agreement: "any", reviewerIds: [idOf(w.users.fin1)] },
];

const base = () => ({
  title: "Purchase order",
  collectionName: "orders",
  mode: "record",
  titleField: "code",
  steps: steps(),
  statusField: "approval_status",
  lockAfterApproval: true,
  linesField: "lines",
  lockExceptions: {
    record: [{ field: "notes" }, { field: "state", values: ["closed"] }],
    lines: [{ field: "received" }],
  },
  resultFields: [
    { when: "approved", field: "state", value: "approved" },
    { when: "cancelled", field: "state", value: "cancelled" },
  ],
  amendment: { revisionField: "rev", fixedFields: ["manager", "state"] },
});

async function newOrder(code: string, lines = [{ name: "cement", qty: 10 }]) {
  const agent = await keeper();
  const res = await agent.resource("orders").create({
    values: { code, total: 100, state: "draft", managerId: w.users.manager.get("id") },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const id = (res.body.data as { id: number }).id;
  const lineIds: number[] = [];
  for (const line of lines) {
    const r = await agent.resource("orderLines").create({ values: { ...line, orderId: id } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    lineIds.push((r.body.data as { id: number }).id);
  }
  return { id, lineIds };
}

async function submit(orderId: number, process = processId) {
  const r = await call(await keeper(), "submit", { processId: process, sourceKey: orderId });
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as Summary;
}

async function approve(request: Summary) {
  const r = await call(await w.as("fin1"), "decide", {
    requestId: request.id,
    version: request.version,
    decision: "approve",
  });
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  expect((r.data as Summary).status).toBe("approved");
  return r.data as Summary;
}

async function approvedOrder(code: string, process = processId) {
  const order = await newOrder(code, [
    { name: "cement", qty: 10 },
    { name: "steel", qty: 3 },
  ]);
  const request = await approve(await submit(order.id, process));
  return { ...order, request };
}

async function amend(request: Summary) {
  const r = await call(await keeper(), "requestAmendment", {
    requestId: request.id,
    version: request.version,
    reason: "New prices",
  });
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as Summary;
}

const order = async (id: number) =>
  (await w.app.db.getRepository("orders").findOne({ filterByTk: id })) as Model;

const updateOrder = async (id: number, values: Record<string, unknown>) =>
  (await keeper()).resource("orders").update({ filterByTk: id, values });
const updateLine = async (id: number, values: Record<string, unknown>) =>
  (await keeper()).resource("orderLines").update({ filterByTk: id, values });
const addLine = async (orderId: number) =>
  (await keeper()).resource("orderLines").create({ values: { name: "sand", qty: 1, orderId } });
const removeLine = async (id: number) =>
  (await keeper()).resource("orderLines").destroy({ filterByTk: id });

const codeOf = (res: { body: unknown }) =>
  (res.body as { errors?: Array<{ code?: string }> }).errors?.[0]?.code;

beforeAll(async () => {
  w = await createWorld({ plugins: ["workflow"] });
  root = await w.as("root");
  const orderFields = w.app.db.getRepository("collections.fields", "orders");
  for (const values of [
    { name: "approval_status", type: "string", interface: "input" },
    { name: "state", type: "string", interface: "input" },
    { name: "notes", type: "string", interface: "input" },
    { name: "rev", type: "integer", interface: "integer" },
  ]) {
    await orderFields.create({ values, context: {} });
  }
  await w.app.db.getRepository("collections.fields", "orderLines").create({
    values: { name: "received", type: "integer", interface: "integer" },
    context: {},
  });

  await w.app.db.getRepository("roles").create({
    values: {
      name: "keeper",
      title: "Keeper",
      strategy: { actions: ["view", "create", "update", "destroy"] },
      snippets: ["pm.mhd-approvals.amend", "pm.mhd-approvals.cancel"],
    },
  });
  const user = await w.app.db.getRepository("users").create({
    values: { username: "kim", nickname: "kim", roles: ["keeper"] },
  });
  keeperId = user.get("id") as number;

  const saved = await call(root, "saveProcess", { values: base() });
  expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  processId = (saved.data as { id: number }).id;
  const loose = await call(root, "saveProcess", {
    values: {
      ...base(),
      title: "Loose order",
      lockAfterApproval: false,
      lockExceptions: undefined,
      resultFields: undefined,
      amendment: { revisionField: "rev", keepApprovedLines: false },
    },
  });
  expect(loose.status, JSON.stringify(loose.error)).toBe(200);
  looseProcessId = (loose.data as { id: number }).id;
}, 120_000);

afterAll(async () => {
  await w?.app.destroy();
});

describe("lines locked with the record", () => {
  it("locks the lines in review and after approval; nothing can be added", async () => {
    const { id, lineIds } = await newOrder("LK-1");
    const request = await submit(id);
    expect((await updateLine(lineIds[0]!, { qty: 99 })).status).toBe(423);
    expect((await removeLine(lineIds[0]!)).status).toBe(423);
    const added = await addLine(id);
    expect(added.status).toBe(423);
    expect(codeOf(added)).toBe("RECORD_LOCKED");

    await approve(request);
    expect((await updateLine(lineIds[0]!, { qty: 99 })).status).toBe(423);
    expect((await addLine(id)).status).toBe(423);
    expect((await removeLine(lineIds[0]!)).status).toBe(423);
  }, 60_000);

  it("frees the lines when the record is not kept locked", async () => {
    const { id, lineIds } = await newOrder("LK-2");
    const request = await submit(id, looseProcessId);
    expect((await addLine(id)).status).toBe(423);
    await approve(request);
    expect((await updateLine(lineIds[0]!, { qty: 11 })).status).toBe(200);
    expect((await addLine(id)).status).toBe(200);
  }, 60_000);
});

describe("fields still writable while locked", () => {
  it("lets the listed fields and values through, and nothing else", async () => {
    const { id, lineIds } = await approvedOrder("LK-3");
    expect((await updateOrder(id, { notes: "Delivered late" })).status).toBe(200);
    expect((await updateOrder(id, { state: "closed" })).status).toBe(200);
    expect((await order(id)).get("state")).toBe("closed");

    const value = await updateOrder(id, { state: "draft" });
    expect(value.status).toBe(423);
    expect(codeOf(value)).toBe("RECORD_LOCKED");
    const other = await updateOrder(id, { total: 1, notes: "x" });
    expect(other.status).toBe(423);
    expect((await order(id)).get("notes")).toBe("Delivered late");

    expect((await updateLine(lineIds[0]!, { received: 4 })).status).toBe(200);
    expect((await updateLine(lineIds[0]!, { qty: 4 })).status).toBe(423);
  }, 60_000);

  it("lets a save that changes nothing through (timestamps aside)", async () => {
    const { id, lineIds } = await approvedOrder("LK-4");
    const current = await order(id);
    const same = await updateOrder(id, {
      code: current.get("code"),
      total: current.get("total"),
    });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    expect((await updateLine(lineIds[0]!, { qty: 10 })).status).toBe(200);
  }, 60_000);
});

describe("the result of a request writes fields", () => {
  it("writes on approval and on cancellation", async () => {
    const { id, request } = await approvedOrder("LK-5");
    expect((await order(id)).get("state")).toBe("approved");
    const cancelled = await call(await keeper(), "cancel", {
      requestId: request.id,
      version: request.version,
      reason: "Supplier withdrew",
    });
    expect(cancelled.status, JSON.stringify(cancelled.error)).toBe(200);
    expect((await order(id)).get("state")).toBe("cancelled");
    // Still locked, as a cancelled request keeps its locks.
    expect((await updateOrder(id, { total: 5 })).status).toBe(423);
  }, 60_000);
});

describe("amendments", () => {
  it("keeps the fixed fields and the approved lines; new lines come and go", async () => {
    const { id, lineIds, request } = await approvedOrder("LK-6");
    await amend(request);
    const fixed = await updateOrder(id, { managerId: w.users.alice.get("id") });
    expect(fixed.status).toBe(409);
    expect(codeOf(fixed)).toBe("FIXED_IN_AMENDMENT");
    expect(codeOf(await updateOrder(id, { state: "closed" }))).toBe("FIXED_IN_AMENDMENT");
    expect((await updateOrder(id, { total: 300 })).status).toBe(200);

    expect((await updateLine(lineIds[0]!, { qty: 12 })).status).toBe(200);
    const removed = await removeLine(lineIds[1]!);
    expect(removed.status).toBe(409);
    expect(codeOf(removed)).toBe("APPROVED_LINE");
    const added = await addLine(id);
    expect(added.status).toBe(200);
    const newLine = (added.body.data as { id: number }).id;
    expect((await removeLine(newLine)).status).toBe(200);
    expect((await addLine(id)).status).toBe(200);

    // Approved: the record, its lines and the new line are locked again.
    const resubmitted = await submit(id);
    const approved = await approve(resubmitted);
    expect(approved.status).toBe("approved");
    expect((await order(id)).get("rev")).toBe(1);
    expect((await order(id)).get("state")).toBe("approved");
    expect((await updateLine(lineIds[0]!, { qty: 1 })).status).toBe(423);
    expect((await addLine(id)).status).toBe(423);
    const markers = await w.app.db.getModel("mhdApprovalLocks").count({
      where: { recordKey: { [Op.startsWith]: "~" } },
    });
    expect(markers).toBe(0);
  }, 90_000);

  it("relocks the lines when an amendment is discarded", async () => {
    const { id, lineIds, request } = await approvedOrder("LK-7");
    const started = await amend(request);
    expect((await updateLine(lineIds[0]!, { qty: 50 })).status).toBe(200);
    const discarded = await call(await keeper(), "discardAmendment", {
      requestId: request.id,
      version: started.version,
    });
    expect(discarded.status, JSON.stringify(discarded.error)).toBe(200);
    const line = await w.app.db.getRepository("orderLines").findOne({ filterByTk: lineIds[0] });
    expect(line?.get("qty")).toBe(10);
    expect((await updateLine(lineIds[0]!, { qty: 1 })).status).toBe(423);
    expect((await addLine(id)).status).toBe(423);
  }, 60_000);

  it("lets approved lines go when the process allows it", async () => {
    const { lineIds, request } = await approvedOrder("LK-8", looseProcessId);
    await amend(request);
    expect((await removeLine(lineIds[1]!)).status).toBe(200);
  }, 60_000);
});

describe("locking records approved before", () => {
  it("locks the record and its lines, and leaves the rest", async () => {
    const saved = await call(root, "saveProcess", {
      values: { ...base(), title: "Later locked", lockAfterApproval: false },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const id = (saved.data as { id: number }).id;
    const refused = await call(root, "lockApproved", { id });
    expect(refused.error?.code).toBe("INVALID_PROCESS");

    const first = await approvedOrder("LK-9", id);
    const pending = await newOrder("LK-10");
    await submit(pending.id, id);
    expect((await updateLine(first.lineIds[0]!, { qty: 2 })).status).toBe(200);

    const again = await call(root, "saveProcess", {
      id,
      values: { ...base(), title: "Later locked", lockAfterApproval: true },
    });
    expect(again.status, JSON.stringify(again.error)).toBe(200);
    expect((await call(await w.as("alice"), "lockApproved", { id })).status).toBe(403);
    const locked = await call(root, "lockApproved", { id });
    expect(locked.status, JSON.stringify(locked.error)).toBe(200);
    expect(locked.data).toEqual({ locked: 1, skipped: 0 });
    expect((await updateLine(first.lineIds[0]!, { qty: 3 })).status).toBe(423);
    expect((await addLine(first.id)).status).toBe(423);
    expect((await updateOrder(first.id, { notes: "ok" })).status).toBe(200);

    expect((await call(root, "lockApproved", { id })).data).toEqual({ locked: 0, skipped: 1 });
  }, 90_000);
});

describe("settings", () => {
  it("reads lines saved under the amendment setting", async () => {
    const saved = await call(root, "saveProcess", {
      values: {
        ...base(),
        title: "Old shape",
        linesField: undefined,
        amendment: { linesField: "lines", revisionField: "rev" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const row = (await call(root, "getProcess", { id: (saved.data as { id: number }).id }))
      .data as { linesField: string; amendment: { linesField: string } };
    expect(row.linesField).toBe("lines");
    expect(row.amendment.linesField).toBe("lines");
  });

  it("refuses settings that do not fit", async () => {
    const bad = async (values: Record<string, unknown>) =>
      (await call(root, "saveProcess", { values: { ...base(), ...values } })).error?.code;
    expect(await bad({ linesField: "manager" })).toBe("INVALID_PROCESS");
    expect(await bad({ mode: "items", itemsField: "lines" })).toBe("INVALID_INPUT");
    expect(
      await bad({ lockExceptions: { record: [{ field: "approval_status" }], lines: [] } }),
    ).toBe("INVALID_PROCESS");
    expect(await bad({ lockExceptions: { record: [{ field: "id" }], lines: [] } })).toBe(
      "INVALID_PROCESS",
    );
    expect(await bad({ lockExceptions: { record: [{ field: "lines" }], lines: [] } })).toBe(
      "INVALID_PROCESS",
    );
    expect(await bad({ lockExceptions: { record: [], lines: [{ field: "orderId" }] } })).toBe(
      "INVALID_PROCESS",
    );
    expect(
      await bad({
        resultFields: [
          { when: "approved", field: "state", value: "a" },
          { when: "approved", field: "state", value: "b" },
        ],
      }),
    ).toBe("INVALID_INPUT");
    expect(await bad({ resultFields: [{ when: "approved", field: "rev", value: 1 }] })).toBe(
      "INVALID_PROCESS",
    );
    expect(await bad({ amendment: { fixedFields: ["nope"] } })).toBe("INVALID_PROCESS");
  });
});
