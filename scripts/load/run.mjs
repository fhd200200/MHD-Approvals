#!/usr/bin/env node
// Load tests for the approvals plugin, through the HTTP API.
//
//   node scripts/load/run.mjs setup      users, collections and processes (once)
//   node scripts/load/run.mjs writes     writes to a plain and to an approval collection
//   node scripts/load/run.mjs submit     concurrent submissions, and double submissions
//   node scripts/load/run.mjs decide     concurrent decisions, and double clicks
//   node scripts/load/run.mjs heavy      1000 items, 100 reviewers, 1000 matrix rows
//   node scripts/load/run.mjs reads      list, search and statuses on the data so far
//
// Environment: LOAD_URL (default http://127.0.0.1:13000), LOAD_ADMIN,
// LOAD_ADMIN_PASSWORD, LOAD_CONCURRENCY (default 30), LOAD_STATE (state file).
// It creates users, collections and records: use a test server, never production.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN, PASSWORD, call, must, print, run, signIn, summary } from "./lib.mjs";

const C = Number(process.env.LOAD_CONCURRENCY ?? 30);
const STATE = process.env.LOAD_STATE ?? join(tmpdir(), "mhd-load-state.json");
const USERS = 100;
const MANAGERS = 10; // the last 10 users review

const admin = await signIn(ADMIN.account, ADMIN.password);
const A = (action, body) => must(admin, action, body);
const load = () => JSON.parse(readFileSync(STATE, "utf8"));
const save = (state) => writeFileSync(STATE, JSON.stringify(state));
const tokens = new Map();
const as = async (username) => {
  if (!tokens.has(username)) tokens.set(username, await signIn(username));
  return tokens.get(username);
};
const username = (i) => `lt_u${i + 1}`;

async function setup() {
  await A("roles:create", {
    name: "lt_staff",
    title: "Load staff",
    strategy: { actions: ["view", "create", "update", "destroy"] },
  });
  const users = [];
  for (let i = 0; i < USERS; i++) {
    const u = await A("users:create", {
      username: username(i),
      nickname: `Load user ${i + 1}`,
      password: PASSWORD,
      roles: ["lt_staff"],
    });
    users.push(u.id);
  }
  const input = (name) => ({ name, type: "string", interface: "input" });
  await A("collections:create", { name: "lt_plain", fields: [input("name"), input("note")] });
  await A("collections:create", {
    name: "lt_orders",
    fields: [
      input("code"),
      input("site"),
      { name: "total", type: "double", interface: "number" },
      {
        name: "manager",
        type: "belongsTo",
        target: "users",
        foreignKey: "managerId",
        interface: "m2o",
      },
    ],
  });
  await A("collections:create", {
    name: "lt_lines",
    fields: [input("name"), { name: "qty", type: "integer", interface: "integer" }],
  });
  await must(admin, "collections/lt_orders/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "lt_lines",
    foreignKey: "orderId",
    interface: "o2m",
  });
  await A("collections:create", {
    name: "lt_matrix",
    fields: [
      input("site"),
      input("participation"),
      { name: "approval_order", type: "integer", interface: "integer" },
      { name: "user", type: "belongsTo", target: "users", foreignKey: "userId", interface: "m2o" },
    ],
  });
  const process = (values) => A("mhdApprovals:saveProcess", { values });
  const base = { collectionName: "lt_orders", titleField: "code", lockAfterApproval: false };
  const record = await process({
    ...base,
    title: "Load record",
    mode: "record",
    numberFormat: "LT-{seq:6}",
    steps: [{ id: "m", title: "Manager", agreement: "all", reviewerField: "manager" }],
  });
  const items = await process({
    ...base,
    title: "Load items",
    mode: "items",
    itemsField: "lines",
    steps: [{ id: "m", title: "Manager", agreement: "all", reviewerField: "manager" }],
  });
  const crowd = await process({
    ...base,
    title: "Load 100 reviewers",
    mode: "record",
    steps: [{ id: "all", title: "Everyone", agreement: "all", reviewerIds: users.map(String) }],
  });
  const matrix = await process({
    ...base,
    title: "Load matrix",
    mode: "record",
    steps: [{ id: "m", title: "Matrix", agreement: "sequence", fromMatrix: true }],
    matrix: {
      collectionName: "lt_matrix",
      userField: "user",
      matches: [{ matrixField: "site", recordField: "site" }],
      orderField: "approval_order",
      participationField: "participation",
      initiatorValue: "Initiator",
    },
  });
  save({
    users,
    processes: { record: record.id, items: items.id, crowd: crowd.id, matrix: matrix.id },
  });
  console.log(`setup done: ${USERS} users, 4 processes; state in ${STATE}`);
}

