import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  addFrom,
  ADMIN,
  call,
  callError,
  choose,
  docShot,
  login,
  PASSWORD,
  selectRow,
  signIn,
  toggleEditor,
} from "./helpers";

/**
 * The whole approval story on a fresh NocoBase, in order: an administrator sets up a
 * line-item process and the pages, a requester submits a purchase order, the manager
 * approves two lines and rejects one, finance approves the rest (partially approved,
 * record still locked), a second order is returned and resubmitted in Arabic, and an
 * outsider cannot open the request.
 */
test.describe.configure({ mode: "serial" });

const USERS = {
  requester: { username: "e2e_requester", nickname: "Requester" },
  manager: { username: "e2e_manager", nickname: "Manager" },
  finance: { username: "e2e_finance", nickname: "Finance" },
  outsider: { username: "e2e_outsider", nickname: "Outsider" },
} as const;

let adminToken = "";
let ordersUrl = "";
let approvalsUrl = "";
const orderIds: Record<string, number> = {};

async function asUser(browser: Browser, who: keyof typeof USERS, lang = "en-US") {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, USERS[who].username, PASSWORD, lang);
  return { page, close: () => context.close() };
}

/** Creates a "Modern page (v2)" menu item and opens it, in the UI editor. */
async function createPage(page: Page, title: string) {
  await page.getByText("Add menu item").hover();
  await page.getByText("Modern page (v2)").click();
  await page.locator(".ant-modal input[type=text], input[type=text]").first().fill(title);
  await page.getByRole("button", { name: "Save" }).last().click();
  await page.locator("header").getByText(title, { exact: true }).click();
  await page.waitForURL(/\/admin\/[a-z0-9]+$/);
  await expect(page.getByRole("button", { name: "Add block" }).first()).toBeVisible();
  return page.url();
}

/** The row of the orders table showing `code`. */
const orderRow = (page: Page, code: string) =>
  page.locator(".ant-table-tbody tr", { hasText: code }).first();

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);

  await request.post("/api/systemSettings:update?filterByTk=1", {
    headers: { Authorization: `Bearer ${adminToken}` },
    data: { enabledLanguages: ["en-US", "ar-EG"] },
  });
  // Staff may view and edit records and see new menus, but not configure the UI.
  await admin("roles:create", {
    name: "e2e_staff",
    title: "Staff",
    allowNewMenu: true,
    strategy: { actions: ["view", "create", "update", "destroy"] },
  });
  for (const u of Object.values(USERS)) {
    await admin("users:create", { ...u, password: PASSWORD, roles: ["e2e_staff"] });
  }

  await admin("collections:create", {
    name: "order_lines",
    title: "Order lines",
    fields: [
      {
        name: "name",
        type: "string",
        interface: "input",
        uiSchema: { title: "Name", type: "string", "x-component": "Input" },
      },
      {
        name: "qty",
        type: "integer",
        interface: "integer",
        uiSchema: { title: "Qty", type: "number", "x-component": "InputNumber" },
      },
    ],
  });
  await admin("collections:create", {
    name: "orders",
    title: "Orders",
    fields: [
      {
        name: "code",
        type: "string",
        interface: "input",
        uiSchema: { title: "Code", type: "string", "x-component": "Input" },
      },
      {
        name: "total",
        type: "double",
        interface: "number",
        uiSchema: { title: "Total", type: "number", "x-component": "InputNumber" },
      },
    ],
  });
  await admin("collections/orders/fields:create", {
    name: "lines",
    type: "hasMany",
    interface: "o2m",
    target: "order_lines",
    foreignKey: "orderId",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
  const po100 = await admin<{ id: number }>("orders:create", {
    code: "PO-100",
    total: 5000,
    lines: [
      { name: "Laptop", qty: 2 },
      { name: "Monitor", qty: 2 },
      { name: "Gaming chair", qty: 1 },
    ],
  });
  const po200 = await admin<{ id: number }>("orders:create", {
    code: "PO-200",
    total: 200,
    lines: [{ name: "Paper", qty: 10 }],
  });
  orderIds["PO-100"] = po100.id;
  orderIds["PO-200"] = po200.id;
});

