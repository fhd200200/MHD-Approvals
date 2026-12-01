import { expect, test, type Page } from "@playwright/test";
import { addFrom, ADMIN, call, docShot, login, signIn, toggleEditor } from "./helpers";

/**
 * Request numbers from a process's format, and the "Approval requests" block: search,
 * the block's settings in the UI editor (tabs, bulk decisions), and approving several
 * requests at once. Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

let adminToken = "";
let processId = 0;
const ids: number[] = [];
const PAGE = "Request list";

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("collections:create", {
    name: "e2e_lpos",
    title: "Local purchase orders",
    fields: [
      {
        name: "code",
        type: "string",
        interface: "input",
        uiSchema: { title: "Code", type: "string", "x-component": "Input" },
      },
    ],
  });
  const me = await admin<{ id: number }>("auth:check");
  processId = (
    await admin<{ id: number }>("mhdApprovals:saveProcess", {
      values: {
        title: "Local purchase order",
        collectionName: "e2e_lpos",
        mode: "record",
        titleField: "code",
        initiators: { userIds: [], roleNames: [] },
        steps: [{ id: "s1", title: "Admin", agreement: "all", reviewerIds: [String(me.id)] }],
        numberFormat: "LPO-{seq:5}",
      },
    })
  ).id;
  for (const code of ["Cement", "Steel", "Paint"]) {
    const record = await admin<{ id: number }>("e2e_lpos:create", { code });
    ids.push(
      (await admin<{ id: number }>("mhdApprovals:submit", { processId, sourceKey: record.id })).id,
    );
  }
});

/** The visible "Approval requests" block (other pages stay mounted, hidden). */
const list = (page: Page) => page.locator("[data-testid=mhd-requests-list]:visible").first();
const search = (page: Page) => list(page).getByPlaceholder("Request no., title or submitted by");

test("requests are numbered from the process's format", async ({ request }) => {
  const numbers = await Promise.all(
    ids.map(
      async (requestId) =>
        (await call<{ number: string }>(request, adminToken, "mhdApprovals:get", { requestId }))
          .number,
    ),
  );
  expect(numbers).toEqual(["LPO-00001", "LPO-00002", "LPO-00003"]);
});

test("the process editor previews the number format", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page
    .locator(".ant-table-tbody tr", { hasText: "Local purchase order" })
    .getByText("Edit", { exact: true })
    .click();
  const drawer = page.locator(".ant-drawer").last();
  for (let i = 0; i < 3; i++) await drawer.getByRole("button", { name: "Next" }).click();
  const format = drawer.getByTestId("mhd-number-format");
  await expect(format).toHaveValue("LPO-{seq:5}");
  await expect(drawer.getByTestId("mhd-number-preview")).toContainText("LPO-00001");
  await format.fill("PR-{YYYY}-{seq:4}");
  await expect(drawer.getByTestId("mhd-number-preview")).toContainText(
    `PR-${new Date().getFullYear()}-0001`,
  );
  await format.fill("PR-{DD}-{seq}");
  await expect(drawer).toContainText("Unknown token");
});

test("an administrator adds the list, searches it and changes its settings", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await toggleEditor(page);
  await page.getByText("Add menu item").hover();
  await page.getByText("Modern page (v2)").click();
  await page.locator(".ant-modal input[type=text], input[type=text]").first().fill(PAGE);
  await page.getByRole("button", { name: "Save" }).last().click();
  await page.locator("header").getByText(PAGE, { exact: true }).click();
  await page.waitForURL(/\/admin\/[a-z0-9]+$/);
  await page.waitForTimeout(1500);
  await addFrom(page, page.getByRole("button", { name: "Add block" }).first(), "Approval requests");

  // Numbers are shown and searchable.
  const rows = list(page).locator(".ant-table-tbody tr.ant-table-row");
  await expect(rows.filter({ hasText: "LPO-00003" })).toHaveCount(1);
  await search(page).fill("lpo-00002");
  await search(page).press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Steel");
  await search(page).fill("");
  await expect(rows.filter({ hasText: "LPO-" })).toHaveCount(3);

  // Settings: "Waiting for me" moves to the end (removed and added again), and bulk on.
  await list(page).hover();
  await page.locator("[aria-label=flows-settings]:visible").last().hover();
  await page.getByRole("menuitem", { name: "Tabs" }).click();
  const dialog = page.locator(".ant-modal:visible").last();
  await dialog
    .locator(".ant-select-selection-item", { hasText: "Waiting for me" })
    .locator(".ant-select-selection-item-remove")
    .click();
  await dialog.locator(".ant-select-selector").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Waiting for me" })
    .click();
  await dialog.locator(".ant-modal-title").click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await list(page).hover();
  await page.locator("[aria-label=flows-settings]:visible").last().hover();
  await page.getByRole("menuitem", { name: "Approve or reject several at once" }).click();
  await page.mouse.move(5, 880);
  await toggleEditor(page);

  // Saved: after a reload the tabs follow the new order and the first one opens.
  await page.reload();
  const tabs = list(page).locator(".ant-tabs-tab");
  await expect(tabs).toHaveText(["Submitted by me", "Involving me", "All", "Waiting for me"]);
  await expect(list(page).locator(".ant-tabs-tab-active")).toHaveText("Submitted by me");
  await docShot(page, "requests-list-search");
});

test("a reviewer approves several requests at once", async ({ page, request }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.locator("header").getByText(PAGE, { exact: true }).click();
  await list(page).locator(".ant-tabs-tab", { hasText: "Waiting for me" }).click();
  const rows = list(page).locator(".ant-table-tbody tr.ant-table-row");
  await search(page).fill("lpo");
  await search(page).press("Enter");
  await expect(rows).toHaveCount(3);
  for (const n of ["LPO-00001", "LPO-00002"]) {
    await rows
      .filter({ hasText: n })
      .locator("input.ant-checkbox-input")
      .evaluate((el) => (el as HTMLInputElement).click());
  }
  await expect(list(page).getByTestId("mhd-bulk-bar")).toContainText("2 selected");
  await list(page).getByTestId("mhd-bulk-approve").click();
  await page.getByTestId("mhd-bulk-list-comment").fill("All in budget");
  await page.locator(".ant-modal:visible").getByRole("button", { name: "Approve" }).click();
  await expect(page.locator(".ant-message")).toContainText("2 done, 0 skipped, 0 failed.");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("LPO-00003");

  const statuses = await Promise.all(
    ids.map(
      async (requestId) =>
        (await call<{ status: string }>(request, adminToken, "mhdApprovals:get", { requestId }))
          .status,
    ),
  );
  expect(statuses).toEqual(["approved", "approved", "in_review"]);
});
