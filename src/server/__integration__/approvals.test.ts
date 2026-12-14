import { CollectionGroupManager } from "@nocobase/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createOrder, createWorld, idOf, type World } from "./helpers";

let w: World;

const lineProcess = (w: World) => ({
  title: "Purchase order",
  collectionName: "orders",
  mode: "items",
  itemsField: "lines",
  titleField: "code",
  steps: [
    { id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" },
    {
      id: "finance",
      title: "Finance",
      agreement: "any",
      reviewerIds: [idOf(w.users.fin1), idOf(w.users.fin2)],
      conditions: [{ field: "total", operator: "gte", value: 1000 }],
    },
  ],
});

let lineProcessId: number;
let recordProcessId: number;

beforeAll(async () => {
  w = await createWorld();
  const root = await w.as("root");
  const saved = await call(root, "saveProcess", { values: lineProcess(w) });
  expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  lineProcessId = (saved.data as { id: number }).id;
  const record = await call(root, "saveProcess", {
    values: {
      title: "Order sign-off",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      initiators: { userIds: [idOf(w.users.bob)] },
      steps: [{ id: "s1", title: "Manager", agreement: "all", reviewerField: "manager" }],
      lockAfterApproval: false,
      customPage: true,
    },
  });
  expect(record.status, JSON.stringify(record.error)).toBe(200);
  recordProcessId = (record.data as { id: number }).id;
});

afterAll(async () => {
  await w?.app.destroy();
});

describe("process administration", () => {
  it("requires the configure capability", async () => {
    const alice = await w.as("alice");
    const res = await call(alice, "saveProcess", { values: lineProcess(w) });
    expect(res.status).toBe(403);
    expect((await call(alice, "listProcesses")).status).toBe(403);
  });

  it("works for a delegated administrator with only the configure snippet", async () => {
    const admin2 = await w.as("admin2");
    expect((await call(admin2, "listProcesses")).status).toBe(200);
    const saved = await call(admin2, "saveProcess", {
      values: { ...lineProcess(w), title: "Delegated" },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const id = (saved.data as { id: number }).id;
    expect((await call(admin2, "setProcessEnabled", { id, enabled: false })).status).toBe(200);
    expect((await call(admin2, "deleteProcess", { id })).status).toBe(200);
    // The configure snippet does not grant listing every request.
    expect((await call(admin2, "list", { view: "all" })).status).toBe(403);
  });

  it("rejects unknown keys and invalid metadata", async () => {
    const root = await w.as("root");
    const extra = await call(root, "saveProcess", { values: { ...lineProcess(w), hack: true } });
    expect(extra.status).toBe(400);
    const badCollection = await call(root, "saveProcess", {
      values: { ...lineProcess(w), collectionName: "users" },
    });
    expect(badCollection.status).toBe(422);
    const sensitiveField = await call(root, "saveProcess", {
      values: { ...lineProcess(w), titleField: "secretToken" },
    });
    expect(sensitiveField.status).toBe(422);
    const toManyCondition = await call(root, "saveProcess", {
      values: {
        ...lineProcess(w),
        steps: [
          {
            id: "s",
            title: "S",
            agreement: "all",
            reviewerIds: ["1"],
            conditions: [{ field: "lines.qty", operator: "in", value: [2] }],
          },
        ],
      },
    });
    expect(toManyCondition.status).toBe(422);
    expect(toManyCondition.error?.message).toMatch(/to-many/);
    const notHasMany = await call(root, "saveProcess", {
      values: { ...lineProcess(w), itemsField: "manager" },
    });
    expect(notHasMany.status).toBe(422);
  });

  it("blocks the internal collections from the generic REST API, even for root", async () => {
    const root = await w.as("root");
    const res = await root.resource("mhdApprovalRequests").list();
    expect(res.status).toBe(403);
    const decisions = await root.resource("mhdApprovalDecisions").destroy({ filterByTk: 1 });
    expect(decisions.status).toBe(403);
  });

  it("puts the approval data in every backup, and only the delivery queue in the optional logs", () => {
    const groups = Object.fromEntries(
      [...w.app.db.collections.values()]
        .filter((c) => c.name.startsWith("mhdApproval"))
        .map((c) => [
          c.name,
          c.options.dumpRules && CollectionGroupManager.unifyDumpRules(c.options.dumpRules)?.group,
        ]),
    );
    expect(groups).toEqual({
      mhdApprovalProcesses: "required",
      mhdApprovalRequests: "required",
      mhdApprovalCounters: "required",
      mhdApprovalItems: "required",
      mhdApprovalTasks: "required",
      mhdApprovalDecisions: "required",
      mhdApprovalEvents: "required",
      mhdApprovalLocks: "required",
      mhdApprovalAmendments: "required",
      mhdApprovalOutbox: "log",
    });
  });

  it("exposes metadata without sensitive fields", async () => {
    const res = await call(await w.as("root"), "metadata");
    const orders = (
      res.data as { collections: Array<{ name: string; fields: Array<{ name: string }> }> }
    ).collections.find((c) => c.name === "orders");
    expect(orders?.fields.map((f) => f.name)).toContain("total");
    expect(orders?.fields.map((f) => f.name)).not.toContain("secretToken");
  });
});

describe("line-item approval", () => {
  it("runs two steps and ends partially approved", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-1",
      total: 5000,
      managerId: w.users.manager.get("id") as number,
      lines: [
        { name: "Laptop", qty: 1 },
        { name: "Mouse", qty: 2 },
        { name: "Desk", qty: 1 },
      ],
    });
    const submitted = await call(alice, "submit", {
      processId: lineProcessId,
      sourceKey: order.id,
      comment: "Please approve",
    });
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
    const requestId = (submitted.data as { id: number }).id;

    const manager = await w.as("manager");
    const pending = await call(manager, "list", { view: "pending" });
    expect(pending.status, JSON.stringify(pending.error)).toBe(200);
    expect((pending.data as Array<{ id: number }>).map((r) => r.id)).toContain(requestId);
    expect(pending.meta?.count).toBeGreaterThanOrEqual(1);

    let view = (await call(manager, "get", { requestId })).data as {
      version: number;
      processId: number;
      customPage: boolean;
      items: Array<{ key: string }>;
      permissions: { decidableItemKeys: string[] };
      snapshot: { record: Record<string, unknown> };
    };
    expect(view.permissions.decidableItemKeys).toHaveLength(3);
    // The request page follows the process's setting (off by default).
    expect(view).toMatchObject({
      processId: lineProcessId,
      customPage: false,
      itemsField: "lines",
    });
    expect(view.snapshot.record).toHaveProperty("code", "PO-1");
    expect(view.snapshot.record).not.toHaveProperty("secretToken");
    const [laptop, mouse, desk] = view.items.map((i) => i.key);

    const rejectNoReason = await call(manager, "decide", {
      requestId,
      version: view.version,
      decision: "reject",
      itemKeys: [desk],
    });
    expect(rejectNoReason.status).toBe(400);

    let r = await call(manager, "decide", {
      requestId,
      version: view.version,
      decision: "reject",
      itemKeys: [desk],
      comment: "Not needed",
    });
    expect(r.status, JSON.stringify(r.error)).toBe(200);
    r = await call(manager, "decide", {
      requestId,
      version: (r.data as { version: number }).version,
      decision: "approve",
      itemKeys: [laptop, mouse],
    });
    expect(r.status).toBe(200);

    // Step 2 (any): fin1 approves the laptop, fin1 + fin2 reject the mouse.
    const fin1 = await w.as("fin1");
    view = (await call(fin1, "get", { requestId })).data;
    expect(view.permissions.decidableItemKeys.sort()).toEqual([laptop, mouse].sort());
    r = await call(fin1, "decide", {
      requestId,
      version: view.version,
      decision: "approve",
      itemKeys: [laptop],
    });
    expect(r.status).toBe(200);
    r = await call(fin1, "decide", {
      requestId,
      version: (r.data as { version: number }).version,
      decision: "reject",
      itemKeys: [mouse],
      comment: "Too many",
    });
    const fin2 = await w.as("fin2");
    r = await call(fin2, "decide", {
      requestId,
      version: (r.data as { version: number }).version,
      decision: "reject",
      itemKeys: [mouse],
      comment: "Agreed",
    });
    expect(r.status).toBe(200);
    expect((r.data as { status: string }).status).toBe("partially_approved");

    const final = (await call(alice, "get", { requestId })).data as {
      items: Array<{ key: string; status: string }>;
      events: Array<{ type: string }>;
    };
    expect(Object.fromEntries(final.items.map((i) => [i.key, i.status]))).toEqual({
      [laptop!]: "approved",
      [mouse!]: "rejected",
      [desk!]: "rejected",
    });
    expect(final.events.map((e) => e.type)).toEqual([
      "submitted",
      "decided",
      "decided",
      "advanced",
      "decided",
      "decided",
      "decided",
      "completed",
    ]);
    expect((await call(fin2, "list", { view: "pending" })).meta?.count).toBe(0);
    expect(
      ((await call(fin2, "list", { view: "involved" })).data as Array<{ id: number }>).map(
        (x) => x.id,
      ),
    ).toContain(requestId);
  });

  it("skips a step whose condition does not match", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-small",
      total: 10,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "Pen", qty: 1 }],
    });
    const { data } = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    const requestId = (data as { id: number }).id;
    const manager = await w.as("manager");
    const view = (await call(manager, "get", { requestId })).data as {
      version: number;
      steps: unknown[];
    };
    expect(view.steps).toHaveLength(1);
    const r = await call(manager, "decide", {
      requestId,
      version: view.version,
      decision: "approve",
      itemKeys: [String(order.lines[0]!.id)],
    });
    expect((r.data as { status: string }).status).toBe("approved");
  });

  it("refuses submission when no reviewer can be resolved", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-nomgr",
      total: 5,
      lines: [{ name: "X", qty: 1 }],
    });
    const res = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    expect(res.status).toBe(422);
    expect(res.error?.message).toMatch(/no reviewers/);
  });
});

