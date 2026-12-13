import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DataTypes, Field, type Model } from "@nocobase/database";
import type MhdApprovalsServer from "../plugin";
import { call, createOrder, createWorld, idOf, type Agent, type World } from "./helpers";

/**
 * The status field: the plugin keeps a field of the record equal to its latest request's
 * status, and nothing else may change it.
 */

let w: World;
let plugin: MhdApprovalsServer;
let root: Agent;
let recordProcess: number;
let itemsProcess: number;

const STATUS_CHOICES = [
  "in_review",
  "approved",
  "partially_approved",
  "rejected",
  "returned",
  "withdrawn",
].map((value) => ({ value, label: value }));

const recordValues = (w: World, extra: Record<string, unknown> = {}) => ({
  title: "Order sign-off",
  collectionName: "orders",
  mode: "record",
  titleField: "code",
  steps: [
    { id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" },
    { id: "finance", title: "Finance", agreement: "any", reviewerIds: [idOf(w.users.fin1)] },
  ],
  statusField: "approval_status",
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

const order = (id: number) => w.app.db.getRepository("orders").findOne({ filterByTk: id });
const statusOf = async (id: number) => (await order(id))?.get("approval_status") ?? null;

async function newOrder(code: string, lines: number = 0) {
  const alice = await w.as("alice");
  return createOrder(alice, {
    code,
    total: 100,
    managerId: w.users.manager.get("id") as number,
    lines: Array.from({ length: lines }, (_, i) => ({ name: `L${i}`, qty: 1 })),
  });
}

async function submit(processId: number, sourceKey: number, as: keyof World["users"] = "alice") {
  const r = await call(await w.as(as), "submit", { processId, sourceKey });
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as { id: number; version: number };
}

async function act(
  user: keyof World["users"],
  action: string,
  values: Record<string, unknown>,
): Promise<{ id: number; version: number; status: string }> {
  const r = await call(await w.as(user), action, values);
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as never;
}

beforeAll(async () => {
  w = await createWorld({ plugins: ["workflow"] });
  plugin = w.app.pm.get("mhd-approvals") as unknown as MhdApprovalsServer;
  const fields = w.app.db.getRepository("collections.fields", "orders");
  await fields.create({
    values: {
      name: "approval_status",
      type: "string",
      interface: "select",
      uiSchema: { type: "string", "x-component": "Select", enum: STATUS_CHOICES },
    },
    context: {},
  });
  await fields.create({
    values: { name: "note", type: "string", interface: "input" },
    context: {},
  });
  root = await w.as("root");
  const saved = await call(root, "saveProcess", { values: recordValues(w) });
  expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  recordProcess = (saved.data as { id: number }).id;
  const items = await call(root, "saveProcess", {
    values: {
      ...recordValues(w),
      title: "Order lines",
      mode: "items",
      itemsField: "lines",
      steps: [{ id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" }],
    },
  });
  expect(items.status, JSON.stringify(items.error)).toBe(200);
  itemsProcess = (items.data as { id: number }).id;
});

afterAll(async () => {
  await w?.app.destroy();
});

describe("status field: process settings", () => {
  it.each([
    ["code", "is used by the process"],
    ["total", "single line text or select"],
    ["manager", "single line text or select"],
    ["nothing", "is not a field"],
  ])("refuses %s", async (statusField, message) => {
    const r = await call(root, "saveProcess", { values: recordValues(w, { statusField }) });
    expect(r.status).toBe(422);
    expect(r.error?.message).toContain(message);
  });

  it("refuses a required field: new records would fail to save", async () => {
    await w.app.db.getRepository("collections.fields", "orders").create({
      values: {
        name: "requiredState",
        type: "string",
        interface: "input",
        allowNull: false,
        defaultValue: "x",
      },
      context: {},
    });
    const r = await call(root, "saveProcess", {
      values: recordValues(w, { statusField: "requiredState" }),
    });
    expect(r.status).toBe(422);
    expect(r.error?.message).toContain("cannot be required");
  });

  it("refuses a field used by a step condition", async () => {
    const values = recordValues(w, { statusField: "note" });
    values.steps[0] = {
      ...values.steps[0],
      conditions: [{ field: "note", operator: "notEmpty" }],
    } as never;
    const r = await call(root, "saveProcess", { values });
    expect(r.status).toBe(422);
  });

  it("clears the setting when a save leaves it out", async () => {
    const created = await call(root, "saveProcess", { values: recordValues(w, { title: "Tmp" }) });
    const id = (created.data as { id: number }).id;
    const values: Record<string, unknown> = recordValues(w, { title: "Tmp" });
    delete values.statusField;
    expect((await call(root, "saveProcess", { id, values })).status).toBe(200);
    const row = await call(root, "getProcess", { id });
    expect((row.data as { statusField: string | null }).statusField).toBeNull();
    await call(root, "deleteProcess", { id });
  });
});

describe("status field: written with each change", () => {
  it("follows the request from submission to approval", async () => {
    const o = await newOrder("SF-1");
    expect(await statusOf(o.id)).toBeNull();
    let r = await submit(recordProcess, o.id);
    expect(await statusOf(o.id)).toBe("in_review");

    // The first step ends, the request is still in review.
    r = await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "approve",
    });
    expect(await statusOf(o.id)).toBe("in_review");
    await act("fin1", "decide", { requestId: r.id, version: r.version, decision: "approve" });
    expect(await statusOf(o.id)).toBe("approved");
  });

  it("writes rejected, returned, withdrawn and in review again on resubmission", async () => {
    const o = await newOrder("SF-2");
    let r = await submit(recordProcess, o.id);
    await act("manager", "return", { requestId: r.id, version: r.version, comment: "Fix" });
    expect(await statusOf(o.id)).toBe("returned");

    r = await submit(recordProcess, o.id);
    expect(await statusOf(o.id)).toBe("in_review");
    await act("alice", "withdraw", { requestId: r.id, version: r.version });
    expect(await statusOf(o.id)).toBe("withdrawn");

    r = await submit(recordProcess, o.id);
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      comment: "No",
    });
    expect(await statusOf(o.id)).toBe("rejected");
  });

  it("writes partially approved for line items", async () => {
    const o = await newOrder("SF-3", 2);
    const r = await submit(itemsProcess, o.id);
    const half = await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "approve",
      itemKeys: [o.lines[0]!.id],
    });
    expect(await statusOf(o.id)).toBe("in_review");
    await act("manager", "decide", {
      requestId: r.id,
      version: half.version,
      decision: "reject",
      itemKeys: [o.lines[1]!.id],
      comment: "Not needed",
    });
    expect(await statusOf(o.id)).toBe("partially_approved");
  });

  it("leaves updatedAt and updatedBy as they were", async () => {
    const o = await newOrder("SF-4");
    const before = await order(o.id);
    const r = await submit(recordProcess, o.id);
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      comment: "x",
    });
    const after = await order(o.id);
    expect(after?.get("approval_status")).toBe("rejected");
    expect(after?.get("updatedAt")).toEqual(before?.get("updatedAt"));
    expect(after?.get("updatedById")).toEqual(before?.get("updatedById"));
  });

  it("is undone with the transaction", async () => {
    const o = await newOrder("SF-5");
    const t = await w.app.db.sequelize.transaction();
    await plugin.service.store.status.write(
      "orders",
      String(o.id),
      "approval_status",
      "approved",
      t,
    );
    await t.rollback();
    expect(await statusOf(o.id)).toBeNull();
  });

  it("runs the record's after-update workflows", async () => {
    const workflow = await w.app.db.getRepository("workflows").create({
      values: {
        title: "On status",
        type: "collection",
        enabled: true,
        sync: false,
        config: { mode: 2, collection: "orders", changed: ["approval_status"] },
      },
    });
    const o = await newOrder("SF-6");
    await submit(recordProcess, o.id);
    const executions = await until(
      () =>
        w.app.db.getRepository("executions").count({ filter: { workflowId: workflow.get("id") } }),
      (n) => n > 0,
    );
    expect(executions).toBe(1);
    await workflow.update({ enabled: false });
  });
});

