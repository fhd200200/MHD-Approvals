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
