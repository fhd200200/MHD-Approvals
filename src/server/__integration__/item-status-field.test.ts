import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type MhdApprovalsServer from "../plugin";
import { call, createOrder, createWorld, idOf, type Agent, type World } from "./helpers";

/**
 * The item status field: in line items mode, the plugin keeps a field of each item equal to
 * the item's status, and nothing else may change it.
 */

let w: World;
let plugin: MhdApprovalsServer;
let root: Agent;
let processId: number;

const values = (extra: Record<string, unknown> = {}) => ({
  title: "Order lines",
  collectionName: "orders",
  mode: "items",
  itemsField: "lines",
  titleField: "code",
  steps: [
    { id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" },
    { id: "finance", title: "Finance", agreement: "any", reviewerIds: [idOf(w.users.fin1)] },
  ],
  itemStatusField: "item_approval_status",
  ...extra,
});

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > end) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const lineStatuses = async (ids: number[]) => {
  const rows = await w.app.db.getModel("orderLines").findAll({ where: { id: ids } });
  const byId = new Map(rows.map((r) => [r.get("id") as number, r.get("item_approval_status")]));
  return ids.map((id) => byId.get(id) ?? null);
};

async function newOrder(code: string, lines = 3) {
  return createOrder(await w.as("alice"), {
    code,
    total: 100,
    managerId: w.users.manager.get("id") as number,
    lines: Array.from({ length: lines }, (_, i) => ({ name: `L${i}`, qty: 1 })),
  });
}

async function act(
  user: keyof World["users"],
  action: string,
  input: Record<string, unknown>,
): Promise<{ id: number; version: number; status: string }> {
  const r = await call(await w.as(user), action, input);
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as never;
}

const submit = (process: number, sourceKey: number) =>
  act("alice", "submit", { processId: process, sourceKey });

beforeAll(async () => {
  w = await createWorld({ plugins: ["workflow"] });
  plugin = w.app.pm.get("mhd-approvals") as unknown as MhdApprovalsServer;
  const fields = w.app.db.getRepository("collections.fields", "orderLines");
  await fields.create({
    values: {
      name: "item_approval_status",
      type: "string",
      interface: "select",
      uiSchema: { type: "string", "x-component": "Select", enum: [] },
    },
    context: {},
  });
  await fields.create({
    values: {
      name: "required_state",
      type: "string",
      interface: "input",
      allowNull: false,
      defaultValue: "x",
    },
    context: {},
  });
  root = await w.as("root");
  const saved = await call(root, "saveProcess", { values: values() });
  expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  processId = (saved.data as { id: number }).id;
});

afterAll(async () => {
  await w?.app.destroy();
});

describe("item status field: settings", () => {
  it.each([
    [{ mode: "record", itemsField: undefined }, "needs the line items mode"],
    [{ itemStatusField: "orderId" }, "link to the record"],
    [{ itemStatusField: "qty" }, "single line text or select"],
    [{ itemStatusField: "required_state" }, "must accept empty values"],
    [{ itemStatusField: "nothing" }, "is not a field"],
  ])("refuses %j", async (extra, message) => {
    const res = await call(root, "saveProcess", { values: values({ title: "Bad", ...extra }) });
    expect(res.status).toBe(422);
    expect(res.error?.message).toContain(message);
  });
});