describe("status field: protected", () => {
  it("passes the lock but nothing else does", async () => {
    const o = await newOrder("SF-7");
    await submit(recordProcess, o.id);
    const alice = await w.as("alice");
    const edit = await alice.resource("orders").update({ filterByTk: o.id, values: { note: "x" } });
    expect(edit.status).toBe(423);
  });

  it("refuses a manual change, through the API and the database", async () => {
    const o = await newOrder("SF-8");
    const alice = await w.as("alice");
    const res = await alice
      .resource("orders")
      .update({ filterByTk: o.id, values: { approval_status: "approved" } });
    expect(res.status).toBe(403);
    expect((res.body as { errors: Array<{ code?: string }> }).errors[0]?.code).toBe(
      "STATUS_FIELD_PROTECTED",
    );
    expect(await statusOf(o.id)).toBeNull();

    // Sending the value it already has is not a change (a form that shows the field).
    const same = await alice
      .resource("orders")
      .update({ filterByTk: o.id, values: { approval_status: null, note: "same" } });
    expect(same.status).toBe(200);
    await submit(recordProcess, o.id);

    const Orders = w.app.db.getModel("orders");
    await expect(
      w.app.db.sequelize.transaction((transaction) =>
        Orders.update({ approval_status: "approved" }, { where: { id: o.id }, transaction }),
      ),
    ).rejects.toMatchObject({ code: "STATUS_FIELD_PROTECTED" });
    await expect(
      w.app.db.sequelize.transaction((transaction) =>
        Orders.upsert({ id: o.id, approval_status: "approved" }, { transaction }),
      ),
    ).rejects.toMatchObject({ code: "STATUS_FIELD_PROTECTED" });
    expect(await statusOf(o.id)).toBe("in_review");
  });

  it("drops the value of a new record (a copy or an import)", async () => {
    const alice = await w.as("alice");
    const res = await alice
      .resource("orders")
      .create({ values: { code: "SF-9", total: 1, approval_status: "approved" } });
    expect(res.status).toBe(200);
    expect(await statusOf((res.body.data as { id: number }).id)).toBeNull();
  });

  it("lets other collections and fields be written as before", async () => {
    const o = await newOrder("SF-10");
    const alice = await w.as("alice");
    const res = await alice.resource("orders").update({ filterByTk: o.id, values: { note: "ok" } });
    expect(res.status).toBe(200);
  });
});