test("an administrator sets up a two-step line-item process", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page.getByTestId("mhd-add-process").click();
  const drawer = page.locator(".ant-drawer").last();

  // Source
  await drawer.getByLabel("Title", { exact: true }).fill("Purchase orders");
  await choose(drawer, page, "Collection", "Orders (orders)");
  await drawer.getByText("Line items", { exact: true }).click();
  await choose(drawer, page, "Items field", "Lines (lines)");
  await choose(drawer, page, "Title field", "Code (code)");
  await docShot(page, "process-source");
  await drawer.getByRole("button", { name: "Next" }).click();

  // Initiators (anyone who can view the record) and steps, on one page.
  await expect(drawer.getByTestId("mhd-initiators-card")).toContainText(
    "Leave both empty to let anyone who can view the record submit it.",
  );
  // Steps: the manager, then finance for orders of 1000 or more.
  const steps = drawer.locator(".ant-card").filter({ has: page.getByLabel("Step title") });
  await steps.nth(0).getByLabel("Step title").fill("Manager");
  await choose(steps.nth(0), page, "Users", "Manager");
  await drawer.getByRole("button", { name: "Add step" }).click();
  const finance = steps.nth(1);
  await finance.getByLabel("Step title").fill("Finance");
  await choose(finance, page, "Users", "Finance");
  await finance.getByRole("button", { name: "Add condition" }).click();
  const antSelect = (id: string) => page.locator(".ant-select", { has: page.locator(`#${id}`) });
  await antSelect("steps_1_conditions_0_field").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Total (total)" })
    .click();
  await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
  await antSelect("steps_1_conditions_0_operator").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "at least" })
    .click();
  await finance.getByPlaceholder("Value").fill("1000");
  await docShot(page, "process-steps");
  await drawer.getByRole("button", { name: "Next" }).click();

  // Notifications and options (a fresh NocoBase has no channel: say so), then review and save.
  await expect(drawer.getByTestId("mhd-no-channel-warning")).toContainText(
    "Create a channel in Settings > Notification manager",
  );
  await drawer.getByRole("button", { name: "Next" }).click();
  await docShot(page, "process-review");
  await page.getByTestId("mhd-save-process").click();
  await expect(page.locator(".ant-table-tbody")).toContainText("Purchase orders");
  await docShot(page, "processes");
});

test("an administrator adds the approval blocks and actions to pages", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await toggleEditor(page);

  ordersUrl = await createPage(page, "Orders");
  await page.getByRole("button", { name: "Add block" }).first().hover();
  await page.waitForTimeout(1500); // the menu fills in asynchronously
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.waitForTimeout(1500);
  await page.getByRole("menuitem", { name: "Orders", exact: true }).last().click();
  await page.mouse.move(5, 880);
  const fields = page.getByRole("button", { name: "Fields" }).first();
  for (const f of ["Code", "Total", "Approval status"]) await addFrom(page, fields, f);

  // Row actions: Submit for approval and View.
  for (const a of ["Submit for approval", "View"]) {
    await page.locator("th", { hasText: "Actions" }).first().hover();
    await addFrom(page, page.locator("span[aria-label=plus]").last(), a);
  }

  // The record popup: approval actions, timeline, and the lines with bulk decisions.
  await orderRow(page, "PO-100").getByRole("button", { name: "View" }).click();
  const popup = page.locator(".ant-drawer").last();
  for (const b of ["Approval actions", "Approval timeline"]) {
    await addFrom(page, popup.getByRole("button", { name: "Add block" }).last(), b);
  }
  await popup.getByRole("button", { name: "Add block" }).last().hover();
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.getByText("Associated records", { exact: true }).hover();
  await page.getByRole("menuitem", { name: /Lines/ }).last().click();
  await page.mouse.move(5, 880);
  const linesFields = popup.getByRole("button", { name: "Fields" }).last();
  for (const f of ["Name", "Qty"]) await addFrom(page, linesFields, f);
  for (const a of ["Approve selected", "Reject selected"]) {
    await addFrom(page, popup.getByRole("button", { name: "Actions" }).last(), a);
  }
  await expect(popup.getByRole("button", { name: "Approve selected" })).toBeVisible();
  await page.mouse.click(50, 700); // the dimmed area left of the drawer closes it
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  // A page listing the requests.
  approvalsUrl = await createPage(page, "Approvals");
  await page.waitForTimeout(1500);
  await addFrom(page, page.getByRole("button", { name: "Add block" }).first(), "Approval requests");
  await expect(page.getByTestId("mhd-requests-list")).toBeVisible();

  // The design is saved: it is all there after a reload.
  await page.goto(ordersUrl);
  await expect(page.getByRole("columnheader", { name: "Approval status" })).toBeVisible();
  await expect(
    orderRow(page, "PO-100").getByRole("button", { name: "Submit for approval" }),
  ).toBeVisible();
});