describe("record locking", () => {
  it("blocks edits to the record and its items while in review, and frees them after rejection", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-lock",
      total: 50,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "Chair", qty: 4 }],
    });
    const { data } = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    const requestId = (data as { id: number }).id;
    const lineId = (await w.app.db
      .getRepository("orderLines")
      .findOne({ filter: { orderId: order.id } }))!.get("id");

    const update = await alice
      .resource("orders")
      .update({ filterByTk: order.id, values: { total: 1 } });
    expect(update.status).toBe(423);
    expect(JSON.stringify(update.body)).toMatch(new RegExp(`#${requestId}`));
    expect((await alice.resource("orders").destroy({ filterByTk: order.id })).status).toBe(423);
    expect(
      (await alice.resource("orderLines").update({ filterByTk: lineId, values: { qty: 99 } }))
        .status,
    ).toBe(423);
    expect((await alice.resource("orderLines").destroy({ filterByTk: lineId })).status).toBe(423);
    expect(
      (
        await alice
          .resource("orderLines")
          .create({ values: { name: "Extra", qty: 1, orderId: order.id } })
      ).status,
    ).toBe(423);
    // Bulk updates through the repository are guarded too.
    await expect(
      w.app.db.getRepository("orders").update({ filter: { id: order.id }, values: { total: 2 } }),
    ).rejects.toThrow(/locked/);

    const manager = await w.as("manager");
    const view = (await call(manager, "get", { requestId })).data as {
      version: number;
      items: Array<{ key: string }>;
    };
    await call(manager, "decide", {
      requestId,
      version: view.version,
      decision: "reject",
      itemKeys: view.items.map((i) => i.key),
      comment: "No",
    });
    expect(
      (await alice.resource("orders").update({ filterByTk: order.id, values: { total: 1 } }))
        .status,
    ).toBe(200);
  });

  it("keeps an approved record locked, unless the process allows editing after approval", async () => {
    const bob = await w.as("bob");
    const order = await createOrder(bob, {
      code: "SO-1",
      total: 1,
      managerId: w.users.manager.get("id") as number,
    });
    const { data } = await call(bob, "submit", { processId: recordProcessId, sourceKey: order.id });
    const requestId = (data as { id: number }).id;
    const manager = await w.as("manager");
    const view = (await call(manager, "get", { requestId })).data as {
      version: number;
      processId: number;
      customPage: boolean;
    };
    expect(view).toMatchObject({ processId: recordProcessId, customPage: true });
    const itemKeyed = await call(manager, "decide", {
      requestId,
      version: view.version,
      decision: "approve",
      itemKeys: ["1"],
    });
    expect(itemKeyed.status).toBe(400);
    const r = await call(manager, "decide", {
      requestId,
      version: view.version,
      decision: "approve",
    });
    expect((r.data as { status: string }).status).toBe("approved");
    // lockAfterApproval is false for this process.
    expect(
      (await bob.resource("orders").update({ filterByTk: order.id, values: { total: 3 } })).status,
    ).toBe(200);
    // ... but it can never be submitted again.
    const again = await call(bob, "submit", { processId: recordProcessId, sourceKey: order.id });
    expect(again.status).toBe(409);
  });
});