describe("status field: a field that no longer exists", () => {
  it("is skipped and the decision goes through", async () => {
    const collections = w.app.db.getRepository("collections");
    await collections.create({
      values: {
        name: "tickets",
        fields: [
          { name: "title", type: "string", interface: "input" },
          { name: "state", type: "string", interface: "input" },
        ],
      },
      context: {},
    });
    const saved = await call(root, "saveProcess", {
      values: {
        title: "Tickets",
        collectionName: "tickets",
        mode: "record",
        titleField: "title",
        steps: [{ id: "s", title: "S", agreement: "all", reviewerIds: [idOf(w.users.manager)] }],
        statusField: "state",
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const ticket = await w.app.db
      .getRepository("tickets")
      .create({ values: { title: "T1" }, context: {} });
    const r = await submit((saved.data as { id: number }).id, ticket.get("id") as number, "root");
    await (
      w.app.db.getRepository("collections.fields", "tickets") as unknown as {
        destroy: (o: unknown) => Promise<unknown>;
      }
    ).destroy({ filter: { name: "state" }, context: {} });
    const done = await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "approve",
    });
    expect(done.status).toBe("approved");
  });
});

describe("status field: filling existing records", () => {
  it("writes the latest status of records with requests, for administrators only", async () => {
    const values = recordValues(w, { title: "Later", statusField: undefined });
    delete (values as Record<string, unknown>).statusField;
    const saved = await call(root, "saveProcess", { values });
    const id = (saved.data as { id: number }).id;
    const withRequest = await newOrder("SF-11");
    const without = await newOrder("SF-12");
    const r = await submit(id, withRequest.id);
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      comment: "x",
    });
    expect(await statusOf(withRequest.id)).toBeNull();

    // Without the setting: refused.
    expect((await call(root, "backfillStatus", { id })).status).toBe(422);
    expect(
      (
        await call(root, "saveProcess", {
          id,
          values: { ...values, statusField: "approval_status" },
        })
      ).status,
    ).toBe(200);
    expect((await call(await w.as("alice"), "backfillStatus", { id })).status).toBe(403);

    const result = await call(await w.as("admin2"), "backfillStatus", { id });
    expect(result.status, JSON.stringify(result.error)).toBe(200);
    expect(await statusOf(withRequest.id)).toBe("rejected");
    expect(await statusOf(without.id)).toBeNull();
    expect((result.data as { updated: number }).updated).toBeGreaterThanOrEqual(1);

    // Again: nothing left to change for this record.
    const again = await call(root, "backfillStatus", { id });
    expect((again.data as { updated: number }).updated).toBe(0);
  });
});

