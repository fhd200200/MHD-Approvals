import type { Model } from "@nocobase/database";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Outbox } from "../outbox";
import type MhdApprovalsServer from "../plugin";
import { INSTRUCTION_TYPE, TRIGGER_TYPE } from "../workflow";
import { call, createOrder, createWorld, idOf, type World } from "./helpers";

interface Sent {
  channel: string;
  receivers: { type: string; value: number[] };
  message: { title: string; content: string; options?: { url?: string } };
}

let w: World;
let plugin: MhdApprovalsServer;
const sent: Sent[] = [];
/** When set, the test channel reports a failure. */
let failSends = 0;
let processId: number;

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > end) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const outboxRows = () => w.app.db.getModel("mhdApprovalOutbox").findAll({ order: [["id", "ASC"]] });

beforeAll(async () => {
  w = await createWorld({ plugins: ["notification-manager", "workflow"] });
  plugin = w.app.pm.get("mhd-approvals") as unknown as MhdApprovalsServer;

  // A channel type that records what it is asked to send.
  const notifications = w.app.pm.get("notification-manager") as unknown as {
    registerChannelType(o: { type: string; Channel: unknown; useQueue?: boolean }): void;
  };
  class TestChannel {
    async send(args: {
      channel: { name: string };
      message: Sent["message"];
      receivers: Sent["receivers"];
    }) {
      if (failSends > 0) {
        failSends -= 1;
        return { status: "failure", reason: "test failure", message: args.message };
      }
      sent.push({ channel: args.channel.name, receivers: args.receivers, message: args.message });
      return { status: "success", message: args.message };
    }
  }
  notifications.registerChannelType({ type: "test", Channel: TestChannel, useQueue: false });
  await w.app.db.getRepository("notificationChannels").create({
    values: { name: "approvals", title: "Approvals", notificationType: "test", options: {} },
  });

  const root = await w.as("root");
  const saved = await call(root, "saveProcess", {
    values: {
      title: "Purchase order",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      notificationChannel: "approvals",
      steps: [
        { id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" },
        {
          id: "finance",
          title: "Finance",
          agreement: "any",
          reviewerIds: [idOf(w.users.fin1), idOf(w.users.fin2)],
        },
      ],
      lockAfterApproval: false,
    },
  });
  expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  processId = (saved.data as { id: number }).id;
});

afterAll(async () => {
  await w?.app.destroy();
});

beforeEach(async () => {
  await plugin.outbox.flush();
  sent.length = 0;
  failSends = 0;
});

const managerId = () => w.users.manager.get("id") as number;

async function submitOrder(code: string) {
  const alice = await w.as("alice");
  const order = await createOrder(alice, { code, total: 10, managerId: managerId() });
  const submitted = await call(alice, "submit", { processId, sourceKey: order.id });
  expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
  return { order, request: submitted.data as { id: number; version: number } };
}

describe("notifications", () => {
  it("rejects a process whose notification channel does not exist", async () => {
    const root = await w.as("root");
    const res = await call(root, "saveProcess", {
      values: {
        title: "Bad channel",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        notificationChannel: "missing",
        steps: [{ id: "s", title: "S", agreement: "all", reviewerIds: [idOf(w.users.fin1)] }],
      },
    });
    expect(res.status).toBe(422);
    expect(res.error?.code).toBe("INVALID_PROCESS");
    const meta = await call(root, "metadata");
    expect(
      (meta.data as { notificationChannels: Array<{ name: string }> }).notificationChannels,
    ).toEqual([expect.objectContaining({ name: "approvals", type: "test" })]);
  });

  it("notifies reviewers when a step starts and the initiator when it completes", async () => {
    const { request } = await submitOrder("PO-N1");
    await plugin.outbox.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.channel).toBe("approvals");
    expect(sent[0]!.receivers).toEqual({ type: "userId", value: [managerId()] });
    expect(sent[0]!.message.title).toContain(`Purchase order #${request.id}`);
    expect(sent[0]!.message.options?.url).toBe(`/admin/mhd-approvals/requests/${request.id}`);
    // Never the record's values (the title field holds "PO-N1").
    expect(JSON.stringify(sent[0]!.message)).not.toContain("PO-N1");

    const manager = await w.as("manager");
    const step1 = await call(manager, "decide", {
      requestId: request.id,
      version: request.version,
      decision: "approve",
    });
    expect(step1.status, JSON.stringify(step1.error)).toBe(200);
    await plugin.outbox.flush();
    expect(sent).toHaveLength(2);
    expect([...sent[1]!.receivers.value].sort()).toEqual(
      [w.users.fin1.get("id"), w.users.fin2.get("id")].sort(),
    );

    const fin2 = await w.as("fin2");
    const step2 = await call(fin2, "decide", {
      requestId: request.id,
      version: (step1.data as { version: number }).version,
      decision: "reject",
      comment: "Over budget",
    });
    expect(step2.status, JSON.stringify(step2.error)).toBe(200);
    await plugin.outbox.flush();
    // "Any" agreement: one rejection does not end the step, so nothing is sent yet.
    expect(sent).toHaveLength(2);
    const fin1 = await w.as("fin1");
    const step3 = await call(fin1, "decide", {
      requestId: request.id,
      version: (step2.data as { version: number }).version,
      decision: "reject",
      comment: "Over budget",
    });
    expect(step3.status, JSON.stringify(step3.error)).toBe(200);
    await plugin.outbox.flush();
    expect(sent).toHaveLength(3);
    expect(sent[2]!.receivers.value).toEqual([w.users.alice.get("id")]);
    expect(sent[2]!.message.title).toMatch(/^Rejected:/);
    expect(sent[2]!.message.content).toBe("Over budget");
  });

  it("tells a reviewer about their task even when they submitted the request", async () => {
    const alice = await w.as("alice");
    const aliceId = w.users.alice.get("id") as number;
    // Alice is the order's manager, so the first step waits for her own approval.
    const order = await createOrder(alice, { code: "PO-self", total: 10, managerId: aliceId });
    const submitted = await call(alice, "submit", { processId, sourceKey: order.id });
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
    await plugin.outbox.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.receivers.value).toEqual([aliceId]);
    expect(sent[0]!.message.title).toBe(
      `Your approval is needed: Purchase order #${(submitted.data as { id: number }).id}`,
    );
  });

  it("notifies the initiator of a return and the reviewers of a withdrawal", async () => {
    const first = await submitOrder("PO-N2");
    const manager = await w.as("manager");
    const returned = await call(manager, "return", {
      requestId: first.request.id,
      version: first.request.version,
      comment: "Attach the quote",
    });
    expect(returned.status, JSON.stringify(returned.error)).toBe(200);

    const second = await submitOrder("PO-N3");
    const alice = await w.as("alice");
    const withdrawn = await call(alice, "withdraw", {
      requestId: second.request.id,
      version: second.request.version,
    });
    expect(withdrawn.status, JSON.stringify(withdrawn.error)).toBe(200);
    await plugin.outbox.flush();

    const titles = sent.map((s) => s.message.title);
    expect(titles).toEqual([
      `Your approval is needed: Purchase order #${first.request.id}`,
      `Returned to you: Purchase order #${first.request.id}`,
      `Your approval is needed: Purchase order #${second.request.id}`,
      `Withdrawn: Purchase order #${second.request.id}`,
    ]);
    expect(sent[1]!.receivers.value).toEqual([w.users.alice.get("id")]);
    expect(sent[1]!.message.content).toBe("Attach the quote");
    expect(sent[3]!.receivers.value).toEqual([managerId()]);
  });

  it("in a sequence step, tells each reviewer only when their turn comes", async () => {
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: {
        title: "In turn",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        notificationChannel: "approvals",
        steps: [
          {
            id: "seq",
            title: "Seq",
            agreement: "sequence",
            reviewerIds: [idOf(w.users.fin2), idOf(w.users.fin1)],
          },
        ],
        lockAfterApproval: false,
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const alice = await w.as("alice");
    const order = await createOrder(alice, { code: "PO-seq", total: 1, managerId: managerId() });
    const submitted = await call(alice, "submit", {
      processId: (saved.data as { id: number }).id,
      sourceKey: order.id,
    });
    expect(submitted.status, JSON.stringify(submitted.error)).toBe(200);
    const request = submitted.data as { id: number; version: number };
    await plugin.outbox.flush();
    expect(sent.map((s) => s.receivers.value)).toEqual([[w.users.fin2.get("id")]]);

    const fin2 = await w.as("fin2");
    const first = await call(fin2, "decide", {
      requestId: request.id,
      version: request.version,
      decision: "approve",
    });
    expect(first.status, JSON.stringify(first.error)).toBe(200);
    await plugin.outbox.flush();
    expect(sent.map((s) => s.receivers.value)).toEqual([
      [w.users.fin2.get("id")],
      [w.users.fin1.get("id")],
    ]);

    // A withdrawal is announced only to who was told about the request.
    const withdrawn = await call(alice, "withdraw", {
      requestId: request.id,
      version: (first.data as { version: number }).version,
    });
    expect(withdrawn.status, JSON.stringify(withdrawn.error)).toBe(200);
    await plugin.outbox.flush();
    expect(sent.at(-1)!.message.title).toMatch(/^Withdrawn:/);
    expect(sent.at(-1)!.receivers.value).toEqual([w.users.fin1.get("id")]);
  });

  it("writes nothing when the state change rolls back", async () => {
    const before = (await outboxRows()).length;
    const alice = await w.as("alice");
    const order = await createOrder(alice, { code: "PO-N4", total: 1, managerId: managerId() });
    await call(alice, "submit", { processId, sourceKey: order.id });
    // The second submission fails (already in review): it must leave no outbox rows.
    const again = await call(alice, "submit", { processId, sourceKey: order.id });
    expect(again.status).toBe(409);
    await plugin.outbox.flush();
    expect((await outboxRows()).length).toBe(before + 1);
    expect(sent).toHaveLength(1);
  });

  it("retries a failed delivery and keeps the error", async () => {
    failSends = 1;
    const { request } = await submitOrder("PO-N5");
    await plugin.outbox.flush();
    expect(sent).toHaveLength(0);
    const [row] = await w.app.db
      .getModel("mhdApprovalOutbox")
      .findAll({ where: { requestId: request.id } });
    expect(row?.get("status")).toBe("pending");
    expect(row?.get("attempts")).toBe(1);
    expect(row?.get("lastError")).toBe("test failure");

    // Make the retry due now instead of waiting for the backoff.
    await row!.update({ availableAt: new Date(Date.now() - 1000) });
    await plugin.outbox.flush();
    expect(sent).toHaveLength(1);
    await row!.reload();
    expect(row!.get("status")).toBe("done");
    expect(row!.get("attempts")).toBe(2);
  });

  it("keeps the lease while a slow delivery runs, so another node does not deliver it too", async () => {
    // The plugin's own outbox must not take this row.
    await plugin.outbox.stop();
    try {
      const calls: number[] = [];
      const logger = { warn: () => {}, error: () => {} };
      const slow = async (entry: { id: number }) => {
        calls.push(entry.id);
        await new Promise((r) => setTimeout(r, 1_000));
        return { status: "done" as const };
      };
      const nodeA = new Outbox(w.app.db, logger, { leaseMs: 300 });
      const nodeB = new Outbox(w.app.db, logger, { leaseMs: 300 });
      nodeA.handle("notify", slow);
      nodeB.handle("notify", slow);
      const row = await w.app.db.getModel("mhdApprovalOutbox").create({
        requestId: 0,
        kind: "notify",
        event: "test",
        payload: {},
        status: "pending",
        attempts: 0,
        availableAt: new Date(Date.now() - 1000),
      });
      const first = nodeA.flush();
      // Node B looks several times while node A is still delivering, past the lease.
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 250));
        await nodeB.flush();
      }
      await first;
      expect(calls).toEqual([row.get("id")]);
      await row.reload();
      expect(row.get("status")).toBe("done");
    } finally {
      plugin.outbox.start();
    }
  });

  it("keeps the retry time when a lease renewal is still running as the delivery fails", async () => {
    await plugin.outbox.stop();
    try {
      const logger = { warn: () => {}, error: () => {} };
      const node = new Outbox(w.app.db, logger, { leaseMs: 60_000, retryBaseMs: 1_000 });
      // Hold the renewal's UPDATE until the handler has returned "retry".
      let releaseRenewal!: () => void;
      const renewalHeld = new Promise<void>((resolve) => (releaseRenewal = resolve));
      const original = (node as unknown as { renewLease: (id: number, a: number) => Promise<void> })
        .renewLease;
      (node as unknown as { renewLease: unknown }).renewLease = async (id: number, a: number) => {
        await renewalHeld;
        return original.call(node, id, a);
      };
      (node as unknown as { options: { leaseMs: number } }).options.leaseMs = 60;
      node.handle("notify", async () => {
        await new Promise((r) => setTimeout(r, 100));
        setTimeout(releaseRenewal, 50);
        return { status: "retry" as const, reason: "try later" };
      });
      const row = await w.app.db.getModel("mhdApprovalOutbox").create({
        requestId: 0,
        kind: "notify",
        event: "test",
        payload: {},
        status: "pending",
        attempts: 0,
        availableAt: new Date(Date.now() - 1000),
      });
      const started = Date.now();
      await node.flush();
      // Give a late renewal time to land before reading the row.
      await new Promise((r) => setTimeout(r, 300));
      await row.reload();
      expect(row.get("status")).toBe("pending");
      // Due after the retry backoff (1 s), not after a renewed 60 ms lease.
      const due = (row.get("availableAt") as Date).getTime() - started;
      expect(due).toBeGreaterThanOrEqual(1_000);
    } finally {
      plugin.outbox.start();
    }
  });

  it("delivers each row once when two passes race", async () => {
    await submitOrder("PO-N6");
    await Promise.all([plugin.outbox.flush(), plugin.outbox.flush(), plugin.outbox.flush()]);
    expect(sent).toHaveLength(1);
  });
});

