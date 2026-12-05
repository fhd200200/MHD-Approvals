import { expect, test } from "@playwright/test";
import { ADMIN, call, callError, choose, login, PASSWORD, signIn } from "./helpers";

/**
 * Cancelling an approved request: a user with the cancel permission cancels it from the
 * request page with a reason; others see no button. The editor adds the "Cancelled" choice
 * to a status field made before it existed, and sets the cancel guard. Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

const OLD_CHOICES = [
  ["in_review", "In review"],
  ["approved", "Approved"],
  ["partially_approved", "Partially approved"],
  ["rejected", "Rejected"],
  ["returned", "Returned"],
  ["withdrawn", "Withdrawn"],
].map(([value, label]) => ({ value, label }));

let adminToken = "";
let processId = 0;
let requestId = 0;
let contractId = 0;

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("roles:create", {
    name: "e2e_cx_viewer",
    title: "Contract viewer",
    strategy: { actions: ["view"] },
  });
  await admin("roles:create", {
    name: "e2e_cx_canceller",
    title: "Contract canceller",
    strategy: { actions: ["view"] },
    snippets: ["pm.mhd-approvals.cancel"],
  });
  const boss = await admin<{ id: number }>("users:create", {
    username: "cx_boss",
    nickname: "cx_boss",
    password: PASSWORD,
    roles: ["e2e_cx_viewer"],
  });
  await admin("users:create", {
    username: "cx_canceller",
    nickname: "cx_canceller",
    password: PASSWORD,
    roles: ["e2e_cx_canceller"],
  });
  await admin("collections:create", {
    name: "e2e_cx",
    title: "Supply contracts",
    fields: [
      {
        name: "code",
        type: "string",
        interface: "input",
        uiSchema: { title: "Code", type: "string", "x-component": "Input" },
      },
      // A status field added before "Cancelled" existed: six choices.
      {
        name: "approval_status",
        type: "string",
        interface: "select",
        uiSchema: {
          title: "Approval status",
          type: "string",
          "x-component": "Select",
          enum: OLD_CHOICES,
        },
      },
    ],
  });
  await admin("collections:create", {
    name: "e2e_cx_receipts",
    title: "Contract receipts",
    fields: [
      {
        name: "contract",
        type: "belongsTo",
        target: "e2e_cx",
        foreignKey: "contractId",
        interface: "m2o",
        uiSchema: { title: "Contract", "x-component": "AssociationField" },
      },
    ],
  });
  const process = await admin<{ id: number }>("mhdApprovals:saveProcess", {
    values: {
      title: "Supply contract",
      collectionName: "e2e_cx",
      mode: "record",
      titleField: "code",
      statusField: "approval_status",
      steps: [{ id: "boss", title: "Boss", agreement: "all", reviewerIds: [boss.id] }],
    },
  });
  processId = process.id;
  const contract = await admin<{ id: number }>("e2e_cx:create", { code: "SC-1" });
  contractId = contract.id;
  const submitted = await admin<{ id: number; version: number }>("mhdApprovals:submit", {
    processId,
    sourceKey: contract.id,
  });
  requestId = submitted.id;
  const bossToken = await signIn(request, "cx_boss", PASSWORD);
  await call(request, bossToken, "mhdApprovals:decide", {
    requestId,
    version: submitted.version,
    decision: "approve",
  });
});

test("a reviewer without the permission sees no cancel button", async ({ page }) => {
  await login(page, "cx_boss", PASSWORD);
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  await expect(page.getByTestId("mhd-review-status")).toHaveText("Approved");
  await expect(page.getByTestId("mhd-action-cancel")).toHaveCount(0);
});

test("the editor adds the missing choice and sets the cancel guard", async ({ page, request }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page
    .locator(".ant-table-tbody tr", { hasText: "Supply contract" })
    .getByText("Edit", { exact: true })
    .click();
  const drawer = page.locator(".ant-drawer").last();
  for (let i = 0; i < 2; i++) await drawer.getByRole("button", { name: "Next" }).click();

  const warning = drawer.getByTestId("mhd-status-choices-warning");
  await expect(warning).toContainText("cancelled");
  await drawer.getByTestId("mhd-add-status-choices").click();
  await expect(warning).toHaveCount(0);

  await choose(drawer, page, "Block cancelling while records exist in", "e2e_cx_receipts.contract");
  await drawer.getByRole("button", { name: "Next" }).click();
  await expect(drawer).toContainText("Contract receipts");
  await page.getByTestId("mhd-save-process").click();
  await expect(drawer).toHaveCount(0);

  // The old choices and their labels stay; "Cancelled" is added.
  const field = await call<{ uiSchema: { enum: Array<{ value: string; label: string }> } }>(
    request,
    adminToken,
    "collections/e2e_cx/fields:get?filterByTk=approval_status",
  );
  expect(field.uiSchema.enum).toEqual([...OLD_CHOICES, { value: "cancelled", label: "Cancelled" }]);
  const saved = await call<{ cancelGuard: unknown }>(
    request,
    adminToken,
    "mhdApprovals:getProcess",
    {
      id: processId,
    },
  );
  expect(saved.cancelGuard).toEqual({ collectionName: "e2e_cx_receipts", field: "contract" });
});

test("a receipt blocks the cancellation; without it, the approval is cancelled", async ({
  page,
  request,
}) => {
  const receipt = await call<{ id: number }>(request, adminToken, "e2e_cx_receipts:create", {
    contractId,
  });
  await login(page, "cx_canceller", PASSWORD);
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  await page.getByTestId("mhd-action-cancel").click();
  const confirm = page.getByTestId("mhd-action-confirm");
  await expect(confirm).toBeDisabled();
  await page.getByTestId("mhd-action-comment").fill("The supplier closed");
  await confirm.click();
  await expect(page.locator(".ant-modal")).toContainText("e2e_cx_receipts");

  await call(request, adminToken, `e2e_cx_receipts:destroy?filterByTk=${receipt.id}`);
  await confirm.click();
  await expect(page.getByTestId("mhd-review-status")).toHaveText("Cancelled");
  await expect(page.getByTestId("mhd-action-cancel")).toHaveCount(0);
  await expect(page.getByTestId("mhd-timeline")).toContainText("Approval cancelled");
  await expect(page.getByTestId("mhd-timeline")).toContainText("The supplier closed");

  const contract = await call<{ approval_status: string }>(
    request,
    adminToken,
    `e2e_cx:get?filterByTk=${contractId}`,
  );
  expect(contract.approval_status).toBe("cancelled");
  expect(
    await callError(request, adminToken, "mhdApprovals:submit", {
      processId,
      sourceKey: contractId,
    }),
  ).toBe("ALREADY_CANCELLED");
});
