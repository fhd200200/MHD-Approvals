import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { addFrom, ADMIN, call, login, PASSWORD, selectRow, signIn, toggleEditor } from "./helpers";

/**
 * Screenshots of the user guides: Arabic (docs/guide/images) or, with GUIDE_LANG=en,
 * English (docs/guide/images/en). Not a regular test: it runs only with GUIDE_SHOTS=1,
 * on a fresh app (scripts/e2e-app.sh), and walks through a realistic setup in that
 * language's interface: an LPO process per project from an approval matrix, reviewers in
 * turn, and line items.
 *
 *   GUIDE_SHOTS=1 [GUIDE_LANG=en] npx playwright test e2e/guide.spec.ts --trace off
 */
test.skip(!process.env.GUIDE_SHOTS, "Guide screenshots only (GUIDE_SHOTS=1).");

/** The guide's language: Arabic (default) or English (GUIDE_LANG=en). */
const LANG = process.env.GUIDE_LANG === "en" ? "en" : "ar";
const L = (ar: string, en: string) => (LANG === "en" ? en : ar);
/** The English text of an Arabic label or example value. */
const EN: Record<string, string> = {
  "أحمد السيد": "Ahmed El-Sayed",
  "أسمنت بورتلاندي": "Portland cement",
  "أمر الشراء يمر على مهندس الموقع ثم التكاليف ثم مدير المشروع.":
    "Purchase orders go to the site engineer, then cost control, then the project manager.",
  "أميرة الجمال": "Amira El-Gamal",
  "أمين مخزن": "Store Keeper",
  "أوامر الشراء": "Purchase orders",
  "أوامر الشراء المحلية": "Local purchase orders",
  "أوامر الشراء المحلية (lpo)": "Local purchase orders (lpo)",
  "إجراءات الاعتماد": "Approval actions",
  "إرسال للاعتماد": "Submit for approval",
  "إشعارات داخل التطبيق": "In-app notifications",
  "إضافة ربط": "Add match",
  "إيمان عبد العزيز": "Iman Abdelaziz",
  "اسم المشروع": "Project name",
  "اعتماد أوامر الشراء المحلية": "Local purchase order approval",
  "اعتماد المحدد": "Approve selected",
  "اعتماد المشروع": "Project approval",
  الإجمالي: "Total",
  الاعتمادات: "Approvals",
  البنود: "Items",
  "البنود (items)": "Items (items)",
  التالي: "Next",
  الدور: "Role",
  "الدور (role)": "Role (role)",
  الصنف: "Item name",
  "الكميات مطابقة للمقايسة": "Quantities match the bill of quantities",
  الكمية: "Qty",
  "المتحدة للأسمنت": "United Cement",
  المستخدم: "User",
  "المستخدم (user)": "User (user)",
  المشاريع: "Projects",
  المشروع: "Project",
  "المشروع (project)": "Project (project)",
  المورد: "Supplier",
  "النايفة ويست هيلز": "Al-Nayefa West Hills",
  "بالترتيب، واحد بعد الآخر": "In order, one after another",
  "بنود أمر الشراء": "LPO items",
  "بنود السجل": "Line items",
  "ترتيب الاعتماد": "Approval Order",
  "ترتيب الاعتماد (approval_order)": "Approval Order (approval_order)",
  "جدول الاعتمادات": "Approval Matrix",
  "جدول الاعتمادات (approval_matrix)": "Approval Matrix (approval_matrix)",
  "حالة الاعتماد": "Approval status",
  "حالة البند": "Item status",
  "حديد تسليح 12 مم": "Rebar 12 mm",
  "حديد تسليح 16 مم": "Rebar 16 mm",
  "رفض المحدد": "Reject selected",
  "رقم أمر الشراء": "LPO number",
  "رقم أمر الشراء (code)": "LPO number (code)",
  "سجل الاعتماد": "Approval timeline",
  "سعر الوحدة": "Unit price",
  "سلك رباط": "Tie wire",
  "شركة النيل للحديد": "Nile Steel Co.",
  "طلبات الاعتماد": "Approval requests",
  طلباتي: "Submitted by me",
  "قيد المراجعة": "In review",
  "متوفر في مخزن الموقع": "Available in the site store",
  "مدير المشروع": "Project Manager",
  "مدينتي - المرحلة الثانية": "Madinaty - Phase 2",
  "مراقب التكاليف": "Cost Control",
  مرفوض: "Rejected",
  "مصطفى الخولي": "Mostafa El-Kholy",
  "مطلوب للصبّة القادمة يوم الأحد": "Needed for Sunday's concrete pour",
  "معتمد جزئيًا": "Partially approved",
  مفعّل: "Is Active",
  "مفعّل (is_active)": "Is Active (is_active)",
  "مقاول باطن": "Subcontractor",
  "مقدّم طلب": "Initiator",
  "من جدول الاعتمادات": "From the approval matrix",
  "مهندس موقع": "Site Engineer",
  موظف: "Staff",
  "نور حسن": "Nour Hassan",
  "نوع المستند": "Approval Type",
  "نوع المستند (approval_type)": "Approval Type (approval_type)",
  "نوع المشاركة": "Participation",
  "نوع المشاركة (participation)": "Participation (participation)",
};
const t = (ar: string) => (LANG === "en" ? (EN[ar] ?? ar) : ar);
test.describe.configure({ mode: "serial" });

