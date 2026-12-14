import { expect, test } from "@playwright/test";
import { ADMIN, call, callError, docShot, login, signIn } from "./helpers";

/**
 * What the lock covers: an order approved while the process did not keep it locked is
 * locked afterwards, with its lines, from the editor; the result of a request sets a field.
 * Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

let adminToken = "";
let processId = 0;
let orderId = 0;
let lineId = 0;

const STATES = [
  { value: "draft", label: "Draft" },
  { value: "approved", label: "Approved" },
  { value: "closed", label: "Closed" },
];

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("collections:create", {
    name: "e2e_lk",
    title: "Locked orders",
    fields: [
      {
        name: "code",
        type: "string",
        interface: "input",
        uiSchema: { title: "Code", type: "string", "x-component": "Input" },
      },
      {
        name: "state",
        type: "string",
        interface: "select",
        uiSchema: { title: "State", type: "string", "x-component": "Select", enum: STATES },
      },
    ],
  });
  await admin("collections:create", {
    name: "e2e_lk_lines",
    title: "Locked order lines",
    fields: [
      {
        name: "qty",
        type: "integer",
        interface: "integer",
        uiSchema: { title: "Quantity", type: "number", "x-component": "InputNumber" },
      },
    ],
  });
  await admin("collections/e2e_lk/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_lk_lines",
    foreignKey: "orderId",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
  const process = await admin<{ id: number }>("mhdApprovals:saveProcess", {
    values: {
      title: "Locked order",
      collectionName: "e2e_lk",
      mode: "record",
      titleField: "code",
      lockAfterApproval: false,
      linesField: "lines",
      steps: [{ id: "boss", title: "Boss", agreement: "all", reviewerIds: ["1"] }],
    },
  });
  processId = process.id;

  // Approved while the process did not keep its orders locked.
  orderId = (await admin<{ id: number }>("e2e_lk:create", { code: "LK-1", state: "draft" })).id;
  lineId = (await admin<{ id: number }>("e2e_lk_lines:create", { qty: 5, orderId })).id;
  const submitted = await admin<{ id: number; version: number }>("mhdApprovals:submit", {
    processId,
    sourceKey: orderId,
  });
  await admin("mhdApprovals:decide", {
    requestId: submitted.id,
    version: submitted.version,
    decision: "approve",
  });
  await admin(`e2e_lk_lines:update?filterByTk=${lineId}`, { qty: 6 });
});

test("the editor keeps orders locked, sets the state on approval, and locks those approved before", async ({
  page,
  request,
}) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  const edit = async () => {
    await page
      .locator(".ant-table-tbody tr", { hasText: "Locked order" })
      .getByText("Edit", { exact: true })
      .click();
    const drawer = page.locator(".ant-drawer").last();
    for (let i = 0; i < 2; i++) await drawer.getByRole("button", { name: "Next" }).click();
    return drawer;
  };

  let drawer = await edit();
  await expect(drawer.getByTestId("mhd-lines-field")).toContainText("lines");
  // Not offered before the process keeps its records locked.
  await expect(drawer.getByTestId("mhd-lock-approved")).toHaveCount(0);
  await drawer.getByLabel("Keep the record locked after approval", { exact: true }).click();
  await expect(drawer.getByTestId("mhd-lock-approved")).toBeDisabled();

  const results = drawer.getByTestId("mhd-result-fields");
  await results.getByRole("button", { name: "Add field" }).click();
  await results.locator(".ant-select").nth(1).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "(state)" })
    .first()
    .click();
  await results.locator(".ant-select").nth(2).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Approved" })
    .first()
    .click();
  await docShot(page, "lock-settings");
  await drawer.getByRole("button", { name: "Next" }).click();
  await page.getByTestId("mhd-save-process").click();
  await expect(drawer).toHaveCount(0);

  const saved = await call<{ lockAfterApproval: boolean; resultFields: unknown }>(
    request,
    adminToken,
    "mhdApprovals:getProcess",
    { id: processId },
  );
  expect(saved.lockAfterApproval).toBe(true);
  expect(saved.resultFields).toEqual([{ when: "approved", field: "state", value: "approved" }]);

  drawer = await edit();
  await drawer.getByTestId("mhd-lock-approved").click();
  await page.locator(".ant-modal-confirm").getByRole("button", { name: "OK" }).click();
  await expect(page.locator(".ant-message")).toContainText("1 records locked, 0 left as they are.");

  // The approved order's line is locked now, and nothing can be added to it.
  expect(
    await callError(request, adminToken, `e2e_lk_lines:update?filterByTk=${lineId}`, { qty: 7 }),
  ).toBe("RECORD_LOCKED");
  expect(await callError(request, adminToken, "e2e_lk_lines:create", { qty: 1, orderId })).toBe(
    "RECORD_LOCKED",
  );
});