describe("status field: review findings", () => {
  it("an upsert cannot clear a finished request's status, and may send it unchanged", async () => {
    const o = await newOrder("SF-13");
    const r = await submit(recordProcess, o.id);
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      comment: "x",
    });
    // Rejected: the record's lock is released, so only the status guard stands.
    expect(await statusOf(o.id)).toBe("rejected");
    const Orders = w.app.db.getModel("orders");
    await expect(
      w.app.db.sequelize.transaction((transaction) =>
        Orders.upsert({ id: o.id, approval_status: null }, { transaction }),
      ),
    ).rejects.toMatchObject({ code: "STATUS_FIELD_PROTECTED" });
    expect(await statusOf(o.id)).toBe("rejected");
    await w.app.db.sequelize.transaction((transaction) =>
      Orders.upsert({ id: o.id, approval_status: "rejected", note: "kept" }, { transaction }),
    );
    expect((await order(o.id))?.get("note")).toBe("kept");
  });

  it("a backfill running during a decision does not overwrite the decision's status", async () => {
    const o = await newOrder("SF-14");
    const r = await submit(recordProcess, o.id);
    // As if submitted before the process had the field: still empty, so the backfill fills it.
    await w.app.db
      .getModel("orders")
      .update({ approval_status: null }, { where: { id: o.id }, hooks: false });
    expect(await statusOf(o.id)).toBeNull();

    // A decision in progress: the request is approved and the status written, not committed.
    const t = await w.app.db.sequelize.transaction({ isolationLevel: "READ COMMITTED" as never });
    await w.app.db
      .getModel("mhdApprovalRequests")
      .update({ status: "approved" }, { where: { id: r.id }, transaction: t });
    await plugin.service.store.status.write(
      "orders",
      String(o.id),
      "approval_status",
      "approved",
      t,
    );

    const backfill = plugin.service.store.status.backfill(recordProcess);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await t.commit();
    await backfill;
    expect(await statusOf(o.id)).toBe("approved");
  });

  it("a bulk update or updateOnDuplicate may send the stored status, not change it", async () => {
    const o = await newOrder("SF-15");
    const r = await submit(recordProcess, o.id);
    await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "reject",
      comment: "x",
    });
    expect(await statusOf(o.id)).toBe("rejected");
    const Orders = w.app.db.getModel("orders");
    const inTransaction = <T>(fn: (transaction: never) => Promise<T>) =>
      w.app.db.sequelize.transaction((t) => fn(t as never));

    // Bulk update: the same value passes (an importer sending whole rows), a change does not.
    await inTransaction((transaction) =>
      Orders.update(
        { approval_status: "rejected", note: "bulk" },
        { where: { id: o.id }, transaction },
      ),
    );
    expect((await order(o.id))?.get("note")).toBe("bulk");
    await expect(
      inTransaction((transaction) =>
        Orders.update({ approval_status: null }, { where: { id: o.id }, transaction }),
      ),
    ).rejects.toMatchObject({ code: "STATUS_FIELD_PROTECTED" });

    // updateOnDuplicate overwriting the record: the stored value is kept as sent, not dropped.
    await inTransaction((transaction) =>
      Orders.bulkCreate([{ id: o.id, code: "SF-15", approval_status: "rejected", note: "dup" }], {
        updateOnDuplicate: ["approval_status", "note"],
        transaction,
      }),
    );
    expect(await statusOf(o.id)).toBe("rejected");
    expect((await order(o.id))?.get("note")).toBe("dup");
    await expect(
      inTransaction((transaction) =>
        Orders.bulkCreate([{ id: o.id, code: "SF-15", approval_status: "approved" }], {
          updateOnDuplicate: ["approval_status"],
          transaction,
        }),
      ),
    ).rejects.toMatchObject({ code: "STATUS_FIELD_PROTECTED" });
    // A new record cannot start with a status this way either.
    await expect(
      inTransaction((transaction) =>
        Orders.bulkCreate([{ code: "SF-16", approval_status: "approved" }], {
          updateOnDuplicate: ["approval_status"],
          transaction,
        }),
      ),
    ).rejects.toMatchObject({ code: "STATUS_FIELD_PROTECTED" });
    expect(await statusOf(o.id)).toBe("rejected");
  });

  it("a backfill reads and writes in batches, through every record with requests", async () => {
    const values: Record<string, unknown> = recordValues(w, { title: "Batched" });
    delete values.statusField;
    const saved = await call(root, "saveProcess", { values });
    const id = (saved.data as { id: number }).id;
    const orders = [];
    for (const code of ["SF-B1", "SF-B2", "SF-B3", "SF-B4", "SF-B5"]) {
      const o = await newOrder(code);
      const r = await submit(id, o.id);
      // Two requests for some records (the latest one counts).
      if (code !== "SF-B5") {
        const back = await act("manager", "return", {
          requestId: r.id,
          version: r.version,
          comment: "Again",
        });
        expect(back.status).toBe("returned");
        if (code === "SF-B1") await submit(id, o.id);
      }
      orders.push(o);
    }
    expect(
      (
        await call(root, "saveProcess", {
          id,
          values: { ...values, statusField: "approval_status" },
        })
      ).status,
    ).toBe(200);

    const writer = plugin.service.store.status;
    writer.backfillBatch = 2;
    try {
      const result = await writer.backfill(id);
      expect(result.records).toBeGreaterThanOrEqual(5);
    } finally {
      writer.backfillBatch = 500;
    }
    expect(await Promise.all(orders.map((o) => statusOf(o.id)))).toEqual([
      "in_review",
      "returned",
      "returned",
      "returned",
      "in_review",
    ]);
  });
});

