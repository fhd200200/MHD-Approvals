import { expect, test } from "@playwright/test";
import { ADMIN, call, choose, docShot, login, PASSWORD, signIn } from "./helpers";

/**
 * Amending an approved record: the editor turns amendments on (lines and revision field),
 * the submitter opens the approved order for changes from the request page, changes its
 * lines, and submits; the reviewer sees the colored comparison on the amendment's request
 * and rejects it, and the order and its lines go back to the approved version. Runs on its
 * own data.
 */
test.describe.configure({ mode: "serial" });

const CHOICES = [
  "in_review",
  "approved",
  "partially_approved",
  "rejected",
  "returned",
  "withdrawn",
  "cancelled",
].map((value) => ({ value, label: value }));

let adminToken = "";
let buyerToken = "";
let processId = 0;
let orderId = 0;
let approvedId = 0;
let amendmentRequestId = 0;
const lineIds: number[] = [];

type Line = { id: number; item: string; qty: number };

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("roles:create", {
    name: "e2e_am_boss",
    title: "Order approver",
    strategy: { actions: ["view"] },
  });
  await admin("roles:create", {
    name: "e2e_am_buyer",
    title: "Buyer",
    strategy: { actions: ["view", "create", "update", "destroy"] },
    snippets: ["pm.mhd-approvals.amend"],
  });
  const boss = await admin<{ id: number }>("users:create", {
    username: "am_boss",
    nickname: "am_boss",
    password: PASSWORD,
    roles: ["e2e_am_boss"],
  });
  await admin("users:create", {
    username: "am_buyer",
    nickname: "am_buyer",
    password: PASSWORD,
    roles: ["e2e_am_buyer"],
  });
  await admin("collections:create", {
    name: "e2e_am",
    title: "Purchase orders",
    fields: [
      {
        name: "code",
        type: "string",
        interface: "input",
        uiSchema: { title: "Code", type: "string", "x-component": "Input" },
      },
      {
        name: "rev",
        type: "integer",
        interface: "integer",
        uiSchema: { title: "Revision", type: "number", "x-component": "InputNumber" },
      },
      // A status field made before amendments existed: no "in_amendment" choice.
      {
        name: "approval_status",
        type: "string",
        interface: "select",
        uiSchema: {
          title: "Approval status",
          type: "string",
          "x-component": "Select",
          enum: CHOICES,
        },
      },
    ],
  });
  await admin("collections:create", {
    name: "e2e_am_lines",
    title: "Order lines",
    fields: [
      {
        name: "item",
        type: "string",
        interface: "input",
        uiSchema: { title: "Item", type: "string", "x-component": "Input" },
      },
      {
        name: "qty",
        type: "integer",
        interface: "integer",
        uiSchema: { title: "Quantity", type: "number", "x-component": "InputNumber" },
      },
    ],
  });
  await admin("collections/e2e_am/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_am_lines",
    foreignKey: "orderId",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
  const process = await admin<{ id: number }>("mhdApprovals:saveProcess", {
    values: {
      title: "Amendable order",
      collectionName: "e2e_am",
      mode: "record",
      titleField: "code",
      statusField: "approval_status",
      numberFormat: "AM-{seq:3}",
      initiators: { userIds: [], roleNames: ["e2e_am_buyer"] },
      steps: [{ id: "boss", title: "Boss", agreement: "all", reviewerIds: [boss.id] }],
    },
  });
  processId = process.id;

  buyerToken = await signIn(request, "am_buyer", PASSWORD);
  const buyer = <T>(action: string, data?: unknown) => call<T>(request, buyerToken, action, data);
  const order = await buyer<{ id: number }>("e2e_am:create", { code: "PO-77" });
  orderId = order.id;
  for (const [item, qty] of [
    ["Pipe", 10],
    ["Valve", 2],
    ["Nut", 50],
  ] as const) {
    const line = await buyer<{ id: number }>("e2e_am_lines:create", { item, qty, orderId });
    lineIds.push(line.id);
  }
  const submitted = await buyer<{ id: number; version: number }>("mhdApprovals:submit", {
    processId,
    sourceKey: orderId,
  });
  approvedId = submitted.id;
  const bossToken = await signIn(request, "am_boss", PASSWORD);
  await call(request, bossToken, "mhdApprovals:decide", {
    requestId: approvedId,
    version: submitted.version,
    decision: "approve",
  });
});