const DIR = L("docs/guide/images", "docs/guide/images/en");
const AR = L("ar-EG", "en-US");

const USERS = {
  iman: { username: "iman", nickname: t("إيمان عبد العزيز"), roles: ["staff"] },
  nour: { username: "nour", nickname: t("نور حسن"), roles: ["staff"] },
  mostafa: { username: "mostafa", nickname: t("مصطفى الخولي"), roles: ["staff"] },
  amira: { username: "amira", nickname: t("أميرة الجمال"), roles: ["staff"] },
  ahmed: { username: "ahmed", nickname: t("أحمد السيد"), roles: ["staff"] },
} as const;
type Who = keyof typeof USERS;

let adminToken = "";
let ordersUrl = "";
let approvalsUrl = "";
let requestId = 0;

/** Saves a guide screenshot, with numbered markers on the given elements. */
async function shot(page: Page, name: string, marks: Locator[] = []) {
  mkdirSync(DIR, { recursive: true });
  await page.waitForTimeout(600);
  const boxes = [];
  for (const m of marks) boxes.push(await m.first().boundingBox());
  await page.evaluate((list) => {
    list.forEach((box, i) => {
      if (!box) return;
      const ring = document.createElement("div");
      ring.className = "mhd-guide-mark";
      Object.assign(ring.style, {
        position: "fixed",
        left: `${box.x - 4}px`,
        top: `${box.y - 4}px`,
        width: `${box.width + 8}px`,
        height: `${box.height + 8}px`,
        border: "3px solid #e8590c",
        borderRadius: "8px",
        zIndex: "100000",
        pointerEvents: "none",
      });
      const badge = document.createElement("div");
      badge.className = "mhd-guide-mark";
      badge.textContent = String(i + 1);
      Object.assign(badge.style, {
        position: "fixed",
        left: `${Math.max(2, box.x - 16)}px`,
        top: `${Math.max(2, box.y - 16)}px`,
        width: "26px",
        height: "26px",
        lineHeight: "26px",
        borderRadius: "13px",
        background: "#e8590c",
        color: "#fff",
        font: "bold 15px sans-serif",
        textAlign: "center",
        zIndex: "100001",
        pointerEvents: "none",
      });
      document.body.append(ring, badge);
    });
  }, boxes);
  await page.screenshot({ path: `${DIR}/${name}.png` });
  await page.evaluate(() =>
    document.querySelectorAll(".mhd-guide-mark").forEach((e) => e.remove()),
  );
}

/** Picks an option in the antd Select whose input has this id. */
async function pick(page: Page, id: string, option: string) {
  await page.locator(`.ant-select:has(#${id})`).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: option })
    .first()
    .click();
  const open = page.locator(".ant-select-dropdown:visible");
  if (await open.count()) await page.locator(".ant-drawer-title:visible").last().click();
  await expect(open).toHaveCount(0);
}

async function as(browser: Browser, who: Who | "admin") {
  const context = await browser.newContext();
  const page = await context.newPage();
  if (who === "admin") await login(page, ADMIN.account, ADMIN.password, AR);
  else await login(page, USERS[who].username, PASSWORD, AR);
  return { page, close: () => context.close() };
}

