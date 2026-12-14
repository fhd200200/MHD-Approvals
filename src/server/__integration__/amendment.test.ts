import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Model } from "@nocobase/database";
import type MhdApprovalsServer from "../plugin";
import { TRIGGER_TYPE } from "../workflow";
import { call, createWorld, idOf, type Agent, type World } from "./helpers";

/**
 * Amending an approved record: the record and its lines are stored as approved, reopened for
 * changes, and submitted again through the process from the start. Approved, the changes
 * stay and the revision number goes up; rejected, withdrawn or discarded, the record and
 * its lines are set back to the approved version.
 */

let w: World;
let root: Agent;
let amenderId: number;
let processId: number;
let openProcessId: number;

type Summary = { id: number; version: number; status: string };
type Line = { id: number; name: string; qty: number; price: string | number };

const amender = () => w.app.agent().login(amenderId, "amender");

async function newOrder(code: string, lines: Array<{ name: string; qty: number; price: number }>) {
  const agent = await amender();
  const res = await agent.resource("orders").create({
    values: { code, total: 100, managerId: w.users.manager.get("id") },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const id = (res.body.data as { id: number }).id;
  for (const line of lines) {
    const r = await agent.resource("orderLines").create({ values: { ...line, orderId: id } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  return id;
}

async function approveAll(request: { id: number; version: number }) {
  const m = await call(await w.as("manager"), "decide", {
    requestId: request.id,
    version: request.version,
    decision: "approve",
  });
  expect(m.status, JSON.stringify(m.error)).toBe(200);
  const f = await call(await w.as("fin1"), "decide", {
    requestId: request.id,
    version: (m.data as Summary).version,
    decision: "approve",
  });
  expect(f.status, JSON.stringify(f.error)).toBe(200);
  expect((f.data as Summary).status).toBe("approved");
  return f.data as Summary;
}

async function submit(orderId: number, process = processId) {
  const r = await call(await amender(), "submit", { processId: process, sourceKey: orderId });
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as Summary;
}

/** A new order with two lines, submitted and approved. */
async function approvedOrder(code: string, process = processId) {
  const orderId = await newOrder(code, [
    { name: "cement", qty: 10, price: 5.5 },
    { name: "steel", qty: 3, price: 120 },
  ]);
  const request = await approveAll(await submit(orderId, process));
  return { orderId, request };
}

async function amend(request: { id: number; version: number }, reason = "Supplier changed prices") {
  const r = await call(await amender(), "requestAmendment", {
    requestId: request.id,
    version: request.version,
    reason,
  });
  expect(r.status, JSON.stringify(r.error)).toBe(200);
  return r.data as Summary & { amendment: { id: number; revision: number } };
}

const order = async (id: number) =>
  (await w.app.db.getRepository("orders").findOne({ filterByTk: id })) as Model;

async function linesOf(orderId: number): Promise<Line[]> {
  const rows = (await w.app.db.getRepository("orderLines").find({
    filter: { orderId },
    sort: ["id"],
  })) as Model[];
  return rows.map((r) => ({
    id: r.get("id") as number,
    name: r.get("name") as string,
    qty: r.get("qty") as number,
    price: Number(r.get("price")),
  }));
}

/** Edits made during an amendment: the order's total, one line changed, one removed, one added. */
async function change(orderId: number) {
  const agent = await amender();
  const [first, second] = await linesOf(orderId);
  const edits = [
    await agent.resource("orders").update({ filterByTk: orderId, values: { total: 250 } }),
    await agent
      .resource("orderLines")
      .update({ filterByTk: first!.id, values: { qty: 12, price: 6 } }),
    await agent.resource("orderLines").destroy({ filterByTk: second!.id }),
    await agent
      .resource("orderLines")
      .create({ values: { name: "sand", qty: 7, price: 2, orderId } }),
  ];
  for (const r of edits) expect(r.status, JSON.stringify(r.body)).toBe(200);
}

beforeAll(async () => {
  w = await createWorld({ plugins: ["workflow"] });
  root = await w.as("root");
  const fields = w.app.db.getRepository("collections.fields", "orders");
  await fields.create({
    values: {
      name: "approval_status",
      type: "string",
      interface: "select",
      uiSchema: { type: "string", "x-component": "Select", enum: [] },
    },
    context: {},
  });
  await fields.create({
    values: { name: "rev", type: "integer", interface: "integer" },
    context: {},
  });
  await w.app.db.getRepository("collections.fields", "orderLines").create({
    values: { name: "price", type: "decimal", interface: "number", precision: 12, scale: 2 },
    context: {},
  });

  // Edits business records and may amend approved requests.
  await w.app.db.getRepository("roles").create({
    values: {
      name: "amender",
      title: "Amender",
      strategy: { actions: ["view", "create", "update", "destroy"] },
      snippets: ["pm.mhd-approvals.amend"],
    },
  });
  const user = await w.app.db.getRepository("users").create({
    values: { username: "amy", nickname: "amy", roles: ["amender"] },
  });
  amenderId = user.get("id") as number;

  const steps = [
    { id: "manager", title: "Manager", agreement: "all", reviewerField: "manager" },
    { id: "finance", title: "Finance", agreement: "any", reviewerIds: [idOf(w.users.fin1)] },
  ];
  const locked = await call(root, "saveProcess", {
    values: {
      title: "Purchase order",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      steps,
      numberFormat: "PO-{seq:3}",
      statusField: "approval_status",
      lockAfterApproval: true,
      amendment: { linesField: "lines", revisionField: "rev", keepApprovedLines: false },
    },
  });
  expect(locked.status, JSON.stringify(locked.error)).toBe(200);
  processId = (locked.data as { id: number }).id;
  const open = await call(root, "saveProcess", {
    values: {
      title: "Open order",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      steps,
      lockAfterApproval: false,
      amendment: {},
    },
  });
  expect(open.status, JSON.stringify(open.error)).toBe(200);
  openProcessId = (open.data as { id: number }).id;
}, 120_000);

afterAll(async () => {
  await w?.app.destroy();
});

describe("amending an approved record", () => {
  it("reopens it, then approves the changes as revision 1", async () => {
    const { orderId, request } = await approvedOrder("AM-1");
    expect((await order(orderId)).get("approval_status")).toBe("approved");
    const approvedLines = await linesOf(orderId);

    // Locked after approval: no edit before the amendment.
    const blocked = await (
      await amender()
    )
      .resource("orders")
      .update({ filterByTk: orderId, values: { total: 1 } });
    expect(blocked.status).toBe(423);

    const page = await call(await amender(), "get", { requestId: request.id });
    expect((page.data as { permissions: { canAmend: boolean } }).permissions.canAmend).toBe(true);
    const started = await amend(request);
    expect(started.amendment.revision).toBe(1);
    expect((await order(orderId)).get("approval_status")).toBe("in_amendment");

    await change(orderId);
    // Open: the comparison reads the record as it is now.
    const open = await call(await amender(), "amendmentDiff", { requestId: request.id });
    expect(open.status, JSON.stringify(open.error)).toBe(200);
    expect((open.data as { record: unknown[] }).record).toEqual([
      { field: "total", before: 100, after: 250 },
    ]);

    const b = await submit(orderId);
    const submitted = await call(await amender(), "get", { requestId: b.id });
    const data = submitted.data as {
      number: string;
      previousRequestId: number;
      amendmentId: number;
    };
    expect(data.number).toBe(`${(page.data as { number: string }).number}-R1`);
    expect(Number(data.previousRequestId)).toBe(request.id);
    expect(data.amendmentId).toBe(started.amendment.id);
    expect((await order(orderId)).get("approval_status")).toBe("in_review");

    // The submitted values leave out what the plugin writes itself (status, revision),
    // although the stored snapshot has them; the document's own fields stay.
    const stored = (
      await w.app.db.getRepository("mhdApprovalRequests").findOne({ filterByTk: b.id })
    )?.get("snapshot") as { record: Record<string, unknown> };
    expect(stored.record).toHaveProperty("approval_status");
    const shown = (submitted.data as { snapshot: { record: Record<string, unknown> } }).snapshot;
    expect(shown.record).toMatchObject({ code: "AM-1", total: 250 });
    expect(shown.record).not.toHaveProperty("approval_status");
    expect(shown.record).not.toHaveProperty("rev");
    const original = await call(await amender(), "get", { requestId: request.id });
    expect(
      (original.data as { snapshot: { record: Record<string, unknown> } }).snapshot.record,
    ).not.toHaveProperty("approval_status");

    await approveAll(b);
    const record = await order(orderId);
    expect(record.get("approval_status")).toBe("approved");
    expect(record.get("rev")).toBe(1);
    expect(record.get("total")).toBe(250);
    // Locked again by the amendment's approval.
    const again = await (
      await amender()
    )
      .resource("orders")
      .update({ filterByTk: orderId, values: { total: 1 } });
    expect(again.status).toBe(423);

    // The comparison is kept: it does not follow later changes of the record.
    const diff = await call(await w.as("fin1"), "amendmentDiff", { requestId: b.id });
    expect(diff.status, JSON.stringify(diff.error)).toBe(200);
    const d = diff.data as {
      amendment: { revision: number; status: string; reason: string };
      record: Array<{ field: string; before: unknown; after: unknown }>;
      lines: {
        added: Array<{ values: Record<string, unknown> }>;
        removed: Array<{ key: string; values: Record<string, unknown> }>;
        changed: Array<{ key: string; changes: Array<{ field: string }> }>;
      };
      fields: { record: Array<{ name: string }>; lines: Array<{ name: string }> };
    };
    expect(d.amendment).toMatchObject({ revision: 1, status: "applied" });
    expect(d.record).toEqual([{ field: "total", before: 100, after: 250 }]);
    expect(d.lines.added.map((l) => l.values.name)).toEqual(["sand"]);
    expect(d.lines.removed.map((l) => l.key)).toEqual([String(approvedLines[1]!.id)]);
    expect(d.lines.changed).toHaveLength(1);
    expect(d.lines.changed[0]!.key).toBe(String(approvedLines[0]!.id));
    expect(d.lines.changed[0]!.changes.map((c) => c.field).sort()).toEqual(["price", "qty"]);
    expect(d.fields.lines.map((f) => f.name)).toEqual(
      expect.arrayContaining(["name", "qty", "price"]),
    );

    // The older approval is no longer the record's current one.
    const old = await call(await amender(), "get", { requestId: request.id });
    const perms = (old.data as { permissions: { canAmend: boolean } }).permissions;
    expect(perms.canAmend).toBe(false);
    const stale = await call(await amender(), "requestAmendment", {
      requestId: request.id,
      version: (old.data as { version: number }).version,
      reason: "again",
    });
    expect(stale.error?.code).toBe("NOT_AMENDABLE");

    // A second amendment is revision 2, from the amended approval.
    const second = await amend({ id: b.id, version: await approvedVersion(b.id) });
    expect(second.amendment.revision).toBe(2);
    const c = await submit(orderId);
    const cPage = await call(await amender(), "get", { requestId: c.id });
    expect((cPage.data as { number: string }).number).toBe(
      `${(page.data as { number: string }).number}-R2`,
    );
    await approveAll(c);
    expect((await order(orderId)).get("rev")).toBe(2);
  }, 60_000);

  it("sets the record and its lines back when the amendment is rejected", async () => {
    const { orderId, request } = await approvedOrder("AM-2");
    const approvedLines = await linesOf(orderId);
    await amend(request);
    await change(orderId);
    const b = await submit(orderId);
    const rejected = await call(await w.as("manager"), "decide", {
      requestId: b.id,
      version: b.version,
      decision: "reject",
      comment: "Too expensive",
    });
    expect(rejected.status, JSON.stringify(rejected.error)).toBe(200);
    expect((rejected.data as Summary).status).toBe("rejected");

    const record = await order(orderId);
    expect(record.get("total")).toBe(100);
    expect(record.get("approval_status")).toBe("approved");
    expect(record.get("rev")).toBeNull();
    // The same lines, with their keys: the removed one is back, the added one is gone.
    expect(await linesOf(orderId)).toEqual(approvedLines);
    // The approval's lock is back.
    const blocked = await (
      await amender()
    )
      .resource("orders")
      .update({ filterByTk: orderId, values: { total: 1 } });
    expect(blocked.status).toBe(423);

    const page = await call(await amender(), "get", { requestId: request.id });
    const p = page.data as {
      permissions: { canAmend: boolean };
      events: Array<{ type: string; data: { amendment?: { how?: string } } }>;
      amendments: Array<{ status: string; closedHow: string }>;
    };
    expect(p.permissions.canAmend).toBe(true);
    expect(p.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["amendment_started", "amendment_restored"]),
    );
    expect(p.amendments.at(-1)).toMatchObject({ status: "restored", closedHow: "rejected" });
    // The comparison stays available on the rejected request.
    const diff = await call(await amender(), "amendmentDiff", { requestId: b.id });
    expect((diff.data as { record: unknown[] }).record).toEqual([
      { field: "total", before: 100, after: 250 },
    ]);
    // Amending again starts from the approved version, as revision 1.
    const again = await amend({ id: request.id, version: (page.data as Summary).version });
    expect(again.amendment.revision).toBe(1);
  }, 60_000);

  it("sets the record back when the amendment is withdrawn", async () => {
    const { orderId, request } = await approvedOrder("AM-3");
    const approvedLines = await linesOf(orderId);
    await amend(request);
    await change(orderId);
    const b = await submit(orderId);
    const res = await call(await amender(), "withdraw", { requestId: b.id, version: b.version });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect((await order(orderId)).get("total")).toBe(100);
    expect(await linesOf(orderId)).toEqual(approvedLines);
    expect((await order(orderId)).get("approval_status")).toBe("approved");
  }, 60_000);

  it("is discarded by its requester before approval, also after being returned", async () => {
    const { orderId, request } = await approvedOrder("AM-4");
    const approvedLines = await linesOf(orderId);
    const started = await amend(request);
    await change(orderId);

    // Only its requester; not while in review.
    const other = await call(await w.as("root"), "discardAmendment", {
      requestId: request.id,
      version: started.version,
    });
    expect(other.error?.code).toBe("FORBIDDEN");
    const b = await submit(orderId);
    const inReview = await call(await amender(), "discardAmendment", {
      requestId: request.id,
      version: started.version,
    });
    expect(inReview.error?.code).toBe("SUBMISSION_ACTIVE");

    // Returned: the record stays as amended, and can be submitted again or discarded.
    const returned = await call(await w.as("manager"), "return", {
      requestId: b.id,
      version: b.version,
      comment: "Explain the new line",
    });
    expect(returned.status, JSON.stringify(returned.error)).toBe(200);
    expect((await order(orderId)).get("total")).toBe(250);
    expect((await order(orderId)).get("approval_status")).toBe("returned");
    const bPage = await call(await amender(), "get", { requestId: b.id });
    expect((bPage.data as { permissions: { canResubmit: boolean } }).permissions.canResubmit).toBe(
      true,
    );
    const aPage = await call(await amender(), "get", { requestId: request.id });
    const perms = (aPage.data as { permissions: { canDiscardAmendment: boolean } }).permissions;
    expect(perms.canDiscardAmendment).toBe(true);

    const discarded = await call(await amender(), "discardAmendment", {
      requestId: request.id,
      version: (aPage.data as Summary).version,
    });
    expect(discarded.status, JSON.stringify(discarded.error)).toBe(200);
    expect((await order(orderId)).get("total")).toBe(100);
    expect(await linesOf(orderId)).toEqual(approvedLines);
    expect((await order(orderId)).get("approval_status")).toBe("approved");
    // The returned request cannot be submitted again: the amendment is over.
    const resubmit = await call(await amender(), "submit", { processId, sourceKey: orderId });
    expect(resubmit.error?.code).toBe("ALREADY_APPROVED");
  }, 60_000);

  it("resubmits a returned amendment and approves it", async () => {
    const { orderId, request } = await approvedOrder("AM-5");
    await amend(request);
    await change(orderId);
    const b = await submit(orderId);
    const returned = await call(await w.as("manager"), "return", {
      requestId: b.id,
      version: b.version,
      comment: "Explain",
    });
    expect(returned.status).toBe(200);
    const c = await submit(orderId);
    const page = await call(await amender(), "get", { requestId: c.id });
    const data = page.data as { previousRequestId: number; amendmentId: number; number: string };
    expect(Number(data.previousRequestId)).toBe(b.id);
    expect(data.amendmentId).toBeTruthy();
    expect(data.number.endsWith("-R1")).toBe(true);
    await approveAll(c);
    expect((await order(orderId)).get("rev")).toBe(1);
    expect((await order(orderId)).get("total")).toBe(250);
  }, 60_000);

  it("refuses what an amendment does not allow", async () => {
    const { orderId, request } = await approvedOrder("AM-6");
    // Without the capability.
    const alice = await call(await w.as("alice"), "requestAmendment", {
      requestId: request.id,
      version: request.version,
      reason: "x",
    });
    expect(alice.status).toBe(403);
    // Without a reason.
    const empty = await call(await amender(), "requestAmendment", {
      requestId: request.id,
      version: request.version,
      reason: "",
    });
    expect(empty.error?.code).toBe("COMMENT_REQUIRED");
    // An old version.
    const stale = await call(await amender(), "requestAmendment", {
      requestId: request.id,
      version: request.version - 1,
      reason: "x",
    });
    expect(stale.error?.code).toBe("STALE_REQUEST");

    const started = await amend(request);
    // Not twice.
    const twice = await call(await amender(), "requestAmendment", {
      requestId: request.id,
      version: started.version,
      reason: "again",
    });
    expect(twice.error?.code).toBe("AMENDMENT_OPEN");
    // No cancellation and no deletion while it is open.
    const del = await (await amender()).resource("orders").destroy({ filterByTk: orderId });
    expect(del.status).not.toBe(200);
    expect(await order(orderId)).toBeTruthy();
    // Only its requester submits it.
    const bySomeoneElse = await call(await w.as("alice"), "submit", {
      processId,
      sourceKey: orderId,
    });
    expect(bySomeoneElse.error?.code).toBe("RESUBMIT_NOT_ALLOWED");
    // The status field and the revision stay the plugin's.
    const own = await (
      await amender()
    )
      .resource("orders")
      .update({ filterByTk: orderId, values: { rev: 9 } });
    expect(own.status).toBe(403);
  }, 60_000);

  it("refuses an approval that is not approved, and a process without amendments", async () => {
    const orderId = await newOrder("AM-7", [{ name: "x", qty: 1, price: 1 }]);
    const r = await submit(orderId);
    const inReview = await call(await amender(), "requestAmendment", {
      requestId: r.id,
      version: r.version,
      reason: "x",
    });
    expect(inReview.error?.code).toBe("NOT_AMENDABLE");

    const off = await call(root, "saveProcess", {
      values: {
        title: "No amendments",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [{ id: "f", title: "F", agreement: "any", reviewerIds: [idOf(w.users.fin1)] }],
      },
    });
    const offId = (off.data as { id: number }).id;
    const other = await newOrder("AM-8", []);
    const s = await submit(other, offId);
    const f = await call(await w.as("fin1"), "decide", {
      requestId: s.id,
      version: s.version,
      decision: "approve",
    });
    const disabled = await call(await amender(), "requestAmendment", {
      requestId: s.id,
      version: (f.data as Summary).version,
      reason: "x",
    });
    expect(disabled.error?.code).toBe("AMENDMENT_DISABLED");
  }, 60_000);

  it("does not set back or decide when a write of the restore is refused", async () => {
    const { orderId, request } = await approvedOrder("AM-9");
    await amend(request);
    await change(orderId);
    const b = await submit(orderId);
    // A rule that refuses lines being created again.
    const refuse = (instance: Model) => {
      if (instance.isNewRecord) throw new Error("Lines are closed");
    };
    w.app.db.on("orderLines.beforeCreate", refuse);
    try {
      const res = await call(await w.as("manager"), "decide", {
        requestId: b.id,
        version: b.version,
        decision: "reject",
        comment: "no",
      });
      expect(res.error?.code).toBe("RESTORE_FAILED");
      expect(res.error?.message).toContain("Lines are closed");
    } finally {
      w.app.db.off("orderLines.beforeCreate", refuse);
    }
    const page = await call(await amender(), "get", { requestId: b.id });
    expect((page.data as { status: string }).status).toBe("in_review");
    expect((await order(orderId)).get("total")).toBe(250);
  }, 60_000);

  it("works without lines or a revision field, and without locks", async () => {
    const { orderId, request } = await approvedOrder("AM-10", openProcessId);
    await amend(request);
    const agent = await amender();
    await agent.resource("orders").update({ filterByTk: orderId, values: { code: "AM-10b" } });
    const b = await submit(orderId, openProcessId);
    await call(await w.as("manager"), "decide", {
      requestId: b.id,
      version: b.version,
      decision: "reject",
      comment: "no",
    });
    expect((await order(orderId)).get("code")).toBe("AM-10");
  }, 60_000);

  it("fills the status field of records with amendments", async () => {
    const { orderId, request } = await approvedOrder("AM-11");
    await amend(request);
    await w.app.db
      .getModel("orders")
      .update({ approval_status: null }, { where: { id: orderId }, hooks: false });
    const filled = await call(root, "backfillStatus", { id: processId });
    expect(filled.status, JSON.stringify(filled.error)).toBe(200);
    expect((await order(orderId)).get("approval_status")).toBe("in_amendment");
    const statuses = await call(await amender(), "statuses", {
      collectionName: "orders",
      sourceKeys: [orderId],
    });
    expect((statuses.data as Record<string, { status: string }>)[String(orderId)]?.status).toBe(
      "in_amendment",
    );
  }, 60_000);

  it("lets only one of two concurrent amendment requests through", async () => {
    const { request } = await approvedOrder("AM-12");
    const results = await Promise.all(
      [1, 2].map(async () =>
        call(await amender(), "requestAmendment", {
          requestId: request.id,
          version: request.version,
          reason: "race",
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  }, 60_000);

  it("runs workflows on the amendment's events", async () => {
    const plugin = w.app.pm.get("mhd-approvals") as unknown as MhdApprovalsServer;
    const workflow = await w.app.db.getRepository("workflows").create({
      values: {
        title: "On amendment",
        type: TRIGGER_TYPE,
        enabled: true,
        config: {
          processIds: [processId],
          events: ["amendment_started", "amendment_restored", "completed"],
        },
      },
    });
    const { orderId, request } = await approvedOrder("AM-13");
    await plugin.outbox.flush();
    const runs = async () =>
      (
        await w.app.db.getModel("executions").findAll({
          where: { workflowId: workflow.get("id") },
          order: [["id", "ASC"]],
        })
      ).map((r) => r.get("context") as Record<string, unknown>);
    const until = async (n: number) => {
      const end = Date.now() + 20_000;
      for (;;) {
        await plugin.outbox.flush();
        const list = await runs();
        if (list.length >= n || Date.now() > end) return list;
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    const before = (await until(1)).length;

    const started = await amend(request, "New prices");
    await change(orderId);
    const b = await submit(orderId);
    await approveAll(b);
    const list = (await until(before + 2)).slice(before);
    expect(list[0]).toMatchObject({
      event: "amendment_started",
      data: { amendment: { id: started.amendment.id, revision: 1, reason: "New prices" } },
      request: { id: request.id },
    });
    expect(list[1]).toMatchObject({
      event: "completed",
      data: {
        status: "approved",
        amendment: { revision: 1, baseRequestId: request.id, reason: "New prices" },
      },
      request: { id: b.id, previousRequestId: request.id },
    });

    // Rejected: "completed" says the record was set back, and the approved request gets
    // "amendment_restored".
    await amend({ id: b.id, version: await approvedVersion(b.id) }, "More");
    const c = await submit(orderId);
    await call(await w.as("manager"), "decide", {
      requestId: c.id,
      version: c.version,
      decision: "reject",
      comment: "no",
    });
    const more = (await until(before + 5)).slice(before + 2);
    const byEvent = (e: string) => more.find((r) => r.event === e);
    expect(more.map((r) => r.event).sort()).toEqual([
      "amendment_restored",
      "amendment_started",
      "completed",
    ]);
    expect(byEvent("completed")).toMatchObject({
      data: { status: "rejected", restored: true, amendment: { revision: 2 } },
    });
    expect(byEvent("amendment_restored")).toMatchObject({
      data: { amendment: { revision: 2, how: "rejected" } },
      request: { id: b.id },
    });
    await workflow.update({ enabled: false });
  }, 60_000);

  it("checks the setting when the process is saved", async () => {
    const base = {
      title: "Bad",
      collectionName: "orders",
      titleField: "code",
      steps: [{ id: "f", title: "F", agreement: "any", reviewerIds: [idOf(w.users.fin1)] }],
    };
    const items = await call(root, "saveProcess", {
      values: { ...base, mode: "items", itemsField: "lines", amendment: {} },
    });
    expect(items.error?.code).toBe("INVALID_PROCESS");
    const notMany = await call(root, "saveProcess", {
      values: { ...base, mode: "record", amendment: { linesField: "manager" } },
    });
    expect(notMany.error?.code).toBe("INVALID_PROCESS");
    const notNumber = await call(root, "saveProcess", {
      values: { ...base, mode: "record", amendment: { revisionField: "code" } },
    });
    expect(notNumber.error?.code).toBe("INVALID_PROCESS");
  });
});

async function approvedVersion(requestId: number): Promise<number> {
  const page = await call(await amender(), "get", { requestId });
  return (page.data as Summary).version;
}
