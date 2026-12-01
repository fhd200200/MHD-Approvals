import { expect, test, type Locator, type Page } from "@playwright/test";
import { addFrom, ADMIN, call, login, signIn, toggleEditor } from "./helpers";

/**
 * The Workflow integration (the "Approval event" trigger and the "Submit for approval"
 * node in the workflow canvas) and a request page designed in the UI editor. Runs on
 * its own data, after the main story.
 */
test.describe.configure({ mode: "serial" });

let adminToken = "";
let processId = 0;
let requestId = 0;
let workflowId = 0;

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("collections:create", {
    name: "e2e_suppliers",
    title: "Suppliers",
    fields: [
      {
        name: "name",
        type: "string",
        interface: "input",
        uiSchema: { title: "Name", type: "string", "x-component": "Input" },
      },
      {
        name: "phone",
        type: "string",
        interface: "input",
        uiSchema: { title: "Phone", type: "string", "x-component": "Input" },
      },
    ],
  });
  const supplier = await admin<{ id: number }>("e2e_suppliers:create", {
    name: "Horizon Waterproofing",
    phone: "0100",
  });
  const me = await admin<{ id: number }>("auth:check");
  const process = await admin<{ id: number }>("mhdApprovals:saveProcess", {
    values: {
      title: "Supplier approval",
      collectionName: "e2e_suppliers",
      mode: "record",
      titleField: "name",
      initiators: { userIds: [me.id] },
      steps: [{ id: "s1", title: "Admin", agreement: "all", reviewerIds: [me.id] }],
      customPage: true,
    },
  });
  processId = process.id;
  requestId = (
    await admin<{ id: number }>("mhdApprovals:submit", { processId, sourceKey: supplier.id })
  ).id;
  workflowId = (
    await admin<{ id: number }>("workflows:create", {
      title: "On supplier approval",
      type: "mhd-approval-event",
      sync: false,
      config: {},
    })
  ).id;
});

/** The form item labelled `label` in `scope`. */
const formItem = (scope: Locator, label: string) =>
  scope.locator(".ant-form-item", {
    has: scope.page().locator("label", { hasText: new RegExp(`^${label}$`) }),
  });

/** Picks a variable in the workflow variable picker of a form item. */
async function pickVariable(page: Page, item: Locator, path: Array<string | RegExp>) {
  await item.locator("button[aria-label=variable-button]").click();
  for (const step of path) {
    await page
      .locator(".ant-cascader-menu:visible .ant-cascader-menu-item", { hasText: step })
      .last()
      .click();
  }
  // Choosing a variable closes the menu. Wait until it is gone: while it fades out, the
  // next picker's lookup could match its items and click one that is disappearing.
  await expect(page.locator(".ant-cascader-dropdown:visible")).toHaveCount(0);
}

test("the workflow canvas configures the approval trigger and node", async ({ page, request }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto(`/admin/settings/workflow/workflows/${workflowId}`);

  // Trigger: the approval processes and events to listen to.
  await page.getByText("Approval event", { exact: true }).first().click();
  let drawer = page.locator(".ant-drawer:visible").last();
  await formItem(drawer, "Approval processes").locator(".ant-select-selector").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", {
      hasText: "Supplier approval",
    })
    .click();
  // Close the (multiple) select: with several processes its list covers the next field.
  await drawer.locator(".ant-drawer-title").click();
  await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
  await formItem(drawer, "Events").locator(".ant-select-selector").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Completed" })
    .click();
  await drawer.locator(".ant-drawer-title").click();
  await drawer.getByRole("button", { name: "Submit" }).click();
  await expect(drawer).toBeHidden();

  // Node: added empty, then configured with the trigger's variables.
  await page.locator("button:has(.anticon-plus)").first().click();
  await page.getByText("Submit for approval", { exact: true }).first().click();
  const tag = page.locator(".ant-tag", { hasText: "Submit for approval" }).first();
  await expect(tag).toBeVisible();
  await tag.click();
  drawer = page.locator(".ant-drawer:visible").last();
  await formItem(drawer, "Approval process").locator(".ant-select-selector").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", {
      hasText: "Supplier approval",
    })
    .click();
  await pickVariable(page, formItem(drawer, "Record ID"), [
    "Trigger variables",
    /^Request$/,
    /^Record ID$/,
  ]);
  await pickVariable(page, formItem(drawer, "Submitted by \\(user ID\\)"), [
    "Trigger variables",
    /^Request$/,
    /^Submitted by/,
  ]);
  await drawer.getByRole("button", { name: "Submit" }).click();
  await expect(drawer).toBeHidden();

  const workflow = await call<{
    config: { processIds: number[]; events: string[] };
    nodes: Array<{ type: string; config: Record<string, unknown> }>;
  }>(request, adminToken, `workflows:get?filterByTk=${workflowId}&appends[]=nodes`);
  expect(workflow.config).toMatchObject({ processIds: [processId], events: ["completed"] });
  expect(workflow.nodes).toHaveLength(1);
  expect(workflow.nodes[0]).toMatchObject({
    type: "mhd-approval-submit",
    config: {
      processId,
      sourceKey: "{{$context.request.sourceKey}}",
      initiatorId: "{{$context.request.initiatorId}}",
    },
  });
});

test("an administrator designs the request page of a process", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  const designed = page.getByTestId("mhd-designed-page");
  await expect(designed.getByText("Details", { exact: true })).toBeVisible();

  await toggleEditor(page);
  const addBlock = page.getByRole("button", { name: "Add block" }).first();
  await addBlock.hover();
  await page.getByRole("menuitem", { name: "Details" }).last().hover();
  await page
    .getByRole("menuitem", { name: /Current record/ })
    .last()
    .click();
  await page.mouse.move(5, 880);
  await addFrom(page, addBlock, "Approval actions");
  const fields = page.getByText("Fields", { exact: true }).first();
  await fields.hover();
  for (const field of ["Name", "Phone"]) {
    await page.getByRole("menuitem", { name: field }).last().click();
  }
  await page.mouse.move(5, 880);
  await toggleEditor(page);

  // Saved: shown to everyone after a reload, with the record's values and the actions.
  await page.reload();
  await expect(designed.getByText("Horizon Waterproofing")).toBeVisible();
  await expect(designed.getByText("0100")).toBeVisible();
  await expect(designed.getByRole("button", { name: "Approve" })).toBeVisible();

  // The view's back arrow goes back.
  await page.goto("/admin");
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  await designed.locator("button[aria-label=back-button]").click();
  await expect(page).toHaveURL(/\/admin\/?$/);
});
