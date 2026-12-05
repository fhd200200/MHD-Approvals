import { expect, test } from "@playwright/test";
import { ADMIN, call, callError, choose, docShot, login, PASSWORD, signIn } from "./helpers";

/**
 * The approval status field: the editor adds a ready select field to the collection,
 * the plugin keeps it set to the latest request's status, and it can be filtered like
 * any field. Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

let adminToken = "";

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("roles:create", {
    name: "e2e_sf_viewer",
    title: "Viewer",
    strategy: { actions: ["view"] },
  });
  await admin("users:create", {
    username: "sf_boss",
    nickname: "sf_boss",
    password: PASSWORD,
    roles: ["e2e_sf_viewer"],
  });
  await admin("collections:create", {
    name: "e2e_sf",
    title: "Contracts",
    fields: [
      {
        name: "code",
        type: "string",
        interface: "input",
        uiSchema: { title: "Code", type: "string", "x-component": "Input" },
      },
    ],
  });
});

test("the editor adds the status field and the process uses it", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page.getByTestId("mhd-add-process").click();
  const drawer = page.locator(".ant-drawer").last();

  await drawer.getByLabel("Title", { exact: true }).fill("Contract sign-off");
  await choose(drawer, page, "Collection", "Contracts (e2e_sf)");
  await choose(drawer, page, "Title field", "Code (code)");
  await drawer.getByRole("button", { name: "Next" }).click();

  const step = drawer.locator(".ant-card").filter({ has: page.getByLabel("Step title") });
  await step.getByLabel("Step title").fill("Boss");
  await choose(step, page, "Users", "sf_boss");
  await drawer.getByRole("button", { name: "Next" }).click();

  // No such field yet: the editor offers to add it, then chooses it.
  await drawer.getByTestId("mhd-create-status-field").click();
  await expect(drawer.getByTestId("mhd-create-status-field")).toHaveCount(0);
  await expect(drawer.getByTestId("mhd-status-field")).toContainText("approval_status");
  await expect(drawer.getByTestId("mhd-status-choices-warning")).toHaveCount(0);
  await docShot(page, "process-status-field");

  await drawer.getByRole("button", { name: "Next" }).click();
  await expect(drawer).toContainText("Approval status field");
  await page.getByTestId("mhd-save-process").click();
  await expect(page.locator(".ant-table-tbody")).toContainText("Contract sign-off");
});

test("the field follows the request and can be filtered", async ({ request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const process = (
    await admin<Array<{ id: number; title: string; statusField: string | null }>>(
      "mhdApprovals:listProcesses",
    )
  ).find((p) => p.title === "Contract sign-off");
  if (!process) throw new Error("The process was not saved.");
  expect(process.statusField).toBe("approval_status");

  const contract = await admin<{ id: number }>("e2e_sf:create", { code: "C-1" });
  await admin<{ id: number }>("e2e_sf:create", { code: "C-2" });
  const status = async () =>
    (await admin<{ approval_status: string | null }>(`e2e_sf:get?filterByTk=${contract.id}`))
      .approval_status;

  const submitted = await admin<{ id: number; version: number }>("mhdApprovals:submit", {
    processId: process.id,
    sourceKey: contract.id,
  });
  expect(await status()).toBe("in_review");

  // Nobody can set it by hand.
  expect(
    await callError(request, adminToken, `e2e_sf:update?filterByTk=${contract.id}`, {
      approval_status: "approved",
    }),
  ).toBe("STATUS_FIELD_PROTECTED");

  const boss = await signIn(request, "sf_boss", PASSWORD);
  await call(request, boss, "mhdApprovals:decide", {
    requestId: submitted.id,
    version: submitted.version,
    decision: "approve",
  });
  expect(await status()).toBe("approved");

  // A plain filter on the field, as a table block's filter would send it.
  const res = await request.get("/api/e2e_sf:list", {
    headers: { Authorization: `Bearer ${adminToken}` },
    params: { filter: JSON.stringify({ approval_status: "approved" }) },
  });
  const approved = ((await res.json()) as { data: Array<{ code: string }> }).data;
  expect(approved.map((c) => c.code)).toEqual(["C-1"]);
});
