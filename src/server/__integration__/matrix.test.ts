import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createWorld, idOf, type World } from "./helpers";

/**
 * Reviewers from an approval matrix, laid out like a real one: per project and
 * document type, a user and their NocoBase role, an "active" flag and an order.
 */
let w: World;
let projectA: number;
let projectB: number;
let projectC: number;
let processId: number;

const matrix = {
  collectionName: "approvalMatrix",
  userField: "user",
  roleField: "role",
  typeField: "approvalType",
  typeValue: "LPO",
  matches: [{ matrixField: "project", recordField: "project" }],
  activeField: "isActive",
  orderField: "approvalOrder",
};

const steps = [
  { id: "pm", title: "Project manager", agreement: "all", matrixRoles: ["projectManager"] },
  {
    id: "cm",
    title: "Cost manager",
    agreement: "all",
    matrixRoles: ["costManager"],
    whenEmpty: "skip",
  },
  { id: "ce", title: "Cost engineer", agreement: "all", matrixRoles: ["costEngineer"] },
];

beforeAll(async () => {
  w = await createWorld();
  const db = w.app.db;
  const collections = db.getRepository("collections");
  await collections.create({
    values: {
      name: "projects",
      fields: [{ name: "name", type: "string", interface: "input" }],
    },
    context: {},
  });
  await db.getRepository("collections.fields", "orders").create({
    values: {
      name: "project",
      type: "belongsTo",
      target: "projects",
      foreignKey: "projectId",
      interface: "m2o",
    },
    context: {},
  });
  await collections.create({
    values: {
      name: "approvalMatrix",
      fields: [
        { name: "approvalType", type: "string", interface: "select" },
        { name: "approvalOrder", type: "integer", interface: "integer" },
        { name: "stage", type: "string", interface: "input" },
        { name: "participation", type: "string", interface: "select" },
        { name: "isActive", type: "boolean", interface: "checkbox" },
        {
          name: "project",
          type: "belongsTo",
          target: "projects",
          foreignKey: "projectId",
          interface: "m2o",
        },
        {
          name: "user",
          type: "belongsTo",
          target: "users",
          foreignKey: "userId",
          interface: "m2o",
        },
        {
          name: "role",
          type: "belongsTo",
          target: "roles",
          foreignKey: "roleName",
          targetKey: "name",
          interface: "m2o",
        },
      ],
    },
    context: {},
  });
  for (const name of ["projectManager", "costManager", "costEngineer"]) {
    await db.getRepository("roles").create({ values: { name, title: name } });
  }
  const projects = db.getRepository("projects");
  projectA = (await projects.create({ values: { name: "Tower A" } })).get("id") as number;
  projectB = (await projects.create({ values: { name: "Villa B" } })).get("id") as number;
  projectC = (await projects.create({ values: { name: "Empty C" } })).get("id") as number;

  const id = (u: keyof World["users"]) => w.users[u].get("id") as number;
  const row = (
    projectId: number,
    user: keyof World["users"],
    roleName: string,
    extra: Record<string, unknown> = {},
  ) => ({
    projectId,
    userId: id(user),
    roleName,
    approvalType: "LPO",
    approvalOrder: 1,
    isActive: true,
    ...extra,
  });
  await db.getRepository("approvalMatrix").createMany({
    records: [
      row(projectA, "manager", "projectManager"),
      row(projectA, "fin1", "costManager"),
      // Two cost engineers: the matrix's order, not the insertion order, comes first.
      row(projectA, "fin2", "costEngineer", { approvalOrder: 2 }),
      row(projectA, "bob", "costEngineer", { approvalOrder: 1 }),
      // Inactive, and another document type: never used.
      row(projectA, "carol", "costEngineer", { isActive: false }),
      row(projectA, "alice", "projectManager", { approvalType: "SUB" }),
      // Project B has no cost manager.
      row(projectB, "manager", "projectManager"),
      row(projectB, "fin2", "costEngineer"),
    ],
  });

  const root = await w.as("root");
  const saved = await call(root, "saveProcess", {
    values: {
      title: "LPO",
      collectionName: "orders",
      mode: "record",
      titleField: "code",
      steps,
      matrix,
      lockAfterApproval: false,
    },
  });
  expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  processId = (saved.data as { id: number }).id;
});

afterAll(async () => {
  await w?.app.destroy();
});

async function submit(projectId: number | null) {
  const alice = await w.as("alice");
  const order = await alice.resource("orders").create({
    values: { code: `PO-${Math.random()}`, total: 1, projectId },
  });
  return call(alice, "submit", { processId, sourceKey: (order.body.data as { id: number }).id });
}