describe("item status field: follows each item", () => {
  it("in review, rejected at once, approved at the end; the items' updatedAt stays", async () => {
    const order = await newOrder("IS-1");
    const ids = order.lines.map((l) => l.id);
    const before = await w.app.db.getModel("orderLines").findAll({ where: { id: ids } });
    const stamps = before.map((r) => (r.get("updatedAt") as Date).getTime());

    const r = await submit(processId, order.id);
    expect(await lineStatuses(ids)).toEqual(["in_review", "in_review", "in_review"]);

    const rejected = await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      itemKeys: [ids[0]],
      comment: "No",
    });
    expect(await lineStatuses(ids)).toEqual(["rejected", "in_review", "in_review"]);
    const approved = await act("manager", "decide", {
      requestId: r.id,
      version: rejected.version,
      decision: "approve",
      itemKeys: [ids[1], ids[2]],
    });
    // Approved at the first step: still in review until the last one.
    expect(await lineStatuses(ids)).toEqual(["rejected", "in_review", "in_review"]);
    const done = await act("fin1", "decide", {
      requestId: r.id,
      version: approved.version,
      decision: "approve",
      itemKeys: [ids[1], ids[2]],
    });
    expect(done.status).toBe("partially_approved");
    expect(await lineStatuses(ids)).toEqual(["rejected", "approved", "approved"]);

    const after = await w.app.db.getModel("orderLines").findAll({ where: { id: ids } });
    expect(after.map((r) => (r.get("updatedAt") as Date).getTime())).toEqual(stamps);

    // Cancelled: every item.
    const cancelled = await act("root", "cancel", {
      requestId: r.id,
      version: done.version,
      reason: "Supplier closed",
    });
    expect(cancelled.status).toBe("cancelled");
    expect(await lineStatuses(ids)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });

  it("returned and withdrawn: the undecided items follow, a rejected one stays", async () => {
    const order = await newOrder("IS-2");
    const ids = order.lines.map((l) => l.id);
    const r = await submit(processId, order.id);
    const rejected = await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      itemKeys: [ids[0]],
      comment: "No",
    });
    await act("manager", "return", {
      requestId: r.id,
      version: rejected.version,
      comment: "Fix it",
    });
    expect(await lineStatuses(ids)).toEqual(["rejected", "returned", "returned"]);

    // Resubmitted: every item of the new request is in review again.
    const again = await submit(processId, order.id);
    expect(await lineStatuses(ids)).toEqual(["in_review", "in_review", "in_review"]);
    await act("alice", "withdraw", { requestId: again.id, version: again.version });
    expect(await lineStatuses(ids)).toEqual(["withdrawn", "withdrawn", "withdrawn"]);
  });

  it("runs the items' workflows once for each item whose status changes", async () => {
    const workflow = await w.app.db.getRepository("workflows").create({
      values: {
        title: "On item status",
        type: "collection",
        enabled: true,
        sync: false,
        config: { mode: 2, collection: "orderLines", changed: ["item_approval_status"] },
      },
    });
    const order = await newOrder("IS-3", 2);
    await submit(processId, order.id);
    const runs = await until(
      () =>
        w.app.db.getRepository("executions").count({ filter: { workflowId: workflow.get("id") } }),
      (n) => n >= 2,
    );
    expect(runs).toBe(2);
    await workflow.update({ enabled: false });
  });

  it("skips a field that was deleted, and the decision goes on", async () => {
    await w.app.db.getRepository("collections.fields", "orderLines").create({
      values: { name: "gone_status", type: "string", interface: "input" },
      context: {},
    });
    const saved = await call(root, "saveProcess", {
      values: values({ title: "Gone", itemStatusField: "gone_status" }),
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const order = await newOrder("IS-4", 1);
    const r = await submit((saved.data as { id: number }).id, order.id);
    await (
      w.app.db.getRepository("collections.fields", "orderLines") as unknown as {
        destroy: (o: unknown) => Promise<unknown>;
      }
    ).destroy({ filter: { name: "gone_status" }, context: {} });
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      itemKeys: [order.lines[0]!.id],
      comment: "No",
    });
  });
});