const ui = (title: string, component = "Input") => ({ title, "x-component": component });

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await request.post("/api/systemSettings:update?filterByTk=1", {
    headers: { Authorization: `Bearer ${adminToken}` },
    data: { enabledLanguages: LANG === "en" ? ["en-US", "ar-EG"] : ["ar-EG", "en-US"] },
  });
  await admin("notificationChannels:create", {
    name: "in_app",
    title: t("إشعارات داخل التطبيق"),
    notificationType: "in-app-message",
    options: {},
  });
  await admin("roles:create", {
    name: "staff",
    title: t("موظف"),
    allowNewMenu: true,
    strategy: { actions: ["view", "create", "update", "destroy"] },
  });
  for (const [name, title] of [
    ["store_keeper", t("أمين مخزن")],
    ["site_engineer", t("مهندس موقع")],
    ["cost_control", t("مراقب التكاليف")],
    ["project_manager", t("مدير المشروع")],
  ]) {
    await admin("roles:create", { name, title, strategy: { actions: ["view"] } });
  }
  const ids: Record<string, number> = {};
  for (const [key, u] of Object.entries(USERS)) {
    ids[key] = (await admin<{ id: number }>("users:create", { ...u, password: PASSWORD })).id;
  }

  await admin("collections:create", {
    name: "projects",
    title: t("المشاريع"),
    fields: [{ name: "name", type: "string", interface: "input", uiSchema: ui(t("اسم المشروع")) }],
  });
  const project = (await admin<{ id: number }>("projects:create", { name: t("النايفة ويست هيلز") }))
    .id;
  await admin("projects:create", { name: t("مدينتي - المرحلة الثانية") });
  const projectField = {
    name: "project",
    type: "belongsTo",
    target: "projects",
    foreignKey: "projectId",
    interface: "m2o",
    uiSchema: { title: t("المشروع"), "x-component": "AssociationField" },
  };
  await admin("collections:create", {
    name: "lpo_items",
    title: t("بنود أمر الشراء"),
    fields: [
      { name: "item", type: "string", interface: "input", uiSchema: ui(t("الصنف")) },
      {
        name: "qty",
        type: "integer",
        interface: "integer",
        uiSchema: ui(t("الكمية"), "InputNumber"),
      },
      {
        name: "price",
        type: "double",
        interface: "number",
        uiSchema: ui(t("سعر الوحدة"), "InputNumber"),
      },
    ],
  });
  await admin("collections:create", {
    name: "lpo",
    title: t("أوامر الشراء المحلية"),
    titleField: "code",
    fields: [
      { name: "code", type: "string", interface: "input", uiSchema: ui(t("رقم أمر الشراء")) },
      { name: "supplier", type: "string", interface: "input", uiSchema: ui(t("المورد")) },
      {
        name: "total",
        type: "double",
        interface: "number",
        uiSchema: ui(t("الإجمالي"), "InputNumber"),
      },
      projectField,
    ],
  });
  await admin("collections/lpo/fields:create", {
    name: "items",
    type: "hasMany",
    interface: "o2m",
    target: "lpo_items",
    foreignKey: "lpoId",
    uiSchema: { title: t("البنود"), "x-component": "AssociationField" },
  });
  const select = (name: string, title: string, values: Array<[string, string]>) => ({
    name,
    type: "string",
    interface: "select",
    uiSchema: {
      title,
      type: "string",
      "x-component": "Select",
      enum: values.map(([value, label]) => ({ value, label })),
    },
  });
  await admin("collections:create", {
    name: "approval_matrix",
    title: t("جدول الاعتمادات"),
    fields: [
      {
        name: "approval_order",
        type: "integer",
        interface: "integer",
        uiSchema: ui(t("ترتيب الاعتماد"), "InputNumber"),
      },
      select("approval_type", t("نوع المستند"), [
        ["LPO", "LPO"],
        ["SUB", t("مقاول باطن")],
      ]),
      select("participation", t("نوع المشاركة"), [
        ["Initiator", t("مقدّم طلب")],
        ["Approver", L("معتمد", "Approver")],
      ]),
      projectField,
      {
        name: "user",
        type: "belongsTo",
        target: "users",
        foreignKey: "userId",
        interface: "m2o",
        uiSchema: { title: t("المستخدم"), "x-component": "AssociationField" },
      },
      {
        name: "role",
        type: "belongsTo",
        target: "roles",
        foreignKey: "roleName",
        targetKey: "name",
        interface: "m2o",
        uiSchema: { title: t("الدور"), "x-component": "AssociationField" },
      },
      {
        name: "is_active",
        type: "boolean",
        interface: "checkbox",
        uiSchema: { title: t("مفعّل"), type: "boolean", "x-component": "Checkbox" },
      },
    ],
  });
  const row = (user: string, roleName: string, participation: string, order: number | null) =>
    admin("approval_matrix:create", {
      approval_order: order,
      approval_type: "LPO",
      participation,
      projectId: project,
      userId: ids[user],
      roleName,
      is_active: true,
    });
  await row("iman", "store_keeper", "Initiator", null);
  await row("nour", "store_keeper", "Initiator", null);
  await row("mostafa", "site_engineer", "Approver", 1);
  await row("amira", "cost_control", "Approver", 2);
  await row("ahmed", "project_manager", "Approver", 3);

  await admin("lpo:create", {
    code: "LPO-0451",
    supplier: t("شركة النيل للحديد"),
    total: 184500,
    projectId: project,
    items: [
      { item: t("حديد تسليح 16 مم"), qty: 12, price: 9800 },
      { item: t("حديد تسليح 12 مم"), qty: 6, price: 9750 },
      { item: t("سلك رباط"), qty: 30, price: 250 },
    ],
  });
  await admin("lpo:create", {
    code: "LPO-0452",
    supplier: t("المتحدة للأسمنت"),
    total: 42000,
    projectId: project,
    items: [{ item: t("أسمنت بورتلاندي"), qty: 200, price: 210 }],
  });
});