/** Writes through NocoBase, on a collection without a process and on one with. */
async function writes() {
  const { users } = load();
  for (const collection of ["lt_plain", "lt_orders"]) {
    const ids = [];
    print(
      await run(`create ${collection}`, 600, C, async (i) => {
        const r = await call(await as(username(i % USERS)), `${collection}:create`, {
          name: `n${i}`,
          code: `W-${i}`,
          total: i,
          managerId: users[USERS - 1],
        });
        if (r.ok) ids.push(r.data.id);
        return r;
      }),
    );
    print(
      await run(`update ${collection}`, ids.length, C, async (i) =>
        call(await as(username(i % USERS)), `${collection}:update?filterByTk=${ids[i]}`, {
          note: `u${i}`,
          total: i + 1,
        }),
      ),
    );
  }
}

/** Orders managed by the last 10 users, created by the others. */
async function makeOrders(count, prefix, extra = () => ({})) {
  const { users } = load();
  const orders = [];
  await run("create orders", count, C, async (i) => {
    const r = await call(await as(username(i % (USERS - MANAGERS))), "lt_orders:create", {
      code: `${prefix}-${i}`,
      total: i,
      managerId: users[USERS - MANAGERS + (i % MANAGERS)],
      ...extra(i),
    });
    if (r.ok)
      orders.push({ id: r.data.id, initiator: i % (USERS - MANAGERS), manager: i % MANAGERS });
    return r;
  });
  return orders;
}

async function submit() {
  const state = load();
  const orders = await makeOrders(300, "S");
  const requests = [];
  print(
    await run("submit (record, one step)", orders.length, C, async (i) => {
      const o = orders[i];
      const r = await call(await as(username(o.initiator)), "mhdApprovals:submit", {
        processId: state.processes.record,
        sourceKey: o.id,
      });
      if (r.ok) requests.push({ id: r.data.id, manager: o.manager });
      return r;
    }),
  );
  // The same record submitted twice at once: exactly one must pass.
  const twice = await makeOrders(50, "D");
  const started = performance.now();
  const results = await Promise.all(
    twice.flatMap((o) =>
      [0, 1].map(async () =>
        call(await as(username(o.initiator)), "mhdApprovals:submit", {
          processId: state.processes.record,
          sourceKey: o.id,
        }),
      ),
    ),
  );
  const s = summary(
    "double submit (50 records x 2 at once)",
    results,
    performance.now() - started,
    100,
  );
  print(s);
  console.log(
    `  -> accepted ${s.requests - s.failed} of ${twice.length} records (expected ${twice.length})`,
  );
  for (let i = 0; i < results.length; i += 2) {
    if (results[i].ok && results[i + 1].ok)
      console.log(`  !! record ${twice[i / 2].id} accepted twice`);
  }
  state.submitted = requests;
  save(state);
}

async function decide() {
  const state = load();
  const requests = state.submitted ?? [];
  const half = Math.floor(requests.length / 2);
  print(
    await run("approve (whole record)", half, C, async (i) => {
      const r = requests[i];
      return call(await as(username(USERS - MANAGERS + r.manager)), "mhdApprovals:decide", {
        requestId: r.id,
        version: 1,
        decision: "approve",
      });
    }),
  );
  // Double click: the same decision sent twice at once; one passes, one is STALE_REQUEST.
  const rest = requests.slice(half, half + 50);
  const started = performance.now();
  const results = await Promise.all(
    rest.flatMap((r) =>
      [0, 1].map(async () =>
        call(await as(username(USERS - MANAGERS + r.manager)), "mhdApprovals:decide", {
          requestId: r.id,
          version: 1,
          decision: "approve",
        }),
      ),
    ),
  );
  const s = summary(
    "double click approve (50 x 2 at once)",
    results,
    performance.now() - started,
    100,
  );
  print(s);
  console.log(`  -> passed ${s.requests - s.failed} of ${rest.length} (expected ${rest.length})`);
}

