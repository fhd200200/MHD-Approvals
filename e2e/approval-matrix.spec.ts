import { expect, test } from "@playwright/test";
import { ADMIN, call, callError, choose, docShot, login, PASSWORD, signIn } from "./helpers";

/**
 * Reviewers from an approval matrix set up in the process editor: one process for
 * every project, each step taking its reviewers from the matrix by role, and a step
 * skipped on a project that has nobody for it. Runs on its own data.
 */
test.describe.configure({ mode: "serial" });

let adminToken = "";
const users: Record<string, number> = {};
const projects: Record<string, number> = {};

const ui = (title: string) => ({ title, type: "string", "x-component": "Input" });

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  for (const [name, title] of [
    ["e2e_pm", "Project Manager"],
    ["e2e_cm", "Cost Control Manager"],
  ]) {
    await admin("roles:create", { name, title, strategy: { actions: ["view"] } });
  }
  for (const u of ["mx_ahmed", "mx_amira", "mx_sami", "mx_iman", "mx_nour"]) {
    users[u] = (
      await admin<{ id: number }>("users:create", {
        username: u,
        nickname: u,
        password: PASSWORD,
        roles: ["e2e_pm"],
      })
    ).id;
  }
  await admin("collections:create", {
    name: "e2e_projects",
    title: "Projects",
    fields: [{ name: "name", type: "string", interface: "input", uiSchema: ui("Name") }],
  });
  for (const name of ["Tower A", "Villa B"]) {
    projects[name] = (await admin<{ id: number }>("e2e_projects:create", { name })).id;
  }
  const projectField = {
    name: "project",
    type: "belongsTo",
    target: "e2e_projects",
    foreignKey: "projectId",
    interface: "m2o",
    uiSchema: { title: "Project", "x-component": "AssociationField" },
  };
  await admin("collections:create", {
    name: "e2e_matrix",
    title: "Approval Matrix",
    fields: [
      {
        name: "approval_type",
        type: "string",
        interface: "select",
        uiSchema: {
          title: "Approval Type",
          type: "string",
          "x-component": "Select",
          enum: [
            { value: "LPO", label: "LPO" },
            { value: "SUB", label: "Subcontractor" },
          ],
        },
      },
      {
        name: "approval_order",
        type: "integer",
        interface: "integer",
        uiSchema: { title: "Approval Order", type: "number", "x-component": "InputNumber" },
      },
      {
        name: "participation",
        type: "string",
        interface: "select",
        uiSchema: {
          title: "Participation",
          type: "string",
          "x-component": "Select",
          enum: [
            { value: "initiator", label: "Initiator" },
            { value: "approver", label: "Approver" },
          ],
        },
      },
      {
        name: "is_active",
        type: "boolean",
        interface: "checkbox",
        uiSchema: { title: "Is Active", type: "boolean", "x-component": "Checkbox" },
      },
      projectField,
      {
        name: "user",
        type: "belongsTo",
        target: "users",
        foreignKey: "userId",
        interface: "m2o",
        uiSchema: { title: "User", "x-component": "AssociationField" },
      },
      {
        name: "roles",
        type: "belongsTo",
        target: "roles",
        foreignKey: "roleName",
        targetKey: "name",
        interface: "m2o",
        uiSchema: { title: "Roles", "x-component": "AssociationField" },
      },
    ],
  });
  await admin("collections:create", {
    name: "e2e_lpo",
    title: "LPO",
    fields: [
      { name: "code", type: "string", interface: "input", uiSchema: ui("Code") },
      projectField,
    ],
  });
  const row = (
    project: string,
    user: string,
    roleName: string,
    type = "LPO",
    participation = "approver",
  ) =>
    admin("e2e_matrix:create", {
      participation,
      approval_type: type,
      approval_order: 1,
      is_active: true,
      projectId: projects[project],
      userId: users[user],
      roleName,
    });
  await row("Tower A", "mx_ahmed", "e2e_pm");
  await row("Tower A", "mx_amira", "e2e_cm");
  await row("Tower A", "mx_sami", "e2e_pm", "SUB"); // another document type
  await row("Villa B", "mx_sami", "e2e_pm"); // no cost control manager on Villa B
  // Who may submit: two store keepers on Tower A (either one), one on Villa B.
  await row("Tower A", "mx_iman", "e2e_pm", "LPO", "initiator");
  await row("Tower A", "mx_nour", "e2e_cm", "LPO", "initiator");
  await row("Villa B", "mx_iman", "e2e_pm", "LPO", "initiator");
});