describe("lock enforcement details", () => {
  it("rejects non-transactional writes to collections used by a process", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, { code: "PO-notx", total: 1 });
    await expect(
      w.app.db.getModel("orders").update({ total: 9 }, { where: { id: order.id } }),
    ).rejects.toThrow(/must run in a database transaction/);
    // NocoBase repository writes run in a transaction and are unaffected.
    await w.app.db.getRepository("orders").update({ filterByTk: order.id, values: { total: 9 } });
  });

  it("sees a lock committed after the writer's transaction took its snapshot", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-snapshot-race",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    await expect(
      w.app.db.sequelize.transaction(async (transaction) => {
        // Under MySQL REPEATABLE READ this first read fixes the transaction's snapshot.
        await w.app.db.getModel("orders").findOne({ where: { id: order.id }, transaction });
        const submitted = await call(alice, "submit", {
          processId: lineProcessId,
          sourceKey: order.id,
        });
        expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
        await w.app.db
          .getRepository("orders")
          .update({ filterByTk: order.id, values: { total: 2 }, transaction });
      }),
    ).rejects.toThrow(/locked by approval request/);
  });

  it("checks rows that a bulk create would overwrite on duplicate keys", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-upsert",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const submitted = await call(alice, "submit", {
      processId: lineProcessId,
      sourceKey: order.id,
    });
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
    await expect(
      w.app.db.sequelize.transaction((transaction) =>
        w.app.db.getModel("orders").bulkCreate([{ id: order.id, code: "PO-upsert", total: 999 }], {
          updateOnDuplicate: ["total"],
          transaction,
        }),
      ),
    ).rejects.toThrow(/locked by approval request/);
    const fresh = await w.app.db.getModel("orders").findOne({ where: { id: order.id } });
    expect(Number(fresh?.get("total"))).toBe(1);
  });

  it("checks rows and parents that an upsert would change", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-model-upsert",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const submitted = await call(alice, "submit", {
      processId: lineProcessId,
      sourceKey: order.id,
    });
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
    const inTransaction = (fn: (t: unknown) => Promise<unknown>) =>
      w.app.db.sequelize.transaction((transaction) => fn(transaction));

    // Overwriting the locked record.
    await expect(
      inTransaction((transaction) =>
        w.app.db
          .getModel("orders")
          .upsert({ id: order.id, code: "PO-model-upsert", total: 999 }, { transaction } as never),
      ),
    ).rejects.toThrow(/locked by approval request/);
    // Overwriting a locked item.
    const lineId = order.lines[0]!.id;
    await expect(
      inTransaction((transaction) =>
        w.app.db
          .getModel("orderLines")
          .upsert({ id: lineId, name: "B", qty: 5, orderId: order.id }, { transaction } as never),
      ),
    ).rejects.toThrow(/locked by approval request/);
    // Inserting a new item into the locked order.
    await expect(
      inTransaction((transaction) =>
        w.app.db
          .getModel("orderLines")
          .upsert({ name: "C", qty: 1, orderId: order.id }, { transaction } as never),
      ),
    ).rejects.toThrow(/locked by approval request/);
    // Without a transaction the guard cannot hold the row lock.
    await expect(
      w.app.db.getModel("orders").upsert({ id: order.id, code: "x", total: 5 }),
    ).rejects.toThrow(/must run in a database transaction/);

    const fresh = await w.app.db.getModel("orders").findOne({ where: { id: order.id } });
    expect(Number(fresh?.get("total"))).toBe(1);
    const line = await w.app.db.getModel("orderLines").findOne({ where: { id: lineId } });
    expect(line?.get("qty")).toBe(1);
    expect(await w.app.db.getModel("orderLines").count({ where: { orderId: order.id } })).toBe(1);

    // An unrelated, unlocked order can still be upserted.
    const free = await createOrder(alice, { code: "PO-free", total: 1 });
    await inTransaction((transaction) =>
      w.app.db
        .getModel("orders")
        .upsert({ id: free.id, code: "PO-free", total: 2 }, { transaction } as never),
    );
    const updated = await w.app.db.getModel("orders").findOne({ where: { id: free.id } });
    expect(Number(updated?.get("total"))).toBe(2);
  });

  it("enforces locks without relying on any cached process list", async () => {
    const collections = w.app.db.getRepository("collections");
    await collections.create({
      values: {
        name: "tickets",
        fields: [{ name: "subject", type: "string", interface: "input" }],
      },
      context: {},
    });
    await collections.create({
      values: {
        name: "ticketItems",
        fields: [{ name: "label", type: "string", interface: "input" }],
      },
      context: {},
    });
    await w.app.db.getRepository("collections.fields", "tickets").create({
      values: {
        name: "items",
        type: "hasMany",
        target: "ticketItems",
        foreignKey: "ticketId",
        interface: "o2m",
      },
      context: {},
    });
    // Written straight to the table, as another node would: no cache invalidation here.
    const process = await w.app.db.getModel("mhdApprovalProcesses").create({
      title: "Tickets",
      collectionName: "tickets",
      mode: "items",
      itemsField: "items",
      titleField: "subject",
      initiators: {},
      steps: [{ id: "s", title: "S", agreement: "any", reviewerIds: [idOf(w.users.manager)] }],
    });
    const alice = await w.as("alice");
    const ticket = (await alice.resource("tickets").create({ values: { subject: "T-1" } })).body
      .data;
    const item = (
      await alice.resource("ticketItems").create({ values: { label: "a", ticketId: ticket.id } })
    ).body.data;
    const submitted = await call(alice, "submit", {
      processId: process.get("id"),
      sourceKey: ticket.id,
    });
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);

    expect(
      (await alice.resource("tickets").update({ filterByTk: ticket.id, values: { subject: "x" } }))
        .status,
    ).toBe(423);
    expect(
      (await alice.resource("ticketItems").update({ filterByTk: item.id, values: { label: "x" } }))
        .status,
    ).toBe(423);
    expect(
      (
        await alice
          .resource("ticketItems")
          .create({ values: { label: "new", ticketId: ticket.id } })
      ).status,
    ).toBe(423);
    // Moving an unrelated item into the locked ticket is refused too.
    const other = (await alice.resource("tickets").create({ values: { subject: "T-2" } })).body
      .data;
    const stray = (
      await alice.resource("ticketItems").create({ values: { label: "s", ticketId: other.id } })
    ).body.data;
    expect(
      (
        await alice
          .resource("ticketItems")
          .update({ filterByTk: stray.id, values: { ticketId: ticket.id } })
      ).status,
    ).toBe(423);
  });
});

