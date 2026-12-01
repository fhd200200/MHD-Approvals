import { expect, test, type Browser } from "@playwright/test";
import { ADMIN, call, callError, choose, docShot, login, PASSWORD, signIn } from "./helpers";

/**
 * A step whose reviewers decide in turn ("In order, one after another"): set up in the
 * process editor with the users reordered, then each reviewer sees the request only
 * when their turn comes. Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

let adminToken = "";
const users: Record<string, number> = {};
let processId = 0;
let requestId = 0;

const ui = (title: string) => ({ title, type: "string", "x-component": "Input" });

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("roles:create", {
    name: "e2e_seq",
    title: "Sequence",
    strategy: { actions: ["view"] },
  });
  for (const u of ["seq_first", "seq_second", "seq_third"]) {
    users[u] = (
      await admin<{ id: number }>("users:create", {
        username: u,
        nickname: u,
        password: PASSWORD,
        roles: ["e2e_seq"],
      })
    ).id;
  }
  await admin("collections:create", {
    name: "e2e_seq_docs",
    title: "Sequence docs",
    fields: [{ name: "code", type: "string", interface: "input", uiSchema: ui("Code") }],
  });
});

test("an administrator sets up a step whose reviewers decide in turn", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page.getByTestId("mhd-add-process").click();
  const drawer = page.locator(".ant-drawer").last();

  await drawer.getByLabel("Title", { exact: true }).fill("In turn");
  await choose(drawer, page, "Collection", "Sequence docs (e2e_seq_docs)");
  await choose(drawer, page, "Title field", "Code (code)");
  await drawer.getByRole("button", { name: "Next" }).click();
  await drawer.getByRole("button", { name: "Next" }).click();

  const step = drawer.locator(".ant-card").filter({ has: page.getByLabel("Step title") });
  await step.getByLabel("Step title").fill("Review");
  await step.getByText("In order, one after another", { exact: true }).click();
  // Chosen second, third, first; then the first moves to the top twice.
  for (const u of ["seq_second", "seq_third", "seq_first"]) {
    await choose(step, page, "Users", u);
  }
  const order = step.getByTestId("mhd-step-reviewer-order");
  await expect(order.locator("li")).toHaveText([/^seq_second/, /^seq_third/, /^seq_first/]);
  for (let i = 0; i < 2; i++) {
    await order
      .locator("li", { hasText: "seq_first" })
      .getByRole("button", { name: "Move up" })
      .click();
  }
  await expect(order.locator("li")).toHaveText([/^seq_first/, /^seq_second/, /^seq_third/]);
  await docShot(page, "process-sequence");
  await drawer.getByRole("button", { name: "Next" }).click();
  await drawer.getByRole("button", { name: "Next" }).click();
  await expect(drawer).toContainText("In order, one after another");
  await page.getByTestId("mhd-save-process").click();
  await expect(page.locator(".ant-table-tbody")).toContainText("In turn");
});

test("the request is submitted with the turns in that order", async ({ request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const process = (
    await admin<Array<{ id: number; title: string }>>("mhdApprovals:listProcesses")
  ).find((p) => p.title === "In turn");
  if (!process) throw new Error("The process was not saved.");
  processId = process.id;
  const doc = await admin<{ id: number }>("e2e_seq_docs:create", { code: "SEQ-1" });
  requestId = (await admin<{ id: number }>("mhdApprovals:submit", { processId, sourceKey: doc.id }))
    .id;
  const view = await admin<{
    steps: Array<{ reviewers: Array<{ id: string; tier: number; task: string }> }>;
  }>("mhdApprovals:get", { requestId });
  expect(view.steps[0]?.reviewers.map((r) => [Number(r.id), r.tier, r.task])).toEqual([
    [users.seq_first, 0, "pending"],
    [users.seq_second, 1, "waiting"],
    [users.seq_third, 2, "waiting"],
  ]);
});

async function as(browser: Browser, username: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, username, PASSWORD);
  return { page, close: () => context.close() };
}

test("each reviewer acts only when their turn comes", async ({ browser, request }) => {
  // The second reviewer cannot act yet, but can follow the request.
  const second = await as(browser, "seq_second");
  await second.page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  const turn = (page: typeof second.page, n: number) => page.getByTestId(`mhd-turn-${n}`);
  await expect(turn(second.page, 1)).toHaveAttribute("data-state", "now");
  await expect(turn(second.page, 1)).toContainText("seq_first");
  await expect(turn(second.page, 2)).toHaveAttribute("data-state", "later");
  await expect(turn(second.page, 3)).toContainText("seq_third");
  await expect(second.page.getByTestId("mhd-action-approve")).toHaveCount(0);
  const secondToken = await signIn(request, "seq_second", PASSWORD);
  const pending = await call<unknown[]>(request, secondToken, "mhdApprovals:list", {
    view: "pending",
  });
  expect(pending).toHaveLength(0);
  const involved = await call<Array<{ id: number }>>(request, secondToken, "mhdApprovals:list", {
    view: "involved",
  });
  expect(involved.map((r) => r.id)).toContain(requestId);
  const { version } = await call<{ version: number }>(request, adminToken, "mhdApprovals:get", {
    requestId,
  });
  expect(
    await callError(request, secondToken, "mhdApprovals:decide", {
      requestId,
      version,
      decision: "approve",
    }),
  ).toBe("NOT_YOUR_TURN");

  // The first reviewer approves from the request page.
  const first = await as(browser, "seq_first");
  await first.page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  await first.page.getByTestId("mhd-action-approve").click();
  await first.page.getByTestId("mhd-action-confirm").click();
  await expect(turn(first.page, 1)).toHaveAttribute("data-state", "done");
  await expect(turn(first.page, 2)).toHaveAttribute("data-state", "now");
  await first.close();

  // Now it is the second reviewer's turn.
  await second.page.reload();
  await expect(second.page.getByTestId("mhd-action-approve")).toBeVisible();
  await docShot(second.page, "request-sequence");
  await second.close();
});