test("an administrator sets up a process with an approval matrix", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-approvals");
  await page.getByTestId("mhd-add-process").click();
  const drawer = page.locator(".ant-drawer").last();

  await drawer.getByLabel("Title", { exact: true }).fill("LPO by project");
  await choose(drawer, page, "Collection", "LPO (e2e_lpo)");
  await choose(drawer, page, "Title field", "Code (code)");
  await drawer.getByRole("button", { name: "Next" }).click();

  // The matrix, once for the process.
  const card = drawer.getByTestId("mhd-matrix-card");
  await card.getByTestId("mhd-matrix-switch").click();
  await choose(card, page, "Table", "Approval Matrix (e2e_matrix)");
  await choose(card, page, "Document type field", "Approval Type (approval_type)");
  await choose(card, page, "Document type of this process", "LPO");
  await card.getByRole("button", { name: "Add match" }).click();
  for (const [placeholder, option] of [
    ["Table field", "Project (project)"],
    ["Record field", "Project (project)"],
  ] as const) {
    await card.locator(".ant-select", { hasText: placeholder }).click();
    await page
      .locator(".ant-select-dropdown:visible")
      .last()
      .locator(".ant-select-item-option", { hasText: option })
      .click();
    await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
  }
  await choose(card, page, "User field", "User (user)");
  await choose(card, page, "Role field", "Roles (roles)");
  await choose(card, page, "Active field", "Is Active (is_active)");
  await choose(card, page, "Order field", "Approval Order (approval_order)");

  // Who can submit: the matrix's initiator rows, on the same page as the steps.
  const initiators = drawer.getByTestId("mhd-initiators-card");
  await choose(initiators, page, "Participation field", "Participation (participation)");
  // A participation field needs its value: Next stays on this page and says so.
  await drawer.getByRole("button", { name: "Next" }).click();
  await expect(initiators).toContainText("Required.");
  await expect(initiators).toBeVisible();
  await choose(initiators, page, "Value for initiators", "Initiator");
  await expect(initiators.getByLabel("Users", { exact: true })).toHaveCount(0);

  // Two steps: the project manager, then the cost control manager (skipped if none).
  const steps = drawer.locator(".ant-card").filter({ has: page.getByLabel("Step title") });
  const setUp = async (index: number, title: string, role: string, skip: boolean) => {
    const step = steps.nth(index);
    await step.getByLabel("Step title").fill(title);
    await step.getByText("From the approval matrix", { exact: true }).click();
    await choose(step, page, "Roles in the matrix", role);
    if (skip) await step.getByText("Skip this step", { exact: true }).click();
  };
  await setUp(0, "Project manager", "Project Manager", false);
  await drawer.getByRole("button", { name: "Add step" }).click();
  await setUp(1, "Cost control", "Cost Control Manager", true);
  await docShot(page, "process-matrix");
  await drawer.getByRole("button", { name: "Next" }).click();
  await drawer.getByRole("button", { name: "Next" }).click();
  await expect(drawer).toContainText("Approval matrix: Cost Control Manager");
  await expect(drawer).toContainText("Approval matrix: participation = Initiator");
  await page.getByTestId("mhd-save-process").click();
  await expect(page.locator(".ant-table-tbody")).toContainText("LPO by project");
});

test("each request goes to its project's people, skipping a missing role", async ({ request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const process = (
    await admin<Array<{ id: number; title: string }>>("mhdApprovals:listProcesses")
  ).find((p) => p.title === "LPO by project");
  if (!process) throw new Error("The process was not saved.");
  const document = (project: string) =>
    admin<{ id: number }>("e2e_lpo:create", {
      code: `LPO ${project}`,
      projectId: projects[project],
    });
  const reviewers = async (project: string, initiator: string) => {
    const doc = await document(project);
    const token = await signIn(request, initiator, PASSWORD);
    const { id } = await call<{ id: number }>(request, token, "mhdApprovals:submit", {
      processId: process.id,
      sourceKey: doc.id,
    });
    const view = await admin<{ steps: Array<{ title: string; reviewers: Array<{ id: string }> }> }>(
      "mhdApprovals:get",
      { requestId: id },
    );
    return view.steps.map((s) => [s.title, s.reviewers.map((r) => Number(r.id))]);
  };
  // Either store keeper of Tower A submits; an initiator row never reviews.
  expect(await reviewers("Tower A", "mx_nour")).toEqual([
    ["Project manager", [users.mx_ahmed]],
    ["Cost control", [users.mx_amira]],
  ]);
  expect(await reviewers("Villa B", "mx_iman")).toEqual([["Project manager", [users.mx_sami]]]);

  // Someone the matrix does not list as an initiator cannot submit, not even an admin.
  const other = await document("Tower A");
  expect(
    await callError(request, adminToken, "mhdApprovals:submit", {
      processId: process.id,
      sourceKey: other.id,
    }),
  ).toBe("NOT_ELIGIBLE");
  // mx_nour is an initiator of Tower A only.
  const villa = await document("Villa B");
  expect(
    await callError(request, await signIn(request, "mx_nour", PASSWORD), "mhdApprovals:submit", {
      processId: process.id,
      sourceKey: villa.id,
    }),
  ).toBe("NOT_ELIGIBLE");
});