test("the requester submits an order, which locks it", async ({ browser, request }) => {
  const { page, close } = await asUser(browser, "requester");
  await page.goto(ordersUrl);
  await orderRow(page, "PO-100").getByRole("button", { name: "Submit for approval" }).click();
  const dialog = page.getByTestId("mhd-submit-dialog");
  await expect(dialog.getByRole("radio", { name: "Purchase orders" })).toBeChecked();
  await page.getByTestId("mhd-submit-comment").fill("New laptops for the team");
  await docShot(page, "submit-dialog");
  await page.getByTestId("mhd-submit-confirm").click();
  await expect(orderRow(page, "PO-100").getByTestId("mhd-status-tag")).toHaveText("In review");
  await docShot(page, "orders-in-review");
  await close();

  const token = await signIn(request, USERS.requester.username, PASSWORD);
  expect(
    await callError(request, token, `orders:update?filterByTk=${orderIds["PO-100"]}`, { total: 1 }),
  ).toBe("RECORD_LOCKED");
});

test("the manager approves two lines and rejects one", async ({ browser }) => {
  const { page, close } = await asUser(browser, "manager");
  await page.goto(ordersUrl);
  await orderRow(page, "PO-100").getByRole("button", { name: "View" }).click();
  const popup = page.locator(".ant-drawer").last();
  await expect(popup.getByTestId("mhd-review-status").first()).toHaveText("In review");

  const lines = popup.locator(".ant-table").last();
  const row = (name: string) => lines.locator("tbody tr", { hasText: name }).first();
  await selectRow(row("Laptop"));
  await selectRow(row("Monitor"));
  await popup.getByRole("button", { name: "Approve selected" }).click();
  await expect(page.getByTestId("mhd-bulk-dialog")).toContainText("Items: 2");
  await page.getByTestId("mhd-bulk-confirm").click();
  await expect(popup.getByTestId("mhd-timeline").first()).toContainText(
    "Items approved at Manager: 2",
  );

  await selectRow(row("Gaming chair"));
  await popup.getByRole("button", { name: "Reject selected" }).click();
  await expect(page.getByTestId("mhd-bulk-confirm")).toBeDisabled();
  await page.getByTestId("mhd-bulk-comment").fill("Not in the budget");
  await page.getByTestId("mhd-bulk-confirm").click();

  // The order of 5000 moves on to finance with the two approved lines.
  await expect(popup.getByTestId("mhd-review-actions").first()).toContainText("Finance");
  await expect(popup.getByTestId("mhd-timeline").first()).toContainText("Not in the budget");
  await docShot(page, "review-popup");
  await close();
});

