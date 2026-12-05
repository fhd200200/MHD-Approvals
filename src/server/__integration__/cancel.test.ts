import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type MhdApprovalsServer from "../plugin";
import { TRIGGER_TYPE } from "../workflow";
import { call, createOrder, createWorld, idOf, type Agent, type World } from "./helpers";

/**
 * Cancelling an approved request: a capability, a reason, a final status. The record cannot
 * be submitted again, its locks stay as the approval left them, and a process can refuse
 * the cancellation while records of another collection (goods receipts) point to it.
 */

interface Sent {
  receivers: { value: number[] };
  message: { title: string; content: string };
}

let w: World;
let plugin: MhdApprovalsServer;
let root: Agent;
let lockedProcess: number;
let openProcess: number;
let cancellerId: number;
const sent: Sent[] = [];

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > end) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const steps = (w: World) => [
  { id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" },
  { id: "finance", title: "Finance", agreement: "any", reviewerIds: [idOf(w.users.fin1)] },
];

const canceller = () => w.app.agent().login(cancellerId, "canceller");
const blindCanceller = () => w.app.agent().login(cancellerId, "blindCanceller");

async function newOrder(code: string) {
  return createOrder(await w.as("alice"), {
    code,
    total: 100,
    managerId: w.users.manager.get("id") as number,
  });
}

async function submit(processId: number, sourceKey: number) {
  const r = await call(await w.as("alice"), "submit", { processId, sourceKey });
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as { id: number; version: number };
}

/** A new order, submitted and approved by both steps. */
async function approved(processId: number, code: string) {
  const order = await newOrder(code);
  const r = await submit(processId, order.id);
  const m = await call(await w.as("manager"), "decide", {
    requestId: r.id,
    version: r.version,
    decision: "approve",
  });
  expect(m.status, JSON.stringify(m.error)).toBe(200);
  const f = await call(await w.as("fin1"), "decide", {
    requestId: r.id,
    version: (m.data as { version: number }).version,
    decision: "approve",
  });
  expect(f.status, JSON.stringify(f.error)).toBe(200);
  const request = f.data as { id: number; version: number; status: string };
  expect(request.status).toBe("approved");
  return { order, request };
}

const statusOf = async (id: number) =>
  (await w.app.db.getRepository("orders").findOne({ filterByTk: id }))?.get("approval_status") ??
  null;

beforeAll(async () => {
  w = await createWorld({ plugins: ["notification-manager", "workflow"] });
  plugin = w.app.pm.get("mhd-approvals") as unknown as MhdApprovalsServer;

  const notifications = w.app.pm.get("notification-manager") as unknown as {
    registerChannelType(o: { type: string; Channel: unknown; useQueue?: boolean }): void;
  };
  class TestChannel {
    async send(args: { message: Sent["message"]; receivers: Sent["receivers"] }) {
      sent.push({ receivers: args.receivers, message: args.message });
      return { status: "success", message: args.message };
    }
  }
  notifications.registerChannelType({ type: "test", Channel: TestChannel, useQueue: false });
  await w.app.db.getRepository("notificationChannels").create({
    values: { name: "approvals", title: "Approvals", notificationType: "test", options: {} },
  });

  await w.app.db.getRepository("collections.fields", "orders").create({
    values: {
      name: "approval_status",
      type: "string",
      interface: "select",
      uiSchema: { type: "string", "x-component": "Select", enum: [] },
    },
    context: {},
  });
  await w.app.db.getRepository("collections").create({
    values: {
      name: "receipts",
      fields: [
        { name: "note", type: "string", interface: "input" },
        {
          name: "order",
          type: "belongsTo",
          target: "orders",
          foreignKey: "orderId",
          interface: "m2o",
        },
      ],
    },
    context: {},
  });

  const roles = w.app.db.getRepository("roles");
  // Views (and edits) business records, and may cancel approved requests.
  await roles.create({
    values: {
      name: "canceller",
      title: "Canceller",
      strategy: { actions: ["view", "update"] },
      snippets: ["pm.mhd-approvals.cancel"],
    },
  });
  // May cancel, but cannot view orders.
  await roles.create({
    values: {
      name: "blindCanceller",
      title: "Blind canceller",
      strategy: { actions: [] },
      snippets: ["pm.mhd-approvals.cancel"],
    },
  });
  root = await w.as("root");
  // The canceller cannot view receipts: the guard counts them anyway.
  const res = await root.resource("roles.dataSourceResources", "canceller").create({
    values: { name: "receipts", usingActionsConfig: true, actions: [], dataSourceKey: "main" },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const user = await w.app.db.getRepository("users").create({
    values: {
      username: "canceller",
      nickname: "canceller",
      roles: ["canceller", "blindCanceller"],
    },
  });
  cancellerId = user.get("id") as number;

  const locked = await call(root, "saveProcess", {
    values: {
      title: "Purchase order",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      steps: steps(w),
      notificationChannel: "approvals",
      statusField: "approval_status",
      lockAfterApproval: true,
    },
  });
  expect(locked.status, JSON.stringify(locked.error)).toBe(200);
  lockedProcess = (locked.data as { id: number }).id;
  const open = await call(root, "saveProcess", {
    values: {
      title: "Open order",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      steps: steps(w),
      lockAfterApproval: false,
      cancelGuard: { collectionName: "receipts", field: "order" },
    },
  });
  expect(open.status, JSON.stringify(open.error)).toBe(200);
  openProcess = (open.data as { id: number }).id;
});

afterAll(async () => {
  await w?.app.destroy();
});

beforeEach(async () => {
  await plugin.outbox.flush();
  sent.length = 0;
});

describe("cancelling an approved request", () => {
  it("cancels with the capability and a reason; the record stays closed", async () => {
    const { order, request } = await approved(lockedProcess, "CX-1");
    expect(await statusOf(order.id)).toBe("approved");
    const completedAt = async () =>
      (await w.app.db.getModel("mhdApprovalRequests").findOne({ where: { id: request.id } }))?.get(
        "completedAt",
      ) as Date;
    const approvedAt = await completedAt();
    expect(approvedAt).toBeTruthy();

    const before = await call(await canceller(), "get", { requestId: request.id });
    expect(before.status, JSON.stringify(before.error)).toBe(200);
    expect((before.data as { permissions: { canCancel: boolean } }).permissions.canCancel).toBe(
      true,
    );
    const asAlice = await call(await w.as("alice"), "get", { requestId: request.id });
    expect((asAlice.data as { permissions: { canCancel: boolean } }).permissions.canCancel).toBe(
      false,
    );

    const res = await call(await canceller(), "cancel", {
      requestId: request.id,
      version: request.version,
      reason: "Supplier withdrew the offer",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(res.data).toMatchObject({ status: "cancelled", version: request.version + 1 });
    // Still the time of the approval.
    expect((await completedAt()).getTime()).toBe(approvedAt.getTime());

    // The timeline names who cancelled and why; the items keep their decisions.
    const event = await w.app.db
      .getModel("mhdApprovalEvents")
      .findOne({ where: { requestId: request.id, type: "cancelled" } });
    expect(event?.get("actorId")).toBe(String(cancellerId));
    expect(event?.get("comment")).toBe("Supplier withdrew the offer");
    expect(event?.get("data")).toEqual({ previousStatus: "approved" });
    const items = await w.app.db
      .getModel("mhdApprovalItems")
      .findAll({ where: { requestId: request.id } });
    expect(items.map((i) => i.get("status"))).toEqual(["approved"]);

    // The status field follows; the lock stays.
    expect(await statusOf(order.id)).toBe("cancelled");
    const edit = await (await w.as("alice")).resource("orders").update({
      filterByTk: order.id,
      values: { code: "CX-1b" },
    });
    expect(edit.status).toBe(423);

    // Never again: no second cancellation, no new submission.
    const again = await call(await canceller(), "cancel", {
      requestId: request.id,
      version: request.version + 1,
      reason: "Twice",
    });
    expect(again.error?.code).toBe("NOT_CANCELLABLE");
    const resubmit = await call(await w.as("alice"), "submit", {
      processId: lockedProcess,
      sourceKey: order.id,
    });
    expect(resubmit.error?.code).toBe("ALREADY_CANCELLED");
    const after = await call(await canceller(), "get", { requestId: request.id });
    expect((after.data as { permissions: { canCancel: boolean } }).permissions.canCancel).toBe(
      false,
    );
  });

  it("refuses without the capability, a reason, a visible record or an approved request", async () => {
    const { request } = await approved(lockedProcess, "CX-2");
    const values = { requestId: request.id, version: request.version, reason: "Why" };

    const alice = await call(await w.as("alice"), "cancel", values);
    expect(alice.status).toBe(403);
    expect(alice.error?.code).toBe("FORBIDDEN");
    const blank = await call(await canceller(), "cancel", { ...values, reason: "   " });
    expect(blank.error?.code).toBe("COMMENT_REQUIRED");
    const stale = await call(await canceller(), "cancel", { ...values, version: 1 });
    expect(stale.error?.code).toBe("STALE_REQUEST");
    const blind = await call(await blindCanceller(), "cancel", values);
    expect(blind.status).toBe(403);
    expect(blind.error?.code).toBe("SOURCE_FORBIDDEN");

    const inReview = await submit(lockedProcess, (await newOrder("CX-3")).id);
    const notYet = await call(await canceller(), "cancel", {
      requestId: inReview.id,
      version: inReview.version,
      reason: "Why",
    });
    expect(notYet.error?.code).toBe("NOT_CANCELLABLE");

    // Nothing changed.
    const still = await call(await canceller(), "get", { requestId: request.id });
    expect(still.data).toMatchObject({ status: "approved", version: request.version });
  });

  it("tells the submitter and the reviewers who decided, and runs the cancelled workflows", async () => {
    const workflow = await w.app.db.getRepository("workflows").create({
      values: {
        title: "On cancel",
        type: TRIGGER_TYPE,
        enabled: true,
        config: { processIds: [lockedProcess], events: ["cancelled"] },
      },
    });
    const { request } = await approved(lockedProcess, "CX-4");
    await plugin.outbox.flush();
    sent.length = 0;

    const res = await call(await canceller(), "cancel", {
      requestId: request.id,
      version: request.version,
      reason: "Duplicate order",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    await plugin.outbox.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.message.title).toBe(`Approval cancelled: Purchase order #${request.id}`);
    expect(sent[0]!.message.content).toBe("Duplicate order");
    expect([...sent[0]!.receivers.value].sort()).toEqual(
      [w.users.alice, w.users.manager, w.users.fin1].map((u) => u.get("id") as number).sort(),
    );

    const runs = await until(
      () => w.app.db.getModel("executions").findAll({ where: { workflowId: workflow.get("id") } }),
      (rows) => rows.length >= 1,
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]!.get("context")).toMatchObject({
      event: "cancelled",
      data: { previousStatus: "approved" },
      actorId: String(cancellerId),
      comment: "Duplicate order",
      request: { id: request.id, status: "cancelled" },
    });
    await workflow.update({ enabled: false });
  });

  it("leaves a record open when the process does not keep approved records locked", async () => {
    const { order, request } = await approved(openProcess, "CX-5");
    const res = await call(await canceller(), "cancel", {
      requestId: request.id,
      version: request.version,
      reason: "Not needed",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const edit = await (await w.as("alice")).resource("orders").update({
      filterByTk: order.id,
      values: { code: "CX-5b" },
    });
    expect(edit.status).toBe(200);
  });

  it("allows only one of two cancellations at the same time", async () => {
    const { request } = await approved(lockedProcess, "CX-6");
    const values = { requestId: request.id, version: request.version, reason: "Race" };
    const [a, b] = await Promise.all([
      call(await canceller(), "cancel", values),
      call(await canceller(), "cancel", values),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const events = await w.app.db
      .getModel("mhdApprovalEvents")
      .count({ where: { requestId: request.id, type: "cancelled" } });
    expect(events).toBe(1);
  });
});

describe("cancel guard", () => {
  it("refuses while records point to the record, even ones the canceller cannot see", async () => {
    const { order, request } = await approved(openProcess, "CX-7");
    const receipt = await w.app.db
      .getRepository("receipts")
      .create({ values: { note: "Delivered", orderId: order.id } });
    const values = { requestId: request.id, version: request.version, reason: "Why" };

    const blocked = await call(await canceller(), "cancel", values);
    expect(blocked.status).toBe(409);
    expect(blocked.error?.code).toBe("CANCEL_BLOCKED");
    expect(blocked.error?.message).toContain("1 record(s)");

    await receipt.destroy();
    const ok = await call(await canceller(), "cancel", values);
    expect(ok.status, JSON.stringify(ok.error)).toBe(200);
  });

  it("refuses when the guard no longer fits the database", async () => {
    await w.app.db.getRepository("collections").create({
      values: {
        name: "returns",
        fields: [
          {
            name: "order",
            type: "belongsTo",
            target: "orders",
            foreignKey: "orderId",
            interface: "m2o",
          },
        ],
      },
      context: {},
    });
    const saved = await call(root, "saveProcess", {
      values: {
        title: "Guarded by returns",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: steps(w),
        cancelGuard: { collectionName: "returns", field: "order" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const { request } = await approved((saved.data as { id: number }).id, "CX-8");
    await (
      w.app.db.getRepository("collections.fields", "returns") as unknown as {
        destroy: (o: unknown) => Promise<unknown>;
      }
    ).destroy({ filter: { name: "order" }, context: {} });

    const res = await call(await canceller(), "cancel", {
      requestId: request.id,
      version: request.version,
      reason: "Why",
    });
    expect(res.error?.code).toBe("INVALID_PROCESS");
    expect(res.error?.message).toContain("Cancel guard");
  });

  it.each([
    [{ collectionName: "nothing", field: "order" }, "is not a collection"],
    [{ collectionName: "receipts", field: "note" }, "many-to-one field"],
    [{ collectionName: "orders", field: "manager" }, "another collection"],
    [{ collectionName: "orderLines", field: "nothing" }, "many-to-one field"],
  ])("refuses the setting %j", async (cancelGuard, message) => {
    const res = await call(root, "saveProcess", {
      values: {
        title: "Bad guard",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: steps(w),
        cancelGuard,
      },
    });
    expect(res.status).toBe(422);
    expect(res.error?.message).toContain(message);
  });

  it("is cleared when a save leaves it out", async () => {
    const values = {
      title: "Cleared guard",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      steps: steps(w),
    };
    const saved = await call(root, "saveProcess", {
      values: { ...values, cancelGuard: { collectionName: "receipts", field: "order" } },
    });
    const id = (saved.data as { id: number }).id;
    expect((await call(root, "getProcess", { id })).data).toMatchObject({
      cancelGuard: { collectionName: "receipts", field: "order" },
    });
    await call(root, "saveProcess", { id, values });
    expect((await call(root, "getProcess", { id })).data).toMatchObject({ cancelGuard: null });
  });
});