test("the administrator sets up the LPO process", async ({ browser }) => {
  const { page, close } = await as(browser, "admin");
  await page.goto("/admin/settings/mhd-approvals");
  await page.getByTestId("mhd-add-process").click();
  const drawer = page.locator(".ant-drawer").last();

  await drawer.locator("#title").fill(t("اعتماد أوامر الشراء المحلية"));
  await drawer
    .locator("#description")
    .fill(t("أمر الشراء يمر على مهندس الموقع ثم التكاليف ثم مدير المشروع."));
  await pick(page, "collectionName", t("أوامر الشراء المحلية (lpo)"));
  await drawer.getByText(t("بنود السجل"), { exact: true }).click();
  await pick(page, "itemsField", t("البنود (items)"));
  await pick(page, "titleField", t("رقم أمر الشراء (code)"));
  await shot(page, "01-editor-source", [
    drawer.locator("#title"),
    drawer.locator(".ant-select:has(#collectionName)"),
    drawer.locator("#mode"),
    drawer.locator(".ant-select:has(#itemsField)"),
    drawer.locator(".ant-select:has(#titleField)"),
  ]);
  await drawer.getByRole("button", { name: t("التالي") }).click();

  // The approval matrix.
  const card = drawer.getByTestId("mhd-matrix-card");
  await card.getByTestId("mhd-matrix-switch").click();
  await pick(page, "matrix_collectionName", t("جدول الاعتمادات (approval_matrix)"));
  await pick(page, "matrix_typeField", t("نوع المستند (approval_type)"));
  await pick(page, "matrix_typeValue", "LPO");
  await card.getByRole("button", { name: t("إضافة ربط") }).click();
  await pick(page, "matrix_matches_0_matrixField", t("المشروع (project)"));
  await pick(page, "matrix_matches_0_recordField", t("المشروع (project)"));
  await pick(page, "matrix_userField", t("المستخدم (user)"));
  await pick(page, "matrix_roleField", t("الدور (role)"));
  await pick(page, "matrix_activeField", t("مفعّل (is_active)"));
  await pick(page, "matrix_orderField", t("ترتيب الاعتماد (approval_order)"));
  await card.scrollIntoViewIfNeeded();
  await shot(page, "02-editor-matrix", [
    card.getByTestId("mhd-matrix-switch"),
    card.locator(".ant-select:has(#matrix_collectionName)"),
    card.locator(".ant-select:has(#matrix_typeField)"),
    card.locator(".ant-select:has(#matrix_matches_0_matrixField)"),
    card.locator(".ant-select:has(#matrix_userField)"),
    card.locator(".ant-select:has(#matrix_orderField)"),
  ]);

  // Who can submit: the matrix's initiator rows.
  const initiators = drawer.getByTestId("mhd-initiators-card");
  await pick(page, "matrix_participationField", t("نوع المشاركة (participation)"));
  await pick(page, "matrix_initiatorValue", t("مقدّم طلب"));
  await initiators.scrollIntoViewIfNeeded();
  await shot(page, "03-editor-initiators", [
    initiators.locator(".ant-select:has(#matrix_participationField)"),
    initiators.locator(".ant-select:has(#matrix_initiatorValue)"),
  ]);

  // One step, reviewers in turn from the matrix.
  const step = drawer.locator(".ant-card").filter({ has: page.locator("#steps_0_title") });
  await step.locator("#steps_0_title").fill(t("اعتماد المشروع"));
  await step.getByText(t("بالترتيب، واحد بعد الآخر"), { exact: true }).click();
  await step.getByText(t("من جدول الاعتمادات"), { exact: true }).click();
  for (const role of [t("مهندس موقع"), t("مراقب التكاليف"), t("مدير المشروع")]) {
    await pick(page, "steps_0_matrixRoles", role);
  }
  await step.scrollIntoViewIfNeeded();
  await shot(page, "04-editor-step", [
    step.locator("#steps_0_title"),
    step.locator("#steps_0_agreement"),
    step.locator("#steps_0_reviewerSource"),
    step.locator(".ant-select:has(#steps_0_matrixRoles)"),
  ]);
  await drawer.getByRole("button", { name: t("التالي") }).click();

  await drawer.locator("#numberFormat").fill("LPO-{YYYY}-{seq:4}");
  await shot(page, "05-editor-options", [
    drawer.locator(".ant-select:has(#notificationChannel)"),
    drawer.locator("#numberFormat"),
  ]);
  await drawer.getByRole("button", { name: t("التالي") }).click();
  await shot(page, "06-editor-review");
  await page.getByTestId("mhd-save-process").click();
  await expect(page.locator(".ant-table-tbody")).toContainText(t("اعتماد أوامر الشراء المحلية"));
  await shot(page, "07-processes");
  await close();
});