test("finance approves from the list; the order is partially approved and stays locked", async ({
  browser,
  request,
}) => {
  const { page, close } = await asUser(browser, "finance");
  await page.goto(approvalsUrl);
  const list = page.getByTestId("mhd-requests-list");
  await expect(list).toContainText("PO-100");
  await docShot(page, "requests-list");
  const row = list.locator("tbody tr", { hasText: "PO-100" });
  await expect(row).toContainText(/#\d+/);
  const number = ((await row.locator("td").first().textContent()) ?? "").trim();
  await row.click();
  await page.waitForURL(/\/admin\/mhd-approvals\/requests\/\d+$/);
  // The request's number: in the list, the page title and the request's details.
  expect(page.url().endsWith(`/requests/${number.slice(1)}`)).toBe(true);
  await expect(page.locator("h3")).toContainText(number);
  await expect(page.getByTestId("mhd-request-number")).toHaveText(number);

  const requestPage = page.getByTestId("mhd-request-page");
  await expect(requestPage).toContainText("Gaming chair");
  await page.getByTestId("mhd-action-approve").click();
  await expect(page.locator(".ant-modal")).toContainText("Items: 2");
  await page.getByTestId("mhd-action-confirm").click();
  await expect(page.getByTestId("mhd-review-status")).toHaveText("Partially approved");
  await docShot(page, "request-page");
  await close();

  const token = await signIn(request, USERS.requester.username, PASSWORD);
  expect(
    await callError(request, token, `orders:update?filterByTk=${orderIds["PO-100"]}`, { total: 1 }),
  ).toBe("RECORD_LOCKED");
});

test("a returned order is resubmitted by its requester, in Arabic", async ({
  browser,
  request,
}) => {
  const requesterToken = await signIn(request, USERS.requester.username, PASSWORD);
  const processes = await call<Array<{ id: number; collectionName: string }>>(
    request,
    adminToken,
    "mhdApprovals:listProcesses",
  );
  // Other spec files make processes too: this test's is the one on "orders".
  const submitted = await call<{ id: number }>(request, requesterToken, "mhdApprovals:submit", {
    processId: processes.find((p) => p.collectionName === "orders")?.id,
    sourceKey: orderIds["PO-200"],
  });

  // The manager returns it from the request page (the link in notifications).
  const manager = await asUser(browser, "manager");
  await manager.page.goto(`/admin/mhd-approvals/requests/${submitted.id}`);
  await manager.page.getByTestId("mhd-action-return").click();
  await expect(manager.page.getByTestId("mhd-action-confirm")).toBeDisabled();
  await manager.page.getByTestId("mhd-action-comment").fill("Please add the supplier");
  await manager.page.getByTestId("mhd-action-confirm").click();
  await expect(manager.page.getByTestId("mhd-review-status")).toHaveText("Returned");
  await manager.close();

  // The requester submits it again, in Arabic with a right-to-left layout.
  const { page, close } = await asUser(browser, "requester", "ar-EG");
  await page.goto(ordersUrl);
  await orderRow(page, "PO-200").locator("button", { hasText: "إرسال للاعتماد" }).click();
  const dialog = page.getByTestId("mhd-submit-dialog");
  await expect(dialog).toContainText("معاد للتعديل");
  await expect(page.locator("[dir=rtl]", { has: dialog })).toHaveCount(1);
  await docShot(page, "resubmit-arabic");
  await page.getByTestId("mhd-submit-confirm").click();
  await expect(orderRow(page, "PO-200").getByTestId("mhd-status-tag")).toHaveText("قيد المراجعة");
  await close();

  const latest = await call<{ latest: { id: number; status: string } }>(
    request,
    requesterToken,
    "mhdApprovals:eligibility",
    { collectionName: "orders", sourceKey: orderIds["PO-200"] },
  );
  expect(latest.latest.status).toBe("in_review");
  const detail = await call<{ events: Array<{ type: string }> }>(
    request,
    requesterToken,
    "mhdApprovals:get",
    { requestId: latest.latest.id },
  );
  expect(detail.events.map((e) => e.type)).toContain("resubmitted");
});

test("someone outside the request cannot open it", async ({ browser, request }) => {
  const token = await signIn(request, USERS.requester.username, PASSWORD);
  const { latest } = await call<{ latest: { id: number } }>(
    request,
    token,
    "mhdApprovals:eligibility",
    { collectionName: "orders", sourceKey: orderIds["PO-100"] },
  );
  const { page, close } = await asUser(browser, "outsider");
  await page.goto(`/admin/mhd-approvals/requests/${latest.id}`);
  await expect(page.locator(".ant-empty-description")).toHaveText(
    "This request does not exist, or you cannot view it.",
  );
  await close();
});
