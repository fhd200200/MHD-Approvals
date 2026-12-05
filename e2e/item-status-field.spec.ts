import { expect, test } from "@playwright/test";
import { ADMIN, call, callError, choose, docShot, login, PASSWORD, signIn } from "./helpers";

/**
 * The item status field: in a line items process, the editor adds a ready select field to
 * the items, the plugin keeps it set to each item's status, and the items can be filtered
 * on it. Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

let adminToken = "";

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("roles:create", {
    name: "e2e_isf_viewer",
    title: "Requisition viewer",
    strategy: { actions: ["view"] },
  });
  await admin("users:create", {
    username: "rq_boss",
    nickname: "rq_boss",
    password: PASSWORD,
    roles: ["e2e_isf_viewer"],
  });
  await admin("collections:create", {
    name: "e2e_isf_lines",
    title: "Requisition lines",
    fields: [
      {
        name: "name",
        type: "string",
        interface: "input",
        uiSchema: { title: "Name", type: "string", "x-component": "Input" },
      },
    ],
  });
  await admin("collections:create", {
    name: "e2e_isf",
    title: "Requisitions",
    fields: [
      {
        name: "code",
        type: "string",
        interface: "input",
        uiSchema: { title: "Code", type: "string", "x-component": "Input" },
      },
    ],
  });
  await admin("collections/e2e_isf/fields:create", {
    name: "lines",
    type: "hasMany",
    interface: "o2m",
    target: "e2e_isf_lines",
    foreignKey: "requisitionId",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
});

test("the editor adds the item status field and the process uses it", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page.getByTestId("mhd-add-process").click();
  const drawer = page.locator(".ant-drawer").last();

  await drawer.getByLabel("Title", { exact: true }).fill("Requisition lines");
  await choose(drawer, page, "Collection", "Requisitions (e2e_isf)");
  await drawer.getByText("Line items", { exact: true }).click();
  await choose(drawer, page, "Items field", "Lines (lines)");
  await choose(drawer, page, "Title field", "Code (code)");
  await drawer.getByRole("button", { name: "Next" }).click();

  const step = drawer.locator(".ant-card").filter({ has: page.getByLabel("Step title") });
  await step.getByLabel("Step title").fill("Boss");
  await choose(step, page, "Users", "rq_boss");
  await drawer.getByRole("button", { name: "Next" }).click();

  // No such field in the items yet: the editor offers to add it, then chooses it.
  await drawer.getByTestId("mhd-create-item-status-field").click();
  await expect(drawer.getByTestId("mhd-create-item-status-field")).toHaveCount(0);
  await expect(drawer.getByTestId("mhd-item-status-field")).toContainText("item_approval_status");
  await expect(drawer.getByTestId("mhd-item-status-choices-warning")).toHaveCount(0);
  await docShot(page, "process-item-status-field");

  await drawer.getByRole("button", { name: "Next" }).click();
  await expect(drawer).toContainText("Item status field");
  await page.getByTestId("mhd-save-process").click();
  await expect(page.locator(".ant-table-tbody")).toContainText("Requisition lines");
});

test("each item's field follows the decisions and can be filtered", async ({ request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const process = (
    await admin<Array<{ id: number; title: string; itemStatusField: string | null }>>(
      "mhdApprovals:listProcesses",
    )
  ).find((p) => p.title === "Requisition lines");
  if (!process) throw new Error("The process was not saved.");
  expect(process.itemStatusField).toBe("item_approval_status");

  const requisition = await admin<{ id: number }>("e2e_isf:create", {
    code: "RQ-1",
    lines: [{ name: "Cement" }, { name: "Steel" }],
  });
  const listLines = () =>
    admin<Array<{ id: number; name: string; item_approval_status: string | null }>>(
      `e2e_isf_lines:list?filter=${encodeURIComponent(
        JSON.stringify({ requisitionId: requisition.id }),
      )}`,
    );
  const lines = async () =>
    Object.fromEntries((await listLines()).map((l) => [l.name, l.item_approval_status]));
  const ids = Object.fromEntries((await listLines()).map((l) => [l.name, l.id]));

  const submitted = await admin<{ id: number; version: number }>("mhdApprovals:submit", {
    processId: process.id,
    sourceKey: requisition.id,
  });
  expect(await lines()).toEqual({ Cement: "in_review", Steel: "in_review" });

  // Nobody can set it by hand.
  expect(
    await callError(request, adminToken, `e2e_isf_lines:update?filterByTk=${ids.Cement}`, {
      item_approval_status: "approved",
    }),
  ).toBe("STATUS_FIELD_PROTECTED");

  const boss = await signIn(request, "rq_boss", PASSWORD);
  const rejected = await call<{ version: number }>(request, boss, "mhdApprovals:decide", {
    requestId: submitted.id,
    version: submitted.version,
    decision: "reject",
    itemKeys: [ids.Steel],
    comment: "Not needed",
  });
  expect(await lines()).toEqual({ Cement: "in_review", Steel: "rejected" });
  await call(request, boss, "mhdApprovals:decide", {
    requestId: submitted.id,
    version: rejected.version,
    decision: "approve",
    itemKeys: [ids.Cement],
  });
  expect(await lines()).toEqual({ Cement: "approved", Steel: "rejected" });

  // A plain filter on the field, as a table block's filter would send it.
  const res = await request.get("/api/e2e_isf_lines:list", {
    headers: { Authorization: `Bearer ${adminToken}` },
    params: { filter: JSON.stringify({ item_approval_status: "approved" }) },
  });
  const approved = ((await res.json()) as { data: Array<{ name: string }> }).data;
  expect(approved.map((l) => l.name)).toEqual(["Cement"]);
});