/** Creates a "Modern page (v2)" menu item and opens it, in the UI editor. */
async function createPage(page: Page, title: string) {
  await page.getByText("Add menu item").hover();
  await page.getByText("Modern page (v2)").click();
  await page.locator(".ant-modal input[type=text], input[type=text]").first().fill(title);
  await page
    .getByRole("button", { name: /^(Save|حفظ)$/ })
    .last()
    .click();
  await page.locator("header").getByText(title, { exact: true }).click();
  await page.waitForURL(/\/admin\/[a-z0-9]+$/);
  await expect(page.getByRole("button", { name: "Add block" }).first()).toBeVisible();
  return page.url();
}

const lpoRow = (page: Page, code: string) =>
  page.locator(".ant-table-tbody tr", { hasText: code }).first();

test("the administrator adds the approval blocks to pages", async ({ browser }) => {
  const { page, close } = await as(browser, "admin");
  await toggleEditor(page);

  ordersUrl = await createPage(page, t("أوامر الشراء"));
  await page.getByRole("button", { name: "Add block" }).first().hover();
  await page.waitForTimeout(1500);
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.waitForTimeout(1500);
  await page
    .getByRole("menuitem", { name: t("أوامر الشراء المحلية"), exact: true })
    .last()
    .click();
  await page.mouse.move(5, 880);
  const fields = page.getByRole("button", { name: "Fields" }).first();
  for (const f of [t("رقم أمر الشراء"), t("المورد"), t("الإجمالي"), t("حالة الاعتماد")]) {
    await addFrom(page, fields, f);
  }
  for (const a of [t("إرسال للاعتماد"), "View"]) {
    await page.locator("th", { hasText: "Actions" }).first().hover();
    await addFrom(page, page.locator("span[aria-label=plus]").last(), a);
  }
  // The column menu, showing the plugin's "Approval status" column.
  await fields.hover();
  await page
    .getByRole("menuitem", { name: t("حالة الاعتماد") })
    .last()
    .waitFor();
  await shot(page, "08-admin-status-column", [
    page.getByRole("menuitem", { name: t("حالة الاعتماد") }).last(),
  ]);
  await page.mouse.move(5, 880);

  // The record popup: approval actions, timeline, the items with their status and decisions.
  await lpoRow(page, "LPO-0451").getByRole("button", { name: "View" }).click();
  const popup = page.locator(".ant-drawer").last();
  await popup.getByRole("button", { name: "Add block" }).last().hover();
  await page
    .getByRole("menuitem", { name: t("إجراءات الاعتماد") })
    .last()
    .waitFor();
  await page
    .getByRole("menuitem", { name: t("سجل الاعتماد") })
    .last()
    .scrollIntoViewIfNeeded();
  await shot(page, "09-admin-popup-blocks", [
    page.getByRole("menuitem", { name: t("إجراءات الاعتماد") }).last(),
    page.getByRole("menuitem", { name: t("سجل الاعتماد") }).last(),
  ]);
  await page.mouse.move(5, 880);
  for (const b of [t("إجراءات الاعتماد"), t("سجل الاعتماد")]) {
    await addFrom(page, popup.getByRole("button", { name: "Add block" }).last(), b);
  }
  await popup.getByRole("button", { name: "Add block" }).last().hover();
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.getByText("Associated records", { exact: true }).hover();
  await page
    .getByRole("menuitem", { name: new RegExp(t("البنود")) })
    .last()
    .click();
  await page.mouse.move(5, 880);
  const itemFields = popup.getByRole("button", { name: "Fields" }).last();
  for (const f of [t("الصنف"), t("الكمية"), t("حالة البند")]) {
    await addFrom(page, itemFields, f);
  }
  for (const a of [t("اعتماد المحدد"), t("رفض المحدد")]) {
    await addFrom(page, popup.getByRole("button", { name: "Actions" }).last(), a);
  }
  await expect(popup.getByRole("button", { name: t("اعتماد المحدد") })).toBeVisible();
  await page.goto(ordersUrl);

  // A page with the requests list.
  approvalsUrl = await createPage(page, t("الاعتمادات"));
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Add block" }).first().hover();
  await page
    .getByRole("menuitem", { name: t("طلبات الاعتماد") })
    .last()
    .waitFor();
  await page
    .getByRole("menuitem", { name: t("طلبات الاعتماد") })
    .last()
    .scrollIntoViewIfNeeded();
  await shot(page, "10-admin-requests-block", [
    page.getByRole("menuitem", { name: t("طلبات الاعتماد") }).last(),
  ]);
  await page
    .getByRole("menuitem", { name: t("طلبات الاعتماد") })
    .last()
    .click();
  await page.mouse.move(5, 880);
  await expect(page.getByTestId("mhd-requests-list")).toBeVisible();
  await toggleEditor(page);
  await close();
});

