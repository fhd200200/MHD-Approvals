import { expect, test, type Browser } from "@playwright/test";
import { ADMIN, call, docShot, login, PASSWORD, selectRow, signIn, toggleEditor } from "./helpers";

/**
 * The request page of a line-item process: the built-in page (field titles, choice
 * labels, no system fields, the items' own columns), then the page designed from the
 * default layout, which a reviewer without UI-editor rights sees. Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

const REVIEWER = { username: "e2e_page_reviewer", nickname: "Page reviewer" };
let adminToken = "";
let processId = 0;
let requestId = 0;
let processValues: Record<string, unknown> = {};

const ui = (title: string, component = "Input") => ({
  title,
  type: "string",
  "x-component": component,
});

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);

  await admin("roles:create", {
    name: "e2e_page_viewer",
    title: "Page viewer",
    strategy: { actions: ["view"] },
  });
  const reviewer = await admin<{ id: number }>("users:create", {
    ...REVIEWER,
    password: PASSWORD,
    roles: ["e2e_page_viewer"],
  });

  await admin("collections:create", {
    name: "e2e_sub_contacts",
    title: "Contacts",
    fields: [
      { name: "contact_name", type: "string", interface: "input", uiSchema: ui("Contact name") },
      { name: "phone", type: "string", interface: "phone", uiSchema: ui("Phone") },
      { name: "email", type: "string", interface: "email", uiSchema: ui("Email") },
    ],
  });
  await admin("collections:create", {
    name: "e2e_subcontractors",
    title: "Subcontractors",
    fields: [
      {
        name: "subcontractor_code",
        type: "string",
        interface: "input",
        uiSchema: ui("Subcontractor code"),
      },
      {
        name: "trades",
        type: "array",
        interface: "multipleSelect",
        defaultValue: [],
        uiSchema: {
          title: "Trades",
          type: "array",
          "x-component": "Select",
          "x-component-props": { mode: "multiple" },
          enum: [
            { value: "civil", label: "Civil works" },
            { value: "other", label: "Other" },
          ],
        },
      },
      {
        name: "licensed",
        type: "boolean",
        interface: "checkbox",
        uiSchema: { title: "Licensed", type: "boolean", "x-component": "Checkbox" },
      },
    ],
  });
  await admin("collections/e2e_subcontractors/fields:create", {
    name: "contacts",
    type: "hasMany",
    interface: "o2m",
    target: "e2e_sub_contacts",
    foreignKey: "subcontractorId",
    uiSchema: { title: "Contacts", "x-component": "AssociationField" },
  });
  const sub = await admin<{ id: number }>("e2e_subcontractors:create", {
    subcontractor_code: "SUB-7",
    trades: ["civil", "other"],
    licensed: true,
    contacts: [
      { contact_name: "Mona", phone: "0101", email: "mona@example.com" },
      { contact_name: "Omar", phone: "0102", email: "omar@example.com" },
    ],
  });

  processValues = {
    title: "Subcontractor approval",
    collectionName: "e2e_subcontractors",
    mode: "items",
    itemsField: "contacts",
    titleField: "subcontractor_code",
    initiators: { userIds: [], roleNames: [] },
    steps: [{ id: "s1", title: "Review", agreement: "all", reviewerIds: [String(reviewer.id)] }],
  };
  processId = (await admin<{ id: number }>("mhdApprovals:saveProcess", { values: processValues }))
    .id;
  requestId = (await admin<{ id: number }>("mhdApprovals:submit", { processId, sourceKey: sub.id }))
    .id;
});

async function asReviewer(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, REVIEWER.username, PASSWORD);
  return { page, close: () => context.close() };
}

test("the built-in page shows field titles and readable values, without system fields", async ({
  browser,
}) => {
  const { page, close } = await asReviewer(browser);
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  const root = page.getByTestId("mhd-request-page");
  const values = root.locator(".ant-card", { hasText: "Submitted values" });
  await expect(values.getByText("Subcontractor code", { exact: true })).toBeVisible();
  await expect(values.getByText("Civil works, Other", { exact: true })).toBeVisible();
  await expect(values.getByText("Yes", { exact: true })).toBeVisible();
  for (const raw of ["subcontractor_code", "createdAt", "updatedAt", "createdById", '["civil"']) {
    await expect(root.getByText(raw)).toHaveCount(0);
  }

  const items = root.locator(".ant-card", { hasText: "Line items" });
  const headers = items.locator("thead th");
  await expect(headers).toHaveText(["Contact name", "Phone", "Email", "Status"]);
  await expect(items.getByText("mona@example.com")).toBeVisible();
  await docShot(page, "request-page-built-in");
  await close();
});

test("an administrator starts the designed page from the default layout", async ({
  page,
  request,
}) => {
  await call(request, adminToken, "mhdApprovals:saveProcess", {
    id: processId,
    values: { ...processValues, customPage: true },
  });
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  await expect(page.getByTestId("mhd-designed-page")).toBeVisible();
  // Not offered outside the UI editor.
  await expect(page.getByTestId("mhd-default-page-offer")).toHaveCount(0);

  await toggleEditor(page);
  const offer = page.getByTestId("mhd-default-page-offer");
  await expect(offer).toBeVisible();
  await offer.getByRole("button", { name: "Create the default page" }).click();
  await expect(offer).toBeHidden();
  const designed = page.getByTestId("mhd-designed-page");
  await expect(designed.getByText("SUB-7")).toBeVisible();
  await expect(designed.getByText("mona@example.com")).toBeVisible();
  await toggleEditor(page);
});

test("a reviewer without UI-editor rights sees the designed page and decides from it", async ({
  browser,
}) => {
  const { page, close } = await asReviewer(browser);
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  const designed = page.getByTestId("mhd-designed-page");
  // Details of the record, with field titles.
  await expect(designed.getByText("Subcontractor code", { exact: true })).toBeVisible();
  await expect(designed.getByText("SUB-7")).toBeVisible();
  await expect(designed.getByText("Civil works")).toBeVisible();
  // Line items with their own columns and their status, and the bulk actions.
  const table = designed.locator(".ant-table").first();
  await expect(table.getByText("Contact name")).toBeVisible();
  await expect(table.getByText("omar@example.com")).toBeVisible();
  await expect(table.getByText("Item status")).toBeVisible();
  await expect(table.getByTestId("mhd-item-status-tag")).toHaveText(["Pending", "Pending"]);
  await expect(designed.getByRole("button", { name: "Approve selected" })).toBeVisible();
  // The approval blocks.
  await expect(designed.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await expect(designed.getByText("Submitted", { exact: true }).first()).toBeVisible();
  await docShot(page, "request-page-designed-default");

  // Reject one item from the table: its status changes, the other stays pending.
  await selectRow(table.locator(".ant-table-tbody tr", { hasText: "Omar" }));
  await designed.getByRole("button", { name: "Reject selected" }).click();
  await page.getByTestId("mhd-bulk-comment").fill("No licence copy");
  await page.getByTestId("mhd-bulk-confirm").click();
  await expect(table.getByTestId("mhd-item-status-tag")).toHaveText(["Pending", "Rejected"]);

  await designed.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.locator(".ant-modal:visible").last();
  await dialog
    .getByRole("button", { name: /Approve/ })
    .last()
    .click();
  await expect(designed.getByText("Partially approved", { exact: true }).first()).toBeVisible();
  // The remaining item is approved; the rejected one stays rejected.
  await expect(table.getByTestId("mhd-item-status-tag")).toHaveText(["Approved", "Rejected"]);
  await close();
});

test("a reviewer who submits their own request is notified in the app", async ({ request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("notificationChannels:create", {
    name: "e2e_inbox",
    title: "Approvals inbox",
    notificationType: "in-app-message",
    options: {},
  });
  const me = await admin<{ id: number }>("auth:check");
  const process = await admin<{ id: number }>("mhdApprovals:saveProcess", {
    values: {
      title: "Self review",
      collectionName: "e2e_subcontractors",
      mode: "record",
      titleField: "subcontractor_code",
      initiators: { userIds: [], roleNames: [] },
      steps: [{ id: "s1", title: "Me", agreement: "all", reviewerIds: [String(me.id)] }],
      notificationChannel: "e2e_inbox",
    },
  });
  const sub = await admin<{ id: number }>("e2e_subcontractors:create", {
    subcontractor_code: "SUB-8",
  });
  const submitted = await admin<{ id: number }>("mhdApprovals:submit", {
    processId: process.id,
    sourceKey: sub.id,
  });
  const title = `Your approval is needed: Self review #${submitted.id}`;
  await expect
    .poll(
      async () => {
        const res = await request.get("/api/myInAppMessages:list", {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        const body = (await res.json()) as { data?: { messages?: Array<{ title: string }> } };
        return (body.data?.messages ?? []).map((m) => m.title);
      },
      { timeout: 45_000 },
    )
    .toContain(title);
});