describe("item status field: protected", () => {
  it("refuses a manual change and drops a new item's value", async () => {
    const order = await newOrder("IS-5", 1);
    const r = await submit(processId, order.id);
    await act("manager", "return", { requestId: r.id, version: r.version, comment: "x" });
    const alice = await w.as("alice");
    const edit = await alice.resource("orderLines").update({
      filterByTk: order.lines[0]!.id,
      values: { item_approval_status: "approved" },
    });
    expect(edit.status).toBe(403);
    expect((edit.body as { errors: Array<{ code: string }> }).errors[0]!.code).toBe(
      "STATUS_FIELD_PROTECTED",
    );
    const created = await alice.resource("orderLines").create({
      values: { name: "Copy", qty: 1, orderId: order.id, item_approval_status: "approved" },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const id = (created.body.data as { id: number }).id;
    expect(await lineStatuses([id])).toEqual([null]);
  });
});

describe("item status field: filling existing records", () => {
  it("fills the items of each record's latest request, without workflows", async () => {
    const plain = await call(root, "saveProcess", {
      values: values({ title: "Later", itemStatusField: undefined }),
    });
    const id = (plain.data as { id: number }).id;
    const order = await newOrder("IS-6", 2);
    const ids = order.lines.map((l) => l.id);
    const r = await submit(id, order.id);
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      itemKeys: [ids[0]],
      comment: "No",
    });
    expect(await lineStatuses(ids)).toEqual([null, null]);

    const set = await call(root, "saveProcess", { id, values: values({ title: "Later" }) });
    expect(set.status, JSON.stringify(set.error)).toBe(200);
    const writer = plugin.service.store.status;
    writer.itemBackfillRecords = 1;
    try {
      const result = await call(root, "backfillStatus", { id });
      expect(result.status, JSON.stringify(result.error)).toBe(200);
      expect(result.data).toMatchObject({ items: 2 });
    } finally {
      writer.itemBackfillRecords = 50;
    }
    expect(await lineStatuses(ids)).toEqual(["rejected", "in_review"]);
    const again = await call(root, "backfillStatus", { id });
    expect(again.data).toMatchObject({ items: 0 });
  });

  it("a backfill running during a decision does not overwrite the decision's item status", async () => {
    const order = await newOrder("IS-7", 2);
    const ids = order.lines.map((l) => l.id);
    const r = await submit(processId, order.id);
    // As if submitted before the process had the field: empty, so the backfill fills it.
    await w.app.db
      .getModel("orderLines")
      .update({ item_approval_status: null }, { where: { id: ids }, hooks: false });

    // A decision in progress: the first item is rejected and its status written, not committed.
    const t = await w.app.db.sequelize.transaction({ isolationLevel: "READ COMMITTED" as never });
    await w.app.db
      .getModel("mhdApprovalItems")
      .update(
        { status: "rejected" },
        { where: { requestId: r.id, itemKey: String(ids[0]) }, transaction: t },
      );
    await plugin.service.store.status.writeItems(
      "orderLines",
      "item_approval_status",
      [{ key: String(ids[0]), status: "rejected" }],
      t,
    );

    const backfill = plugin.service.store.status.backfill(processId);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await t.commit();
    await backfill;
    expect(await lineStatuses(ids)).toEqual(["rejected", "in_review"]);
  });

  it("fills only the items of processes using the same items field", async () => {
    // Another items field of the same collection, whose items have a field of the same name.
    await w.app.db.getRepository("collections").create({
      values: {
        name: "orderNotes",
        fields: [
          { name: "text", type: "string" },
          { name: "item_approval_status", type: "string", interface: "select" },
        ],
      },
      context: {},
    });
    await w.app.db.getRepository("collections.fields", "orders").create({
      values: { name: "notes", type: "hasMany", target: "orderNotes", foreignKey: "orderId" },
      context: {},
    });
    const notes = await call(root, "saveProcess", {
      values: values({ title: "Notes", itemsField: "notes" }),
    });
    expect(notes.status, JSON.stringify(notes.error)).toBe(200);

    // A line without a request, and a note with the same key in a rejected request.
    const plain = await newOrder("IS-8", 1);
    const lineId = plain.lines[0]!.id;
    const other = await newOrder("IS-9", 0);
    await w.app.db.sequelize.transaction((transaction) =>
      w.app.db
        .getModel("orderNotes")
        .create({ id: lineId, text: "N", orderId: other.id }, { transaction }),
    );
    const r = await submit((notes.data as { id: number }).id, other.id);
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      itemKeys: [lineId],
      comment: "No",
    });

    const result = await call(root, "backfillStatus", { id: processId });
    expect(result.status, JSON.stringify(result.error)).toBe(200);
    expect(await lineStatuses([lineId])).toEqual([null]);
  });
});