async function stepsOf(requestId: number) {
  const view = (await call(await w.as("root"), "get", { requestId })).data as {
    steps: Array<{ id: string; reviewers: Array<{ id: string }> }>;
  };
  return view.steps.map((s) => [s.id, s.reviewers.map((r) => r.id)]);
}

describe("approval matrix", () => {
  it("finds the reviewers of the record's project, by role, type, activity and order", async () => {
    const res = await submit(projectA);
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await stepsOf((res.data as { id: number }).id)).toEqual([
      ["pm", [idOf(w.users.manager)]],
      ["cm", [idOf(w.users.fin1)]],
      ["ce", [idOf(w.users.bob), idOf(w.users.fin2)]],
    ]);
  });

  it("skips a step set to be skipped when the project has nobody for it", async () => {
    const res = await submit(projectB);
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await stepsOf((res.data as { id: number }).id)).toEqual([
      ["pm", [idOf(w.users.manager)]],
      ["ce", [idOf(w.users.fin2)]],
    ]);
  });

  it("refuses the submission when a required step finds nobody", async () => {
    for (const projectId of [projectC, null]) {
      const res = await submit(projectId);
      expect(res.status).toBe(422);
      expect(res.error?.code).toBe("NO_REVIEWERS");
      expect(res.error?.message).toMatch(/approval matrix/);
    }
  });

  it("in a sequence step, takes the turns from the matrix's order", async () => {
    const db = w.app.db;
    const projectD = (
      await db.getRepository("projects").create({ values: { name: "Mall D" } })
    ).get("id") as number;
    const id = (u: keyof World["users"]) => w.users[u].get("id") as number;
    const row = (
      user: keyof World["users"],
      roleName: string,
      approvalOrder: number | null,
      stage: string | null,
    ) => ({
      projectId: projectD,
      stage,
      userId: id(user),
      roleName,
      approvalType: "SEQ",
      approvalOrder,
      isActive: true,
    });
    await db.getRepository("approvalMatrix").createMany({
      records: [
        // Rows without an order come last; equal orders share a turn.
        row("carol", "costEngineer", null, null),
        row("fin2", "costEngineer", 3, "b-review"),
        row("manager", "projectManager", 1, "c-final"),
        row("fin1", "costManager", 3, "a-start"),
      ],
    });
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: {
        title: "LPO in turn",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [
          {
            id: "seq",
            title: "In turn",
            agreement: "sequence",
            matrixRoles: ["projectManager", "costManager", "costEngineer"],
          },
        ],
        matrix: { ...matrix, typeValue: "SEQ" },
        lockAfterApproval: false,
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const alice = await w.as("alice");
    const order = await alice.resource("orders").create({
      values: { code: "PO-seq", total: 1, projectId: projectD },
    });
    const res = await call(alice, "submit", {
      processId: (saved.data as { id: number }).id,
      sourceKey: (order.body.data as { id: number }).id,
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const requestId = (res.data as { id: number }).id;

    type View = {
      version: number;
      steps: Array<{ reviewers: Array<{ id: string; tier: number; task: string | null }> }>;
    };
    const view = async () => (await call(root, "get", { requestId })).data as View;
    const turns = (v: View) => v.steps[0]!.reviewers.map((r) => [r.id, r.tier, r.task]);
    expect(turns(await view())).toEqual([
      [idOf(w.users.manager), 0, "pending"],
      [idOf(w.users.fin2), 1, "waiting"],
      [idOf(w.users.fin1), 1, "waiting"],
      [idOf(w.users.carol), 2, "waiting"],
    ]);

    // A later turn sees the request among those involving them, not among those waiting.
    const fin1 = await w.as("fin1");
    const ids = async (view: string) =>
      ((await call(fin1, "list", { view })).data as Array<{ id: number }>).map((r) => r.id);
    expect(await ids("pending")).not.toContain(requestId);
    expect(await ids("involved")).toContain(requestId);
    const early = await call(fin1, "decide", {
      requestId,
      version: (await view()).version,
      decision: "approve",
    });
    expect(early.status).toBe(409);
    expect(early.error?.code).toBe("NOT_YOUR_TURN");

    const manager = await w.as("manager");
    const first = await call(manager, "decide", {
      requestId,
      version: (await view()).version,
      decision: "approve",
    });
    expect(first.status, JSON.stringify(first.error)).toBe(200);
    expect(turns(await view())).toEqual([
      [idOf(w.users.manager), 0, "done"],
      [idOf(w.users.fin2), 1, "pending"],
      [idOf(w.users.fin1), 1, "pending"],
      [idOf(w.users.carol), 2, "waiting"],
    ]);
    expect(await ids("pending")).toContain(requestId);

    // A text order field orders the turns by its text.
    const byStage = await call(root, "saveProcess", {
      values: {
        title: "LPO by stage",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [
          {
            id: "seq",
            title: "In turn",
            agreement: "sequence",
            matrixRoles: ["projectManager", "costManager", "costEngineer"],
          },
        ],
        matrix: { ...matrix, typeValue: "SEQ", orderField: "stage" },
        lockAfterApproval: false,
      },
    });
    expect(byStage.status, JSON.stringify(byStage.error)).toBe(200);
    const other = await alice.resource("orders").create({
      values: { code: "PO-stage", total: 1, projectId: projectD },
    });
    const staged = await call(alice, "submit", {
      processId: (byStage.data as { id: number }).id,
      sourceKey: (other.body.data as { id: number }).id,
    });
    expect(staged.status, JSON.stringify(staged.error)).toBe(200);
    const stagedView = (await call(root, "get", { requestId: (staged.data as { id: number }).id }))
      .data as View;
    expect(stagedView.steps[0]!.reviewers.map((r) => [r.id, r.tier])).toEqual([
      [idOf(w.users.fin1), 0],
      [idOf(w.users.fin2), 1],
      [idOf(w.users.manager), 2],
      [idOf(w.users.carol), 3],
    ]);
  });

  it("takes the initiators from the matrix: any of them may submit, nobody else", async () => {
    const db = w.app.db;
    const projectE = (
      await db.getRepository("projects").create({ values: { name: "Port E" } })
    ).get("id") as number;
    const id = (u: keyof World["users"]) => w.users[u].get("id") as number;
    const row = (
      user: keyof World["users"],
      roleName: string,
      participation: string | null,
      projectId = projectE,
    ) => ({
      projectId,
      userId: id(user),
      roleName,
      approvalType: "INI",
      approvalOrder: 1,
      isActive: true,
      participation,
    });
    await db.getRepository("approvalMatrix").createMany({
      records: [
        // Two initiators (e.g. two store keepers). Alice also holds the reviewing role:
        // an initiator row never reviews.
        row("alice", "projectManager", "Initiator"),
        row("bob", "costEngineer", "Initiator"),
        row("manager", "projectManager", "Approver"),
        // An empty participation is an approver too.
        row("fin2", "projectManager", null),
        // Project A has approvers but no initiator.
        row("manager", "projectManager", "Approver", projectA),
      ],
    });
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: {
        title: "Initiators from the matrix",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        // Fixed initiators no longer apply once the matrix lists them.
        initiators: { userIds: [id("fin1")], roleNames: [] },
        steps: [{ id: "pm", title: "PM", agreement: "all", matrixRoles: ["projectManager"] }],
        matrix: {
          ...matrix,
          typeValue: "INI",
          participationField: "participation",
          initiatorValue: "Initiator",
        },
        lockAfterApproval: false,
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const processId = (saved.data as { id: number }).id;

    const order = async (projectId: number) =>
      (
        (
          await (await w.as("root")).resource("orders").create({
            values: { code: `PO-ini-${Math.random()}`, total: 1, projectId },
          })
        ).body.data as { id: number }
      ).id;
    const eligible = async (user: keyof World["users"], sourceKey: number) => {
      const res = await call(await w.as(user), "eligibility", {
        collectionName: "orders",
        sourceKey,
      });
      const p = (
        res.data as { processes: Array<{ id: number; canSubmit: boolean; reason: string | null }> }
      ).processes.find((x) => x.id === processId);
      return [p?.canSubmit, p?.reason];
    };

    const first = await order(projectE);
    expect(await eligible("alice", first)).toEqual([true, null]);
    expect(await eligible("bob", first)).toEqual([true, null]);
    expect(await eligible("fin1", first)).toEqual([false, "NOT_ELIGIBLE"]);

    const refused = await call(await w.as("fin1"), "submit", { processId, sourceKey: first });
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("NOT_ELIGIBLE");
    expect(refused.error?.message).toMatch(/not an initiator/);

    const byAlice = await call(await w.as("alice"), "submit", { processId, sourceKey: first });
    expect(byAlice.status, JSON.stringify(byAlice.error)).toBe(200);
    expect(await stepsOf((byAlice.data as { id: number }).id)).toEqual([
      ["pm", [idOf(w.users.manager), idOf(w.users.fin2)]],
    ]);
    // Returned, then the initiator's row is deactivated: no resubmission is offered.
    const aliceRequest = byAlice.data as { id: number; version: number };
    const returned = await call(await w.as("manager"), "return", {
      requestId: aliceRequest.id,
      version: aliceRequest.version,
      comment: "Fix it",
    });
    expect(returned.status, JSON.stringify(returned.error)).toBe(200);
    const canResubmit = async () =>
      (
        (await call(await w.as("alice"), "get", { requestId: aliceRequest.id })).data as {
          permissions: { canResubmit: boolean };
        }
      ).permissions.canResubmit;
    expect(await canResubmit()).toBe(true);
    await db.getRepository("approvalMatrix").update({
      filter: { userId: id("alice"), participation: "Initiator", projectId: projectE },
      values: { isActive: false },
    });
    expect(await canResubmit()).toBe(false);
    await db.getRepository("approvalMatrix").update({
      filter: { userId: id("alice"), participation: "Initiator", projectId: projectE },
      values: { isActive: true },
    });

    const byBob = await call(await w.as("bob"), "submit", {
      processId,
      sourceKey: await order(projectE),
    });
    expect(byBob.status, JSON.stringify(byBob.error)).toBe(200);

    // A project without an initiator row cannot be submitted by anyone.
    const orphan = await order(projectA);
    expect(await eligible("alice", orphan)).toEqual([false, "NOT_ELIGIBLE"]);
    const none = await call(await w.as("alice"), "submit", { processId, sourceKey: orphan });
    expect(none.status).toBe(403);
    expect(none.error?.message).toMatch(/no initiator for this record/);

    // Settings: both or neither, and the field must exist.
    const save = (m: Record<string, unknown>) =>
      call(root, "saveProcess", {
        values: {
          title: "Bad",
          collectionName: "orders",
          mode: "record",
          titleField: "code",
          steps: [{ id: "pm", title: "PM", agreement: "all", matrixRoles: ["projectManager"] }],
          matrix: { ...matrix, ...m },
        },
      });
    expect((await save({ participationField: "participation" })).status).toBe(400);
    expect((await save({ participationField: "nope", initiatorValue: "x" })).status).toBe(422);
  });

  it("refuses rather than decide on a partial matrix", async () => {
    const managerId = w.users.manager.get("id") as number;
    await w.app.db.getRepository("approvalMatrix").createMany({
      records: Array.from({ length: 1001 }, () => ({
        projectId: projectA,
        userId: managerId,
        roleName: "projectManager",
        approvalType: "BULK",
        approvalOrder: 1,
        isActive: true,
      })),
    });
    const root = await w.as("root");
    const saved = await call(root, "saveProcess", {
      values: {
        title: "Bulk",
        collectionName: "orders",
        mode: "record",
        titleField: "code",
        steps: [steps[0]],
        matrix: { ...matrix, typeValue: "BULK" },
        lockAfterApproval: false,
      },
    });
    const alice = await w.as("alice");
    const order = await alice.resource("orders").create({
      values: { code: "PO-bulk", total: 1, projectId: projectA },
    });
    const res = await call(alice, "submit", {
      processId: (saved.data as { id: number }).id,
      sourceKey: (order.body.data as { id: number }).id,
    });
    expect(res.status).toBe(422);
    expect(res.error?.message).toMatch(/More than 1000 rows/);
  });

  it("validates the matrix settings", async () => {
    const root = await w.as("root");
    const save = (values: Record<string, unknown>) =>
      call(root, "saveProcess", {
        values: {
          title: "Bad",
          collectionName: "orders",
          mode: "record",
          titleField: "code",
          steps,
          ...values,
        },
      });
    expect((await save({})).status).toBe(400); // roles without a matrix
    // Fields that do not fit are refused with the metadata check (422).
    expect((await save({ matrix: { ...matrix, userField: "project" } })).status).toBe(422);
    expect((await save({ matrix: { ...matrix, activeField: "approvalType" } })).status).toBe(422);
    expect(
      (
        await save({
          matrix: { ...matrix, matches: [{ matrixField: "project", recordField: "nope" }] },
        })
      ).status,
    ).toBe(422);
    expect((await save({ matrix: { ...matrix, typeValue: undefined } })).status).toBe(400);
  });
});