test("a store keeper submits an LPO", async ({ browser }) => {
  // Someone who is not an initiator of the project cannot.
  const other = await as(browser, "mostafa");
  await other.page.goto(ordersUrl);
  await lpoRow(other.page, "LPO-0451")
    .getByRole("button", { name: t("إرسال للاعتماد") })
    .click();
  await expect(other.page.getByTestId("mhd-submit-dialog")).toBeVisible();
  await shot(other.page, "11-submit-not-allowed", [other.page.getByTestId("mhd-submit-dialog")]);
  await other.close();

  const { page, close } = await as(browser, "iman");
  await page.goto(ordersUrl);
  const row = lpoRow(page, "LPO-0451");
  await row.getByRole("button", { name: t("إرسال للاعتماد") }).click();
  const dialog = page.getByTestId("mhd-submit-dialog");
  await page.getByTestId("mhd-submit-comment").fill(t("مطلوب للصبّة القادمة يوم الأحد"));
  await shot(page, "12-submit-dialog", [
    dialog.locator(".ant-radio-wrapper").first(),
    page.getByTestId("mhd-submit-comment"),
    page.getByTestId("mhd-submit-confirm"),
  ]);
  await page.getByTestId("mhd-submit-confirm").click();
  await expect(row.getByTestId("mhd-status-tag")).toHaveText(t("قيد المراجعة"));
  await shot(page, "13-orders-in-review", [row.getByTestId("mhd-status-tag")]);
  await close();
});