describe("workflow integration", () => {
  const executions = (workflowId: number) =>
    w.app.db.getRepository("executions").find({ filter: { workflowId }, sort: ["id"] }) as Promise<
      Model[]
    >;

  it("runs workflows listening to approval events, filtered by process and event", async () => {
    const workflows = w.app.db.getRepository("workflows");
    const completed = await workflows.create({
      values: {
        title: "On completion",
        type: TRIGGER_TYPE,
        enabled: true,
        config: { processIds: [processId], events: ["completed"] },
      },
    });
    const anyEvent = await workflows.create({
      values: { title: "Any event", type: TRIGGER_TYPE, enabled: true, config: {} },
    });
    const otherProcess = await workflows.create({
      values: {
        title: "Other process",
        type: TRIGGER_TYPE,
        enabled: true,
        config: { processIds: [processId + 1000] },
      },
    });

    const { request } = await submitOrder("PO-W1");
    const manager = await w.as("manager");
    const step1 = await call(manager, "decide", {
      requestId: request.id,
      version: request.version,
      decision: "approve",
    });
    const fin1 = await w.as("fin1");
    const step2 = await call(fin1, "decide", {
      requestId: request.id,
      version: (step1.data as { version: number }).version,
      decision: "approve",
    });
    expect(step2.status, JSON.stringify(step2.error)).toBe(200);
    await plugin.outbox.flush();

    const done = await until(
      () => executions(completed.get("id") as number),
      (rows) => rows.length >= 1,
    );
    expect(done).toHaveLength(1);
    const context = done[0]!.get("context") as {
      event: string;
      data: { status: string };
      actorId: string;
      request: { id: number; status: string; sourceKey: string };
    };
    expect(context.event).toBe("completed");
    expect(context.data.status).toBe("approved");
    expect(context.actorId).toBe(idOf(w.users.fin1));
    expect(context.request).toMatchObject({ id: request.id, status: "approved" });

    // submitted, decided, advanced, decided, completed
    const all = await until(
      () => executions(anyEvent.get("id") as number),
      (rows) => rows.length >= 5,
    );
    expect(all.map((e) => (e.get("context") as { event: string }).event)).toEqual([
      "submitted",
      "decided",
      "advanced",
      "decided",
      "completed",
    ]);
    expect(await executions(otherProcess.get("id") as number)).toHaveLength(0);

    // Each outbox row ran its workflow once, and redelivery does not run it again.
    const rows = await w.app.db
      .getModel("mhdApprovalOutbox")
      .findAll({ where: { requestId: request.id, kind: "workflow" } });
    expect(rows.every((r) => r.get("status") === "done")).toBe(true);
    for (const row of rows) await row.update({ status: "pending", availableAt: new Date(0) });
    await plugin.outbox.flush();
    expect(await executions(anyEvent.get("id") as number)).toHaveLength(5);

    for (const wf of [completed, anyEvent, otherProcess]) await wf.update({ enabled: false });
  });

  it("rejects an invalid trigger configuration", async () => {
    const root = await w.as("root");
    const res = await root.resource("workflows").create({
      values: { title: "Bad", type: TRIGGER_TYPE, config: { events: ["exploded"] } },
    });
    expect(res.status).toBe(400);
  });

  it("applies the process's initiator rules to workflow submissions", async () => {
    const root = await w.as("root");
    const restricted = async (initiators: { userIds?: string[]; roleNames?: string[] }) => {
      const saved = await call(root, "saveProcess", {
        values: {
          title: `Restricted ${JSON.stringify(initiators)}`,
          collectionName: "orders",
          mode: "record",
          titleField: "code",
          initiators: { userIds: [], roleNames: [], ...initiators },
          steps: [{ id: "s", title: "S", agreement: "all", reviewerIds: [idOf(w.users.fin1)] }],
          lockAfterApproval: false,
        },
      });
      expect(saved.status, JSON.stringify(saved.error)).toBe(200);
      return (saved.data as { id: number }).id;
    };
    const bobOnly = await restricted({ userIds: [idOf(w.users.bob)] });
    const staffRole = await restricted({ roleNames: ["staff"] });
    const alice = await w.as("alice");
    const order = await createOrder(alice, { code: "PO-W3", total: 1, managerId: managerId() });

    await expect(
      plugin.service.submitAsSystem(idOf(w.users.alice), {
        processId: bobOnly,
        sourceKey: order.id,
      }),
    ).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    await expect(
      plugin.service.submitAsSystem(idOf(w.users.outsider), {
        processId: staffRole,
        sourceKey: order.id,
      }),
    ).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    await expect(
      plugin.service.submitAsSystem("999999", { processId: staffRole, sourceKey: order.id }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // Alice has the "staff" role.
    const ok = await plugin.service.submitAsSystem(idOf(w.users.alice), {
      processId: staffRole,
      sourceKey: order.id,
    });
    expect(ok.status).toBe("in_review");
    // The timeline says a workflow submitted it in Alice's name.
    const view = (await call(await w.as("alice"), "get", { requestId: ok.id })).data as {
      events: Array<{ type: string; actor: { id: string } | null; data: unknown }>;
    };
    expect(view.events[0]).toMatchObject({
      type: "submitted",
      actor: { id: idOf(w.users.alice) },
      data: { via: "workflow" },
    });
  });

  it("submits a record for approval from a workflow node", async () => {
    const workflows = w.app.db.getRepository("workflows");
    const workflow = await workflows.create({
      values: {
        title: "Auto-submit new orders",
        type: "collection",
        enabled: true,
        config: { collection: "orders", mode: 1 },
      },
    });
    await w.app.db.getRepository("flow_nodes").create({
      values: {
        workflowId: workflow.get("id"),
        type: INSTRUCTION_TYPE,
        title: "Submit",
        config: {
          processId,
          sourceKey: "{{$context.data.id}}",
          initiatorId: "{{$context.data.createdById}}",
          comment: "Submitted automatically",
        },
      },
    });

    const alice = await w.as("alice");
    const order = await createOrder(alice, { code: "PO-W2", total: 5, managerId: managerId() });
    const rows = await until(
      () =>
        w.app.db
          .getModel("mhdApprovalRequests")
          .findAll({ where: { sourceCollection: "orders", sourceKey: String(order.id) } }),
      (r) => r.length > 0,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.get("initiatorId")).toBe(idOf(w.users.alice));
    expect(rows[0]!.get("status")).toBe("in_review");

    // The record is now locked.
    const edit = await alice
      .resource("orders")
      .update({ filterByTk: order.id, values: { total: 6 } });
    expect(edit.status).toBe(423);

    // The node's job holds the new request.
    const [execution] = await until(
      () => executions(workflow.get("id") as number),
      (r) => r.length > 0 && r[0]!.get("status") !== 0,
    );
    expect(execution!.get("status")).toBe(1);
    const instruction = w.app.db.getRepository("flow_nodes");
    const node = await instruction.findOne({ filter: { workflowId: workflow.get("id") } });
    const job = await w.app.db
      .getRepository("jobs")
      .findOne({ filter: { executionId: execution!.get("id"), nodeId: node!.get("id") } });
    expect(job?.get("result")).toMatchObject({ id: rows[0]!.get("id"), status: "in_review" });

    await workflow.update({ enabled: false });
  });
});
