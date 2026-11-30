import { createMockServer, type MockServer } from "@nocobase/test";
import type { Model } from "@nocobase/database";
import MhdApprovalsServer from "../plugin";

export const PLUGINS = [
  "field-sort",
  "users",
  "acl",
  "auth",
  "data-source-manager",
  "data-source-main",
  "error-handler",
  "system-settings",
];

export type Agent = ReturnType<MockServer["agent"]>;

export interface World {
  app: MockServer;
  users: Record<
    | "root"
    | "alice"
    | "bob"
    | "manager"
    | "fin1"
    | "fin2"
    | "outsider"
    | "admin2"
    | "auditor"
    | "carol"
    | "limited"
    | "scoped",
    Model
  >;
  as: (user: keyof World["users"], role?: string) => Promise<Agent>;
}

/**
 * Boots NocoBase with the plugin, two business collections (orders with owned
 * lines), a "staff" role that can manage them, and a "blind" role that cannot
 * view orders at all.
 */
export async function createWorld(options: { plugins?: string[] } = {}): Promise<World> {
  const app = await createMockServer({
    acl: true,
    plugins: [
      ...PLUGINS,
      ...(options.plugins ?? []),
      [MhdApprovalsServer, { name: "mhd-approvals" }],
    ],
  });
  const collections = app.db.getRepository("collections");
  await collections.create({
    values: {
      name: "orders",
      createdBy: true,
      fields: [
        { name: "code", type: "string", interface: "input" },
        { name: "total", type: "double", interface: "number" },
        { name: "secretToken", type: "string", interface: "input" },
        {
          name: "manager",
          type: "belongsTo",
          target: "users",
          foreignKey: "managerId",
          interface: "m2o",
        },
      ],
    },
    context: {},
  });
  await collections.create({
    values: {
      name: "orderLines",
      fields: [
        { name: "name", type: "string", interface: "input" },
        { name: "qty", type: "integer", interface: "integer" },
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
  await app.db.getRepository("collections.fields", "orders").create({
    values: {
      name: "lines",
      type: "hasMany",
      target: "orderLines",
      foreignKey: "orderId",
      sourceKey: "id",
      interface: "o2m",
    },
    context: {},
  });

  const roles = app.db.getRepository("roles");
  await roles.create({
    values: {
      name: "staff",
      title: "Staff",
      strategy: { actions: ["view", "create", "update", "destroy"] },
    },
  });
  await roles.create({ values: { name: "blind", title: "Blind", strategy: { actions: [] } } });
  // Delegated process administrator: configure snippet only.
  await roles.create({
    values: {
      name: "approvalAdmin",
      title: "Approval admin",
      strategy: { actions: ["view"] },
      snippets: ["pm.mhd-approvals.configure"],
    },
  });
  // Can list every request, nothing else.
  await roles.create({
    values: {
      name: "auditor",
      title: "Auditor",
      strategy: { actions: ["view"] },
      snippets: ["pm.mhd-approvals.listAll"],
    },
  });
  // Can only view and edit the records they created.
  await roles.create({
    values: {
      name: "own",
      title: "Own",
      strategy: { actions: ["view:own", "create", "update:own"] },
    },
  });

  // Can list every request, but sees only `code` on orders and nothing of order lines.
  await roles.create({
    values: {
      name: "limited",
      title: "Limited",
      strategy: { actions: ["view"] },
      snippets: ["pm.mhd-approvals.listAll"],
    },
  });
  // Has listAll, but may only view the records they created.
  await roles.create({
    values: {
      name: "scopedAuditor",
      title: "Scoped auditor",
      strategy: { actions: ["view:own", "create"] },
      snippets: ["pm.mhd-approvals.listAll"],
    },
  });
  const rootAgent = await app.agent().login(1, "root");
  for (const values of [
    {
      name: "orders",
      usingActionsConfig: true,
      actions: [{ name: "view", fields: ["id", "code"] }],
    },
    { name: "orderLines", usingActionsConfig: true, actions: [] },
  ]) {
    const res = await rootAgent
      .resource("roles.dataSourceResources", "limited")
      .create({ values: { ...values, dataSourceKey: "main" } });
    if (res.status !== 200) throw new Error(`role resource failed: ${JSON.stringify(res.body)}`);
  }

  const userRepo = app.db.getRepository("users");
  const root = (await userRepo.findOne({ filterByTk: 1 })) as Model;
  const make = async (username: string, roleNames: string[]) =>
    (await userRepo.create({
      values: { username, nickname: username, roles: roleNames },
    })) as Model;
  const users = {
    root,
    alice: await make("alice", ["staff"]),
    bob: await make("bob", ["staff"]),
    manager: await make("manager", ["staff"]),
    fin1: await make("fin1", ["staff"]),
    fin2: await make("fin2", ["staff"]),
    outsider: await make("outsider", ["blind"]),
    admin2: await make("admin2", ["approvalAdmin"]),
    auditor: await make("auditor", ["auditor"]),
    carol: await make("carol", ["own"]),
    limited: await make("limited", ["limited"]),
    scoped: await make("scoped", ["scopedAuditor"]),
  };
  const defaultRole: Partial<Record<keyof typeof users, string>> = {
    root: "root",
    outsider: "blind",
    admin2: "approvalAdmin",
    auditor: "auditor",
    carol: "own",
    limited: "limited",
    scoped: "scopedAuditor",
  };
  const as = async (user: keyof typeof users, role?: string) =>
    app.agent().login(users[user], role ?? defaultRole[user] ?? "staff");
  return { app, users, as };
}

export const idOf = (m: Model) => String(m.get("id"));

/** Calls a plugin action and returns `{ status, data, error }`. */
export async function call(agent: Agent, action: string, values: unknown = {}) {
  const res = await agent.resource("mhdApprovals")[action]!({ values });
  const body = res.body as {
    data?: unknown;
    meta?: { count: number; page: number; pageSize: number; totalPage: number };
    errors?: Array<{ message: string; code?: string }>;
  };
  return { status: res.status, data: body.data as never, meta: body.meta, error: body.errors?.[0] };
}

export async function createOrder(
  agent: Agent,
  values: {
    code: string;
    total: number;
    managerId?: number;
    lines?: Array<{ name: string; qty: number }>;
  },
) {
  const { lines = [], ...order } = values;
  const res = await agent.resource("orders").create({ values: order });
  if (res.status !== 200) throw new Error(`create order failed: ${JSON.stringify(res.body)}`);
  const created = res.body.data as { id: number };
  const lineIds: number[] = [];
  for (const line of lines) {
    const r = await agent
      .resource("orderLines")
      .create({ values: { ...line, orderId: created.id } });
    if (r.status !== 200) throw new Error(`create line failed: ${JSON.stringify(r.body)}`);
    lineIds.push((r.body.data as { id: number }).id);
  }
  return { id: created.id, lines: lineIds.map((id) => ({ id })) };
}