test("the site engineer approves from the requests list and the request page", async ({
  browser,
}) => {
  const { page, close } = await as(browser, "mostafa");
  await page.goto(approvalsUrl);
  const list = page.getByTestId("mhd-requests-list");
  await expect(list).toContainText("LPO-0451");
  await shot(page, "14-requests-list", [
    list.locator(".ant-tabs-tab").first(),
    list.locator("tbody tr", { hasText: "LPO-0451" }),
  ]);
  await list.locator("tbody tr", { hasText: "LPO-0451" }).click();
  await page.waitForURL(/\/admin\/mhd-approvals\/requests\/\d+$/);
  requestId = Number(page.url().split("/").pop());
  await expect(page.getByTestId("mhd-step-turns")).toBeVisible();
  await shot(page, "15-request-page", [
    page.getByTestId("mhd-step-turns"),
    page.getByTestId("mhd-action-approve"),
  ]);
  await page.getByTestId("mhd-action-approve").click();
  await page.locator(".ant-modal:visible textarea").fill(t("الكميات مطابقة للمقايسة"));
  await shot(page, "16-approve-dialog", [page.locator(".ant-modal:visible textarea")]);
  await page.getByTestId("mhd-action-confirm").click();
  await expect(page.getByTestId("mhd-turn-2")).toHaveAttribute("data-state", "now");
  await close();
});

test("cost control rejects one item and approves the rest in the record popup", async ({
  browser,
}) => {
  const { page, close } = await as(browser, "amira");
  await page.goto(ordersUrl);
  await lpoRow(page, "LPO-0451").getByRole("button", { name: "View" }).click();
  const popup = page.locator(".ant-drawer").last();
  await expect(popup.getByTestId("mhd-review-status").first()).toHaveText(t("قيد المراجعة"));
  const items = popup.locator(".ant-table").last();
  const item = (name: string) => items.locator("tbody tr", { hasText: name }).first();
  await selectRow(item(t("سلك رباط")));
  await popup.getByRole("button", { name: t("رفض المحدد") }).click();
  await page.getByTestId("mhd-bulk-comment").fill(t("متوفر في مخزن الموقع"));
  await shot(page, "17-reject-selected", [page.getByTestId("mhd-bulk-dialog")]);
  await page.getByTestId("mhd-bulk-confirm").click();
  await expect(item(t("سلك رباط"))).toContainText(t("مرفوض"));
  await selectRow(item(t("حديد تسليح 16 مم")));
  await selectRow(item(t("حديد تسليح 12 مم")));
  await popup.getByRole("button", { name: t("اعتماد المحدد") }).click();
  await page.getByTestId("mhd-bulk-confirm").click();
  await expect(popup.getByTestId("mhd-turn-3").first()).toHaveAttribute("data-state", "now");
  await shot(page, "18-record-popup", [
    popup.getByTestId("mhd-review-actions").first(),
    items,
    popup.getByTestId("mhd-timeline").first(),
  ]);
  await close();
});

test("the project manager approves; the LPO ends partially approved", async ({ browser }) => {
  const { page, close } = await as(browser, "ahmed");
  await page.goto(`/admin/mhd-approvals/requests/${requestId}`);
  await page.getByTestId("mhd-action-approve").click();
  await page.getByTestId("mhd-action-confirm").click();
  await expect(page.getByTestId("mhd-review-status")).toHaveText(t("معتمد جزئيًا"));
  await shot(page, "19-request-completed", [
    page.getByTestId("mhd-review-status"),
    page.getByTestId("mhd-request-page").locator(".ant-card").last(),
  ]);
  await close();

  const iman = await as(browser, "iman");
  await iman.page.goto(approvalsUrl);
  const list = iman.page.getByTestId("mhd-requests-list");
  await list.getByRole("tab", { name: t("طلباتي") }).click();
  await expect(list).toContainText(t("معتمد جزئيًا"));
  await shot(iman.page, "20-my-requests", [list.getByRole("tab", { name: t("طلباتي") })]);
  await iman.close();
});