describe("submission rules and security", () => {
  it("submits the values committed by an edit it had to wait for", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-wait",
      total: 10,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const db = w.app.db;
    const edit = await db.sequelize.transaction();
    await db
      .getRepository("orders")
      .update({ filterByTk: order.id, values: { total: 5000 }, transaction: edit });
    await db
      .getRepository("orderLines")
      .create({ values: { name: "B", qty: 1, orderId: order.id }, transaction: edit });
    // The submission blocks on the row lock held by the edit, then must see its result.
    const pending = call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    await new Promise((resolve) => setTimeout(resolve, 800));
    await edit.commit();
    const submitted = await pending;
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
    const view = (
      await call(await w.as("manager"), "get", { requestId: (submitted.data as { id: number }).id })
    ).data as { steps: unknown[]; items: unknown[] };
    expect(view.steps).toHaveLength(2); // total 5000 activates the finance step
    expect(view.items).toHaveLength(2);
  });

  it("rechecks visibility after waiting for an edit that moves the record out of scope", async () => {
    const carol = await w.as("carol");
    const order = await createOrder(carol, {
      code: "PO-transfer",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const db = w.app.db;
    const transfer = await db.sequelize.transaction();
    await db
      .getModel("orders")
      .update(
        { createdById: w.users.bob.get("id") },
        { where: { id: order.id }, transaction: transfer },
      );
    const pending = call(carol, "submit", { processId: lineProcessId, sourceKey: order.id });
    await new Promise((resolve) => setTimeout(resolve, 800));
    await transfer.commit();
    const res = await pending;
    expect(res.status).toBe(403);
    const requests = await db.getModel("mhdApprovalRequests").count({
      where: { sourceCollection: "orders", sourceKey: String(order.id) },
    });
    expect(requests).toBe(0);
  });

  it("does not delete a process while a submission on it is in flight", async () => {
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: { ...lineProcess(w), title: "Short-lived" },
    });
    const processId = (saved.data as { id: number }).id;
    const db = w.app.db;
    // Stand-in for a submission: holds the shared process lock, then records a request.
    const inFlight = await db.sequelize.transaction();
    await db
      .getModel("mhdApprovalProcesses")
      .findOne({ where: { id: processId }, transaction: inFlight, lock: inFlight.LOCK.SHARE });
    const deletion = call(root, "deleteProcess", { id: processId });
    await new Promise((resolve) => setTimeout(resolve, 800));
    await db.getModel("mhdApprovalRequests").create(
      {
        processId,
        processRevision: 1,
        processTitle: "Short-lived",
        mode: "items",
        sourceCollection: "orders",
        sourceKey: "999999",
        title: "x",
        initiatorId: "1",
        status: "withdrawn",
        steps: [],
      },
      { transaction: inFlight },
    );
    await inFlight.commit();
    expect((await deletion).status).toBe(409);
  });

  it("hides the title when the reader cannot see its source field", async () => {
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: {
        title: "By total",
        collectionName: "orders",
        mode: "record",
        titleField: "total",
        steps: [{ id: "s1", title: "Manager", agreement: "all", reviewerField: "manager" }],
        lockAfterApproval: false,
      },
    });
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-title",
      total: 4321,
      managerId: w.users.manager.get("id") as number,
    });
    const { data } = await call(alice, "submit", {
      processId: (saved.data as { id: number }).id,
      sourceKey: order.id,
    });
    const requestId = (data as { id: number }).id;
    expect(((await call(alice, "get", { requestId })).data as { title: string }).title).toBe(
      "4321",
    );
    const limited = await w.as("limited");
    expect(((await call(limited, "get", { requestId })).data as { title: string }).title).toBe(
      `#${order.id}`,
    );
    const rows = (await call(limited, "list", { view: "all", pageSize: 100 })).data as Array<{
      id: number;
      title: string;
    }>;
    expect(rows.find((r) => r.id === requestId)?.title).toBe(`#${order.id}`);
  });

  it("applies source visibility to lists and counts, even with listAll", async () => {
    const scoped = await w.as("scoped");
    const empty = await call(scoped, "list", { view: "all", pageSize: 100 });
    expect(empty.status, JSON.stringify(empty.error)).toBe(200);
    expect(empty.data).toEqual([]);
    expect(empty.meta?.count).toBe(0);

    const own = (
      await scoped.resource("orders").create({ values: { code: "PO-scoped", total: 1 } })
    ).body.data as { id: number };
    // Submitted by root on the scoped user's own record.
    const recordProcess = await call(await w.as("root"), "saveProcess", {
      values: {
        title: "Open sign-off",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [{ id: "s1", title: "Root", agreement: "all", reviewerIds: ["1"] }],
      },
    });
    const sub = await call(await w.as("root"), "submit", {
      processId: (recordProcess.data as { id: number }).id,
      sourceKey: own.id,
    });
    expect(sub.status, JSON.stringify(sub.error)).toBe(200);
    const one = await call(scoped, "list", { view: "all", pageSize: 100 });
    expect((one.data as Array<{ id: number }>).map((r) => r.id)).toEqual([
      (sub.data as { id: number }).id,
    ]);
    expect(one.meta?.count).toBe(1);
  });

  it("filters the audit snapshot by the reader's field permissions and item access", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-snap",
      total: 777,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "Secret line", qty: 3 }],
    });
    const { data } = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    const requestId = (data as { id: number }).id;

    type Snap = {
      snapshot: {
        record: Record<string, unknown>;
        items: Array<{ key: string; values: Record<string, unknown> }>;
      };
    };
    const full = (await call(alice, "get", { requestId })).data as Snap;
    expect(full.snapshot.record).toMatchObject({ code: "PO-snap", total: 777 });
    expect(full.snapshot.items).toHaveLength(1);
    expect(full.snapshot.items[0]!.values).toMatchObject({ name: "Secret line" });

    const limited = await w.as("limited");
    const view = await call(limited, "get", { requestId });
    expect(view.status, JSON.stringify(view.error)).toBe(200);
    const snap = (view.data as Snap).snapshot;
    expect(snap.record).toMatchObject({ code: "PO-snap" });
    expect(snap.record).not.toHaveProperty("total");
    expect(snap.record).not.toHaveProperty("managerId");
    expect(snap.items).toEqual([]);
  });

  it("describes the snapshot's business fields and keeps related records' titles", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-fields",
      total: 12,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "Chair", qty: 4 }],
    });
    const { data } = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    type Field = { name: string; title: string; interface: string | null };
    const view = (await call(alice, "get", { requestId: (data as { id: number }).id })).data as {
      snapshot: {
        record: Record<string, unknown>;
        items: Array<{ values: Record<string, unknown> }>;
        fields: { record: Field[]; items: Field[] };
      };
    };
    const { record, fields } = view.snapshot;
    const names = fields.record.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["code", "total", "manager"]));
    for (const hidden of [
      "id",
      "createdAt",
      "updatedAt",
      "createdById",
      "managerId",
      "secretToken",
    ]) {
      expect(names).not.toContain(hidden);
    }
    expect(fields.record.find((f) => f.name === "code")).toMatchObject({ interface: "input" });
    // The values captured at submission still include the system fields (audit).
    expect(record).toHaveProperty("createdById");
    expect(record.createdBy).toMatchObject({ title: "alice" });
    expect(record.manager).toMatchObject({ key: w.users.manager.get("id") });
    expect(fields.items.map((f) => f.name)).toEqual(["name", "qty"]);
  });

  it("keeps a related record's title only within the reader's data scope", async () => {
    const scoped = await w.as("scoped");
    const own = (
      await scoped.resource("orders").create({
        values: {
          code: "PO-related",
          total: 1,
          managerId: w.users.manager.get("id") as number,
        },
      })
    ).body.data as { id: number };
    const root = await w.as("root");
    const process = await call(root, "saveProcess", {
      values: {
        title: "Related titles",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [{ id: "s1", title: "Root", agreement: "all", reviewerIds: ["1"] }],
      },
    });
    const sub = await call(root, "submit", {
      processId: (process.data as { id: number }).id,
      sourceKey: own.id,
    });
    expect(sub.status, JSON.stringify(sub.error)).toBe(200);
    const requestId = (sub.data as { id: number }).id;
    type Snap = { snapshot: { record: Record<string, unknown> } };

    const full = (await call(root, "get", { requestId })).data as Snap;
    expect(full.snapshot.record.manager).toMatchObject({ title: "manager" });
    // The scoped auditor may view only the users they created: not the manager.
    const view = await call(scoped, "get", { requestId });
    expect(view.status, JSON.stringify(view.error)).toBe(200);
    const record = (view.data as Snap).snapshot.record;
    expect(record).toHaveProperty("code", "PO-related");
    expect(record).not.toHaveProperty("manager");
  });

  it("prevents double submission, including concurrent ones", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-dup",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const results = await Promise.all(
      [1, 2, 3].map(() => call(alice, "submit", { processId: lineProcessId, sourceKey: order.id })),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) expect([409, 423]).toContain(r.status);
  });

  it("accepts only one of two concurrent decisions on the same version", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-race",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [
        { name: "A", qty: 1 },
        { name: "B", qty: 1 },
      ],
    });
    const { data } = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    const requestId = (data as { id: number }).id;
    const manager = await w.as("manager");
    const view = (await call(manager, "get", { requestId })).data as {
      version: number;
      items: Array<{ key: string }>;
    };
    const [a, b] = view.items.map((i) => i.key);
    const results = await Promise.all([
      call(manager, "decide", {
        requestId,
        version: view.version,
        decision: "approve",
        itemKeys: [a],
      }),
      call(manager, "decide", {
        requestId,
        version: view.version,
        decision: "approve",
        itemKeys: [b],
      }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("hides requests from non-participants and blocks the wrong people from acting", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-sec",
      total: 5000,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const { data } = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    const requestId = (data as { id: number }).id;

    // bob is not involved: the request does not exist for him.
    const bob = await w.as("bob");
    expect((await call(bob, "get", { requestId })).status).toBe(404);
    expect(
      (await call(bob, "decide", { requestId, version: 1, decision: "approve", itemKeys: ["1"] }))
        .status,
    ).toBe(404);
    // A step-2 reviewer cannot act during step 1.
    const fin1 = await w.as("fin1");
    expect((await call(fin1, "get", { requestId })).status).toBe(404);
    // The initiator can read but not decide, and cannot list everything.
    const view = (await call(alice, "get", { requestId })).data as {
      version: number;
      items: Array<{ key: string }>;
    };
    const selfApprove = await call(alice, "decide", {
      requestId,
      version: view.version,
      decision: "approve",
      itemKeys: view.items.map((i) => i.key),
    });
    expect(selfApprove.status).toBe(403);
    expect((await call(alice, "list", { view: "all" })).status).toBe(403);
    // The reviewer cannot withdraw; a stale version is refused.
    const manager = await w.as("manager");
    expect((await call(manager, "withdraw", { requestId, version: view.version })).status).toBe(
      403,
    );
    expect(
      (
        await call(manager, "decide", {
          requestId,
          version: 999,
          decision: "approve",
          itemKeys: [view.items[0]!.key],
        })
      ).status,
    ).toBe(409);
    // Items from another request are refused.
    expect(
      (
        await call(manager, "decide", {
          requestId,
          version: view.version,
          decision: "approve",
          itemKeys: ["999999"],
        })
      ).status,
    ).toBe(400);
    // Root has listAll.
    expect((await call(await w.as("root"), "list", { view: "all" })).status).toBe(200);
  });

  it("requires view permission on the source record", async () => {
    const outsider = await w.as("outsider");
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-x",
      total: 1,
      managerId: w.users.manager.get("id") as number,
    });
    const res = await call(outsider, "submit", { processId: recordProcessId, sourceKey: order.id });
    expect(res.status).toBe(403);
    expect(
      (await call(outsider, "eligibility", { collectionName: "orders", sourceKey: order.id }))
        .status,
    ).toBe(403);
    expect(
      (await call(outsider, "statuses", { collectionName: "orders", sourceKeys: [order.id] })).data,
    ).toEqual({});
  });

  it("answers nothing about names that are not business collections, even to root", async () => {
    const root = await w.as("root");
    for (const collectionName of ["noSuchCollection", "mhdApprovalLocks", "users"]) {
      const eligibility = await call(root, "eligibility", { collectionName, sourceKey: 1 });
      expect(eligibility.status, collectionName).toBe(200);
      expect(eligibility.data).toEqual({ latest: null, processes: [] });
      const statuses = await call(root, "statuses", { collectionName, sourceKeys: [1] });
      expect(statuses.status, collectionName).toBe(200);
      expect(statuses.data).toEqual({});
    }
  });

  it("applies the role's data scope to submission and reading", async () => {
    const alice = await w.as("alice");
    const aliceOrder = await createOrder(alice, {
      code: "PO-scope",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const carol = await w.as("carol");
    const denied = await call(carol, "submit", {
      processId: lineProcessId,
      sourceKey: aliceOrder.id,
    });
    expect(denied.status).toBe(403);
    expect(denied.error?.message).toMatch(/data scope/);

    const own = await createOrder(carol, {
      code: "PO-carol",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const ok = await call(carol, "submit", { processId: lineProcessId, sourceKey: own.id });
    expect(ok.status, JSON.stringify(ok.error)).toBe(200);
    const statuses = (
      await call(carol, "statuses", {
        collectionName: "orders",
        sourceKeys: [own.id, aliceOrder.id],
      })
    ).data as Record<string, unknown>;
    expect(Object.keys(statuses)).toEqual([String(own.id)]);
  });

  it("leaves out requests whose record was deleted since", async () => {
    const alice = await w.as("alice");
    const root = await w.as("root");
    const order = await createOrder(alice, {
      code: "PO-gone",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const submitted = await call(alice, "submit", {
      processId: lineProcessId,
      sourceKey: order.id,
    });
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
    const sent = submitted.data as { id: number; version: number };
    const ids = async () =>
      (
        (await call(root, "list", { view: "all", pageSize: 100 })).data as Array<{ id: number }>
      ).map((r) => r.id);
    expect(await ids()).toContain(sent.id);
    // Withdrawn: the record is no longer locked, and can be deleted.
    const withdrawn = await call(alice, "withdraw", { requestId: sent.id, version: sent.version });
    expect(withdrawn.status, JSON.stringify(withdrawn.error)).toBe(200);
    const deleted = await root.resource("orders").destroy({ filterByTk: order.id });
    expect(deleted.status).toBe(200);
    expect(await ids()).not.toContain(sent.id);
    expect((await call(root, "get", { requestId: sent.id })).status).toBe(403);
  });

  it("lets an auditor list every request without acting on them", async () => {
    const auditor = await w.as("auditor");
    const all = await call(auditor, "list", { view: "all", pageSize: 100 });
    expect(all.status).toBe(200);
    expect(all.meta?.count).toBeGreaterThan(3);
    const first = (all.data as Array<{ id: number; version: number; status: string }>).find(
      (r) => r.status === "in_review",
    )!;
    expect((await call(auditor, "get", { requestId: first.id })).status).toBe(200);
    const act = await call(auditor, "decide", {
      requestId: first.id,
      version: first.version,
      decision: "approve",
      itemKeys: ["1"],
    });
    expect(act.status).toBe(403);
    expect((await call(auditor, "saveProcess", { values: lineProcess(w) })).status).toBe(403);
  });

  it("enforces initiator rules", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-init",
      total: 1,
      managerId: w.users.manager.get("id") as number,
    });
    const res = await call(alice, "submit", { processId: recordProcessId, sourceKey: order.id });
    expect(res.status).toBe(403);
    expect(res.error?.message).toMatch(/not allowed to submit/);
    const elig = (
      await call(alice, "eligibility", { collectionName: "orders", sourceKey: order.id })
    ).data as {
      processes: Array<{ id: number; canSubmit: boolean; reason: string | null }>;
    };
    expect(elig.processes.find((p) => p.id === recordProcessId)).toMatchObject({
      canSubmit: false,
      reason: "NOT_ELIGIBLE",
    });
    expect(elig.processes.find((p) => p.id === lineProcessId)?.canSubmit).toBe(true);
  });

  it("returns to the initiator, who alone can resubmit as a linked request", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-ret",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const first = (await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id }))
      .data as {
      id: number;
    };
    const manager = await w.as("manager");
    const view = (await call(manager, "get", { requestId: first.id })).data as { version: number };
    expect(
      (await call(manager, "return", { requestId: first.id, version: view.version })).status,
    ).toBe(400);
    const returned = await call(manager, "return", {
      requestId: first.id,
      version: view.version,
      comment: "Fix the quantity",
    });
    expect((returned.data as { status: string }).status).toBe("returned");

    // Unlocked again: the initiator fixes it.
    const line = await w.app.db
      .getRepository("orderLines")
      .findOne({ filter: { orderId: order.id } });
    expect(
      (
        await alice
          .resource("orderLines")
          .update({ filterByTk: line!.get("id"), values: { qty: 2 } })
      ).status,
    ).toBe(200);

    const aliceView = (await call(alice, "get", { requestId: first.id })).data as {
      permissions: { canResubmit: boolean };
    };
    expect(aliceView.permissions.canResubmit).toBe(true);
    expect(
      (await call(await w.as("bob"), "submit", { processId: lineProcessId, sourceKey: order.id }))
        .status,
    ).toBe(403);
    const second = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    expect(second.status).toBe(200);
    const secondView = (await call(alice, "get", { requestId: (second.data as { id: number }).id }))
      .data as {
      previousRequestId: number;
      events: Array<{ type: string }>;
    };
    expect(Number(secondView.previousRequestId)).toBe(first.id);
    expect(secondView.events[0]?.type).toBe("resubmitted");

    const statuses = (
      await call(alice, "statuses", { collectionName: "orders", sourceKeys: [order.id] })
    ).data;
    expect(statuses).toMatchObject({ [String(order.id)]: { status: "in_review" } });
  });

  it("lets the initiator withdraw", async () => {
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-wd",
      total: 1,
      managerId: w.users.manager.get("id") as number,
      lines: [{ name: "A", qty: 1 }],
    });
    const { data } = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    const r = await call(alice, "withdraw", { requestId: (data as { id: number }).id, version: 1 });
    expect((r.data as { status: string }).status).toBe("withdrawn");
    const pending = (await call(await w.as("manager"), "list", { view: "pending" })).data as Array<{
      id: number;
    }>;
    expect(pending.map((x) => x.id)).not.toContain((data as { id: number }).id);
  });

  it("does not delete a process that has requests", async () => {
    const res = await call(await w.as("root"), "deleteProcess", { id: lineProcessId });
    expect(res.status).toBe(409);
  });
});