describe("status field: a record with a formula field", () => {
  /**
   * Like NocoBase's formula field: recomputed on every save, so Sequelize marks it changed
   * even when the result is the same (a stored decimal "200.00" set again as 200).
   */
  class RecomputedField extends Field {
    get dataType() {
      return DataTypes.DECIMAL(20, 2);
    }
    private recompute = (instances: Model | Model[]) => {
      for (const instance of Array.isArray(instances) ? instances : [instances]) {
        instance.set(this.name, Number(instance.get("total") ?? 0) * 2);
      }
    };
    override bind() {
      super.bind();
      this.on("beforeSave", this.recompute);
    }
    override unbind() {
      super.unbind();
      this.off("beforeSave", this.recompute);
    }
  }

  beforeAll(async () => {
    w.app.db.registerFieldTypes({ formula: RecomputedField });
    await w.app.db.getRepository("collections.fields", "orders").create({
      values: { name: "doubled", type: "formula", interface: "formula" },
      context: {},
    });
  });

  it("writes the status: the recomputed field does not count as a change", async () => {
    const o = await newOrder("SF-F1");
    expect((await order(o.id))?.get("doubled")).toBeTruthy();
    const r = await submit(recordProcess, o.id);
    expect(await statusOf(o.id)).toBe("in_review");
    const after = await act("manager", "decide", {
      requestId: r.id,
      version: r.version,
      decision: "approve",
    });
    await act("fin1", "decide", {
      requestId: after.id,
      version: after.version,
      decision: "approve",
    });
    expect(await statusOf(o.id)).toBe("approved");
  });

  it("still refuses a status change by anyone else", async () => {
    const o = await newOrder("SF-F2");
    await submit(recordProcess, o.id);
    const alice = await w.as("alice");
    const res = await alice.resource("orders").update({
      filterByTk: o.id,
      values: { approval_status: "approved" },
    });
    expect(res.status).toBe(403);
  });
});