const lines = async (request: Parameters<typeof call>[0]) =>
  (
    await call<Line[]>(
      request,
      adminToken,
      `e2e_am_lines:list?filter=${encodeURIComponent(JSON.stringify({ orderId }))}&sort=id`,
    )
  ).map((l) => [l.id, l.item, l.qty]);

test("the editor turns amendments on and adds the missing status choice", async ({
  page,
  request,
}) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page
    .locator(".ant-table-tbody tr", { hasText: "Amendable order" })
    .getByText("Edit", { exact: true })
    .click();
  const drawer = page.locator(".ant-drawer").last();
  for (let i = 0; i < 2; i++) await drawer.getByRole("button", { name: "Next" }).click();

  // Without amendments, "in_amendment" is never written: no choice is asked for.
  await expect(drawer.getByTestId("mhd-status-choices-warning")).toHaveCount(0);
  await drawer.getByTestId("mhd-amendment").click();
  const warning = drawer.getByTestId("mhd-status-choices-warning");
  await expect(warning).toContainText("in_amendment");
  await drawer.getByTestId("mhd-add-status-choices").click();
  await expect(warning).toHaveCount(0);
  await choose(drawer, page, "Lines locked with the record", "Lines");
  await choose(drawer, page, "Revision number field", "Revision");
  // Approved lines are kept by default; this order lets them go.
  const keep = drawer.getByTestId("mhd-keep-approved-lines");
  await expect(keep).toHaveAttribute("aria-checked", "true");
  await keep.click();
  // The code stays editable while the order is locked.
  const writable = drawer.getByTestId("mhd-writable-record");
  await writable.getByRole("button", { name: "Add field" }).click();
  await writable.locator(".ant-select").first().click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "(code)" })
    .first()
    .click();
  await docShot(page, "amendment-settings");
  await drawer.getByRole("button", { name: "Next" }).click();
  await expect(drawer).toContainText("Lines locked with the record");
  await page.getByTestId("mhd-save-process").click();
  await expect(drawer).toHaveCount(0);

  const saved = await call<{ amendment: unknown; linesField: string; lockExceptions: unknown }>(
    request,
    adminToken,
    "mhdApprovals:getProcess",
    { id: processId },
  );
  expect(saved.linesField).toBe("lines");
  expect(saved.amendment).toEqual({
    linesField: "lines",
    revisionField: "rev",
    keepApprovedLines: false,
  });
  expect(saved.lockExceptions).toEqual({ record: [{ field: "code" }], lines: [] });
});

test("a reviewer without the permission sees no amend button", async ({ page }) => {
  await login(page, "am_boss", PASSWORD);
  await page.goto(`/admin/mhd-approvals/requests/${approvedId}`);
  await expect(page.getByTestId("mhd-review-status")).toHaveText("Approved");
  await expect(page.getByTestId("mhd-action-amend")).toHaveCount(0);
});

test("the buyer opens the approved order for changes", async ({ page, request }) => {
  await login(page, "am_buyer", PASSWORD);
  await page.goto(`/admin/mhd-approvals/requests/${approvedId}`);
  await page.getByTestId("mhd-action-amend").click();
  await expect(page.getByTestId("mhd-amend-warning")).toBeVisible();
  const confirm = page.getByTestId("mhd-action-confirm");
  await expect(confirm).toBeDisabled();
  await page.getByTestId("mhd-action-comment").fill("Supplier raised the quantity");
  await confirm.click();

  const banner = page.getByTestId("mhd-amendment-banner");
  await expect(banner).toContainText("Under amendment (R1)");
  await expect(banner).toContainText("Supplier raised the quantity");
  await expect(page.getByTestId("mhd-action-discardAmendment")).toBeVisible();
  await expect(page.getByTestId("mhd-timeline")).toContainText("Amendment R1 requested");

  const order = await call<{ approval_status: string }>(
    request,
    adminToken,
    `e2e_am:get?filterByTk=${orderId}`,
  );
  expect(order.approval_status).toBe("in_amendment");
});