describe("request numbers and search", () => {
  let numbered: number;
  const managerId = () => w.users.manager.get("id") as number;
  const year = new Date().getFullYear();

  beforeAll(async () => {
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: {
        title: "Numbered",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [{ id: "s1", title: "Manager", agreement: "all", reviewerField: "manager" }],
        lockAfterApproval: false,
        numberFormat: "LPO-{YYYY}-{seq:4}",
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    numbered = (saved.data as { id: number }).id;
  });

  async function submit(code: string) {
    const alice = await w.as("alice");
    const order = await createOrder(alice, { code, total: 1, managerId: managerId() });
    const res = await call(alice, "submit", { processId: numbered, sourceKey: order.id });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const id = (res.data as { id: number }).id;
    const view = (await call(alice, "get", { requestId: id })).data as {
      number: string | null;
      version: number;
    };
    return { id, order, ...view };
  }

  it("rejects invalid number formats", async () => {
    const root = await w.as("root");
    const res = await call(root, "saveProcess", {
      values: {
        title: "Bad format",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [{ id: "s1", title: "M", agreement: "all", reviewerField: "manager" }],
        numberFormat: "LPO-{DD}",
      },
    });
    expect(res.status).toBe(400);
  });

  it("numbers requests in sequence, also when submitted at the same time", async () => {
    const first = await submit("PO-num-1");
    expect(first.number).toBe(`LPO-${year}-0001`);
    const many = await Promise.all(["PO-num-2", "PO-num-3", "PO-num-4"].map((c) => submit(c)));
    expect(many.map((r) => r.number).sort()).toEqual([
      `LPO-${year}-0002`,
      `LPO-${year}-0003`,
      `LPO-${year}-0004`,
    ]);
    // Processes without a format give no number.
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-plain",
      total: 1,
      managerId: managerId(),
      lines: [{ name: "A", qty: 1 }],
    });
    const plain = await call(alice, "submit", { processId: lineProcessId, sourceKey: order.id });
    const view = (await call(alice, "get", { requestId: (plain.data as { id: number }).id }))
      .data as { number: string | null };
    expect(view.number).toBeNull();
  });

  it("keeps the number when a returned request is resubmitted", async () => {
    const first = await submit("PO-num-ret");
    const manager = await w.as("manager");
    const returned = await call(manager, "return", {
      requestId: first.id,
      version: first.version,
      comment: "Fix it",
    });
    expect(returned.status, JSON.stringify(returned.error)).toBe(200);
    const alice = await w.as("alice");
    const again = await call(alice, "submit", { processId: numbered, sourceKey: first.order.id });
    expect(again.status, JSON.stringify(again.error)).toBe(200);
    const view = (await call(alice, "get", { requestId: (again.data as { id: number }).id }))
      .data as { number: string };
    expect(view.number).toBe(first.number);
  });

  it("searches by number, title and initiator, and filters by submission date", async () => {
    const target = await submit("PO-findme");
    const manager = await w.as("manager");
    type Rows = Array<{ id: number; number: string | null }>;
    const search = async (values: Record<string, unknown>) =>
      (
        (await call(manager, "list", { view: "pending", pageSize: 100, ...values })).data as Rows
      ).map((r) => r.id);
    expect(await search({ search: target.number?.toLowerCase() })).toEqual([target.id]);
    expect(await search({ search: "findme" })).toEqual([target.id]);
    expect(await search({ search: `#${target.id}` })).toEqual([target.id]);
    expect(await search({ search: "alice" })).toContain(target.id);
    expect(await search({ search: "no such request" })).toEqual([]);
    // Ignores case; LIKE wildcards are matched as text.
    expect(await search({ search: "FINDME" })).toEqual([target.id]);
    expect(await search({ search: "%" })).toEqual([]);
    expect(await search({ search: "PO_findme" })).toEqual([]);

    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    expect(await search({ submittedFrom: yesterday, submittedTo: tomorrow })).toContain(target.id);
    expect(await search({ submittedFrom: tomorrow })).toEqual([]);
  });

  it("does not match a title the reader may not see", async () => {
    // "limited" sees only `code` on orders; a process titled by `total` hides its title.
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: {
        title: "Hidden title",
        collectionName: "orders",
        mode: "record",
        titleField: "total",
        steps: [{ id: "s1", title: "Manager", agreement: "all", reviewerField: "manager" }],
        lockAfterApproval: false,
      },
    });
    const alice = await w.as("alice");
    const order = await createOrder(alice, {
      code: "PO-hid",
      total: 987654,
      managerId: managerId(),
    });
    const res = await call(alice, "submit", {
      processId: (saved.data as { id: number }).id,
      sourceKey: order.id,
    });
    const id = (res.data as { id: number }).id;
    const ids = async (who: "alice" | "limited") =>
      (
        (await call(await w.as(who), "list", { view: "all", search: "987654", pageSize: 100 }))
          .data as Array<{ id: number }>
      ).map((r) => r.id);
    expect(await ids("limited")).not.toContain(id);
  });
});