async function heavy() {
  const state = load();
  const { users } = state;
  const time = async (label, fn) => {
    const r = await fn();
    print(summary(label, [r], r.ms));
    return r;
  };
  // A request with 1000 line items.
  const order = await A("lt_orders:create", {
    code: "H-1000",
    total: 1,
    managerId: users[USERS - 1],
    lines: Array.from({ length: 1000 }, (_, i) => ({ name: `line ${i}`, qty: i })),
  });
  const initiator = await as(username(0));
  const big = await time("submit 1000 items", () =>
    call(initiator, "mhdApprovals:submit", {
      processId: state.processes.items,
      sourceKey: order.id,
    }),
  );
  const manager = await as(username(USERS - 1));
  const view = await time("get 1000 items", () =>
    call(manager, "mhdApprovals:get", { requestId: big.data.id }),
  );
  await time("approve 1000 items at once", () =>
    call(manager, "mhdApprovals:decide", {
      requestId: big.data.id,
      version: view.data.version,
      decision: "approve",
      itemKeys: view.data.items.map((i) => i.key),
    }),
  );
  // A step with 100 reviewers.
  const crowdOrder = await A("lt_orders:create", { code: "H-100", total: 1 });
  const crowd = await time("submit 100 reviewers", () =>
    call(initiator, "mhdApprovals:submit", {
      processId: state.processes.crowd,
      sourceKey: crowdOrder.id,
    }),
  );
  await time("get 100 reviewers", () =>
    call(manager, "mhdApprovals:get", { requestId: crowd.data.id }),
  );
  let version = crowd.data.version;
  const decisions = [];
  for (let i = 0; i < USERS; i++) {
    const r = await call(await as(username(i)), "mhdApprovals:decide", {
      requestId: crowd.data.id,
      version,
      decision: "approve",
    });
    decisions.push(r);
    if (r.ok) version = r.data.version;
  }
  print(
    summary(
      "100 approvals in turn (one request)",
      decisions,
      decisions.reduce((a, r) => a + r.ms, 0),
    ),
  );
  // An approval matrix with 1000 rows for one site.
  await A("lt_matrix:create", { site: "BIG", participation: "Initiator", userId: users[0] });
  for (let start = 0; start < 999; start += 100) {
    await Promise.all(
      Array.from({ length: Math.min(100, 999 - start) }, (_, k) =>
        A("lt_matrix:create", {
          site: "BIG",
          participation: "Approver",
          approval_order: start + k + 1,
          userId: users[(start + k) % USERS],
        }),
      ),
    );
  }
  const matrixOrder = await A("lt_orders:create", { code: "H-M", total: 1, site: "BIG" });
  const m = await time("submit with 1000 matrix rows", () =>
    call(initiator, "mhdApprovals:submit", {
      processId: state.processes.matrix,
      sourceKey: matrixOrder.id,
    }),
  );
  if (m.ok) {
    await time("get 100 matrix turns", () =>
      call(manager, "mhdApprovals:get", { requestId: m.data.id }),
    );
  }
}

async function reads() {
  const manager = await as(username(USERS - 1));
  const list = (token, values) => call(token, "mhdApprovals:list", { pageSize: 20, ...values });
  const count = await list(admin, { view: "all" });
  console.log(`requests in the database: ${count.meta?.count}`);
  print(await run("list all (admin), page 1", 100, C, async () => list(admin, { view: "all" })));
  print(
    await run("list all (admin), page 50", 50, C, async () =>
      list(admin, { view: "all", page: 50 }),
    ),
  );
  print(
    await run("list pending (a manager)", 100, C, async () => list(manager, { view: "pending" })),
  );
  print(
    await run("list involved (a manager)", 100, C, async () => list(manager, { view: "involved" })),
  );
  print(
    await run("list mine (an initiator)", 100, C, async () =>
      list(await as(username(0)), { view: "mine" }),
    ),
  );
  print(
    await run("search all (admin)", 100, C, async () =>
      list(admin, { view: "all", search: "s-1" }),
    ),
  );
  const keys = (await must(admin, "lt_orders:list", { pageSize: 200 })) ?? [];
  const sourceKeys = keys.map((o) => o.id);
  print(
    await run("statuses (200 records)", 100, C, async () =>
      call(manager, "mhdApprovals:statuses", { collectionName: "lt_orders", sourceKeys }),
    ),
  );
  print(
    await run("eligibility (one record)", 100, C, async (i) =>
      call(await as(username(i % (USERS - MANAGERS))), "mhdApprovals:eligibility", {
        collectionName: "lt_orders",
        sourceKey: sourceKeys[i % sourceKeys.length],
      }),
    ),
  );
}

const phases = { setup, writes, submit, decide, heavy, reads };
const phase = phases[process.argv[2]];
if (!phase) {
  console.error(`usage: node scripts/load/run.mjs ${Object.keys(phases).join("|")}`);
  process.exit(1);
}
await phase();