test("the buyer changes the lines and submits; the reviewer sees the comparison", async ({
  page,
  request,
}) => {
  const buyer = <T>(action: string, data?: unknown) => call<T>(request, buyerToken, action, data);
  await buyer(`e2e_am_lines:update?filterByTk=${lineIds[0]}`, { qty: 14 });
  await buyer(`e2e_am_lines:destroy?filterByTk=${lineIds[2]}`);
  await buyer("e2e_am_lines:create", { item: "Gasket", qty: 6, orderId });
  await buyer(`e2e_am:update?filterByTk=${orderId}`, { code: "PO-77A" });
  const submitted = await buyer<{ id: number }>("mhdApprovals:submit", {
    processId,
    sourceKey: orderId,
  });
  amendmentRequestId = submitted.id;

  await login(page, "am_boss", PASSWORD);
  await page.goto(`/admin/mhd-approvals/requests/${amendmentRequestId}`);
  await expect(page.getByTestId("mhd-request-number")).toHaveText(/^AM-\d{3}-R1$/);
  await expect(page.getByTestId("mhd-amendment-banner")).toContainText("Open the approved request");

  const changes = page.getByTestId("mhd-amendment-changes");
  const record = changes.getByTestId("mhd-diff-record");
  await expect(record).toContainText("PO-77");
  await expect(record.getByTestId("mhd-diff-new")).toHaveText("PO-77A");
  const rows = changes.getByTestId("mhd-diff-line");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-kind", "changed");
  await expect(rows.nth(0).getByTestId("mhd-diff-changed-cell")).toContainText("10");
  await expect(rows.nth(0).getByTestId("mhd-diff-changed-cell")).toContainText("14");
  await expect(rows.nth(1)).toHaveAttribute("data-kind", "removed");
  await expect(rows.nth(1)).toContainText("Nut");
  await expect(rows.nth(2)).toHaveAttribute("data-kind", "added");
  await expect(rows.nth(2)).toContainText("Gasket");
  await docShot(page, "amendment-comparison");
});

test("rejecting the amendment sets the order and its lines back", async ({ page, request }) => {
  await login(page, "am_boss", PASSWORD);
  await page.goto(`/admin/mhd-approvals/requests/${amendmentRequestId}`);
  await page.getByTestId("mhd-action-reject").click();
  await page.getByTestId("mhd-action-comment").fill("Keep the old quantity");
  await page.getByTestId("mhd-action-confirm").click();
  await expect(page.getByTestId("mhd-review-status")).toHaveText("Rejected");
  await expect(page.getByTestId("mhd-amendment-banner")).toContainText(
    "ended, the record was set back",
  );

  const order = await call<{ code: string; approval_status: string; rev: number | null }>(
    request,
    adminToken,
    `e2e_am:get?filterByTk=${orderId}`,
  );
  expect(order).toMatchObject({ code: "PO-77", approval_status: "approved", rev: null });
  expect(await lines(request)).toEqual([
    [lineIds[0], "Pipe", 10],
    [lineIds[1], "Valve", 2],
    [lineIds[2], "Nut", 50],
  ]);

  await page.goto(`/admin/mhd-approvals/requests/${approvedId}`);
  await expect(page.getByTestId("mhd-timeline")).toContainText(
    "Amendment R1 rejected: the record was set back to this version",
  );
  await expect(page.getByTestId("mhd-amendments")).toContainText("Set back (Rejected)");
});
