import { describe, expect, it } from "vitest";
import type { MetadataField, ProcessRow } from "../../api";
import {
  cancelGuardChoices,
  defaultChannel,
  emptyForm,
  emptyStep,
  fieldChoices,
  isComparable,
  ITEM_STATUS_VALUES,
  missingStatusChoices,
  operatorsFor,
  resultChoices,
  statusFieldDefinition,
  STATUS_VALUES,
  toFormValues,
  toProcessInput,
  writableChoices,
} from "../form";

const field = (name: string, type: string, target: string | null = null): MetadataField => ({
  name,
  type,
  interface: null,
  title: name,
  target,
});

const fields = [
  field("code", "string"),
  field("total", "double"),
  field("urgent", "boolean"),
  field("data", "json"),
  field("manager", "belongsTo", "users"),
  field("watchers", "belongsToMany", "users"),
  field("department", "belongsTo", "departments"),
  field("lines", "hasMany", "orderLines"),
];

const row: ProcessRow = {
  id: 3,
  title: "Purchase order",
  description: null,
  collectionName: "orders",
  mode: "items",
  itemsField: "lines",
  titleField: "code",
  initiators: { userIds: [7], roleNames: ["staff"] },
  steps: [
    {
      id: "manager",
      title: "Manager",
      agreement: "all",
      reviewerIds: [],
      reviewerField: "manager",
    },
    {
      id: "finance",
      title: "Finance",
      agreement: "any",
      reviewerIds: ["8", 9],
      conditions: [
        { field: "total", operator: "gte", value: 1000 },
        { field: "code", operator: "in", value: ["A", "B"] },
      ],
    },
  ],
  lockAfterApproval: true,
  notificationChannel: null,
  customPage: true,
  enabled: true,
  revision: 4,
};

describe("process form conversion", () => {
  it("round-trips a saved process", () => {
    const form = toFormValues(row);
    expect(form.description).toBeUndefined();
    expect(form.notificationChannel).toBeUndefined();
    expect(form.initiatorUserIds).toEqual(["7"]);
    expect(form.steps[0]!.reviewerSource).toBe("field");
    expect(form.steps[1]!.reviewerIds).toEqual(["8", "9"]);
    expect(form.steps[1]!.conditions[1]!.values).toEqual(["A", "B"]);

    expect(toProcessInput(form, fields)).toEqual({
      title: "Purchase order",
      collectionName: "orders",
      mode: "items",
      itemsField: "lines",
      titleField: "code",
      initiators: { userIds: ["7"], roleNames: ["staff"] },
      steps: [
        {
          id: "manager",
          title: "Manager",
          agreement: "all",
          reviewerIds: [],
          reviewerField: "manager",
          conditions: [],
        },
        {
          id: "finance",
          title: "Finance",
          agreement: "any",
          reviewerIds: ["8", "9"],
          conditions: [
            { field: "total", operator: "gte", value: 1000 },
            { field: "code", operator: "in", value: ["A", "B"] },
          ],
        },
      ],
      lockAfterApproval: true,
      customPage: true,
      enabled: true,
    });
  });

  it("keeps fixed reviewers together with a reviewer field", () => {
    const saved = structuredClone(row);
    saved.steps[0] = { ...saved.steps[0]!, reviewerIds: ["5"], reviewerField: "manager" };
    const form = toFormValues(saved);
    expect(form.steps[0]!.reviewerSource).toBe("both");
    const step = toProcessInput(form, fields).steps[0]!;
    expect(step.reviewerIds).toEqual(["5"]);
    expect(step.reviewerField).toBe("manager");
  });

  it("keeps commas inside list values", () => {
    const saved = structuredClone(row);
    saved.steps[1]!.conditions = [
      { field: "code", operator: "in", value: ["North, East", "West"] },
    ];
    const form = toFormValues(saved);
    expect(form.steps[1]!.conditions[0]).toEqual({
      field: "code",
      operator: "in",
      values: ["North, East", "West"],
    });
    expect(toProcessInput(form, fields).steps[1]!.conditions).toEqual([
      { field: "code", operator: "in", value: ["North, East", "West"] },
    ]);
  });

  it("offers no list operators for boolean fields", () => {
    expect(operatorsFor("boolean")).not.toContain("in");
    expect(operatorsFor("boolean")).not.toContain("notIn");
    expect(operatorsFor("string")).toContain("in");
    expect(operatorsFor("json")).toEqual(["empty", "notEmpty"]);
  });

  it("sends only the chosen reviewer source and drops the items field for whole records", () => {
    const form = toFormValues(row);
    form.mode = "record";
    form.steps[0]!.reviewerSource = "users";
    form.steps[0]!.reviewerIds = ["5"];
    const input = toProcessInput(form, fields);
    expect(input.itemsField).toBeUndefined();
    expect(input.steps[0]).toEqual({
      id: "manager",
      title: "Manager",
      agreement: "all",
      reviewerIds: ["5"],
      conditions: [],
    });
  });

  it("types condition values by field and operator", () => {
    const form = emptyForm();
    form.steps[0]!.conditions = [
      { field: "total", operator: "gt", value: " 10.5 " },
      { field: "total", operator: "in", values: ["1", " 2", "", "3"] },
      { field: "urgent", operator: "in", values: ["true"] },
      { field: "urgent", operator: "eq", value: "true" },
      { field: "code", operator: "eq", value: "007" },
      { field: "code", operator: "empty", value: "ignored" },
      { operator: "eq", value: "no field" },
    ];
    expect(toProcessInput(form, fields).steps[0]!.conditions).toEqual([
      { field: "total", operator: "gt", value: 10.5 },
      { field: "total", operator: "in", value: [1, 2, 3] },
      { field: "urgent", operator: "in", value: ["true"] },
      { field: "urgent", operator: "eq", value: true },
      { field: "code", operator: "eq", value: "007" },
      { field: "code", operator: "empty" },
    ]);
  });

  it("creates unique, valid step ids", () => {
    const a = emptyStep();
    const b = emptyStep([a.id]);
    expect(a.id).not.toBe(b.id);
    expect(a.id).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
  });

  it("offers suitable fields for each setting", () => {
    const choices = fieldChoices(fields);
    expect(choices.titleFields.map((f) => f.name)).toEqual(["code", "total", "urgent"]);
    expect(choices.itemsFields.map((f) => f.name)).toEqual(["lines"]);
    expect(choices.reviewerFields.map((f) => f.name)).toEqual(["manager", "watchers"]);
    expect(choices.conditionFields.map((f) => f.name)).toEqual(["code", "total", "urgent", "data"]);
  });
});

describe("default notification channel", () => {
  it("uses the first in-app channel for a new process", () => {
    const channels = [
      { name: "mail", type: "email" },
      { name: "inbox", type: "in-app-message" },
      { name: "inbox2", type: "in-app-message" },
    ];
    expect(defaultChannel(channels)).toBe("inbox");
    expect(emptyForm(defaultChannel(channels)).notificationChannel).toBe("inbox");
    expect(defaultChannel([{ name: "mail", type: "email" }])).toBeUndefined();
    expect(emptyForm()).not.toHaveProperty("notificationChannel");
  });
});

describe("approval matrix in the form", () => {
  const matrixRow: ProcessRow = {
    ...row,
    mode: "record",
    itemsField: null,
    matrix: {
      collectionName: "approvalMatrix",
      userField: "user",
      typeField: "approvalType",
      typeValue: "LPO",
      matches: [{ matrixField: "project", recordField: "project" }],
      activeField: "isActive",
      orderField: "approvalOrder",
    },
    steps: [
      {
        id: "cm",
        title: "Cost manager",
        agreement: "all",
        reviewerIds: [],
        fromMatrix: true,
        whenEmpty: "skip",
      },
    ],
  };

  it("round-trips the matrix and the steps that use it", () => {
    const form = toFormValues(matrixRow);
    expect(form.useMatrix).toBe(true);
    expect(form.steps[0]).toMatchObject({
      reviewerSource: "matrix",
      whenEmpty: "skip",
    });
    const input = toProcessInput(form, fields);
    expect(input.matrix).toEqual(matrixRow.matrix);
    expect(input.steps[0]).toEqual({
      id: "cm",
      title: "Cost manager",
      agreement: "all",
      reviewerIds: [],
      fromMatrix: true,
      whenEmpty: "skip",
      conditions: [],
    });
  });

  it("sends no matrix when it is off, and only the chosen reviewer source", () => {
    const form = toFormValues(matrixRow);
    const off = toProcessInput({ ...form, useMatrix: false }, fields);
    expect(off).not.toHaveProperty("matrix");
    const users = toProcessInput(
      {
        ...form,
        steps: [
          { ...form.steps[0]!, reviewerSource: "users", reviewerIds: ["4"], whenEmpty: "fail" },
        ],
      },
      fields,
    );
    expect(users.steps[0]).toEqual({
      id: "cm",
      title: "Cost manager",
      agreement: "all",
      reviewerIds: ["4"],
      conditions: [],
    });
  });

  it("leaves out an incomplete document type and empty matches", () => {
    const form = toFormValues(matrixRow);
    const input = toProcessInput(
      {
        ...form,
        matrix: { ...form.matrix, typeValue: "  ", matches: [{ matrixField: "project" }] },
      },
      fields,
    );
    expect(input.matrix).not.toHaveProperty("typeField");
    expect(input.matrix?.matches).toEqual([]);
  });

  it("takes the initiators from the matrix when its participation field is set", () => {
    const withInitiators: ProcessRow = {
      ...matrixRow,
      initiators: { userIds: [1], roleNames: ["staff"] },
      matrix: {
        ...matrixRow.matrix!,
        participationField: "participation",
        initiatorValue: "initiator",
      },
    };
    const form = toFormValues(withInitiators);
    expect(form.matrix).toMatchObject({
      participationField: "participation",
      initiatorValue: "initiator",
    });
    const input = toProcessInput(form, fields);
    expect(input.matrix).toEqual(withInitiators.matrix);
    // Fixed initiators no longer apply: they are cleared.
    expect(input.initiators).toEqual({ userIds: [], roleNames: [] });

    // Without the value (or with the matrix off), the fixed initiators are kept.
    const partial = toProcessInput(
      { ...form, matrix: { ...form.matrix, initiatorValue: " " } },
      fields,
    );
    // The field without a value reaches the server, which refuses it (never silently open).
    expect(partial.matrix).toHaveProperty("participationField", "participation");
    expect(partial.matrix).not.toHaveProperty("initiatorValue");
    expect(partial.initiators).toEqual({ userIds: ["1"], roleNames: ["staff"] });
    expect(toProcessInput({ ...form, useMatrix: false }, fields).initiators).toEqual({
      userIds: ["1"],
      roleNames: ["staff"],
    });
  });
});

describe("isComparable", () => {
  it("offers plain fields and many-to-one links, not JSON or lists", () => {
    expect(isComparable({ type: "string", target: null })).toBe(true);
    expect(isComparable({ type: "integer", target: null })).toBe(true);
    expect(isComparable({ type: "belongsTo", target: "projects" })).toBe(true);
    for (const type of ["json", "jsonb", "array", "set"]) {
      expect(isComparable({ type, target: null })).toBe(false);
    }
    expect(isComparable({ type: "hasMany", target: "lines" })).toBe(false);
  });
});

describe("approval status field in the form", () => {
  it("is sent when chosen and left out when empty", () => {
    const values = toFormValues({ ...row, statusField: "approval_status" });
    expect(values.statusField).toBe("approval_status");
    expect(toProcessInput(values, fields).statusField).toBe("approval_status");
    expect("statusField" in toProcessInput({ ...values, statusField: undefined }, fields)).toBe(
      false,
    );
    expect(toFormValues({ ...row, statusField: null }).statusField).toBeUndefined();
  });

  it("offers text and select fields only", () => {
    expect(fieldChoices(fields).statusFields.map((f) => f.name)).toEqual(["code"]);
  });

  it("names the statuses a select field has no choice for", () => {
    const select = {
      ...field("state", "string"),
      enum: [
        { value: "approved", label: "OK" },
        { value: "rejected", label: "No" },
      ],
    };
    expect(missingStatusChoices(select)).toEqual([
      "in_review",
      "partially_approved",
      "returned",
      "withdrawn",
      "cancelled",
      "in_amendment",
    ]);
    // A process that does not allow amendments never writes "in_amendment".
    expect(missingStatusChoices(select, STATUS_VALUES, ["in_amendment"])).not.toContain(
      "in_amendment",
    );
    expect(ITEM_STATUS_VALUES).not.toContain("in_amendment");
    expect(missingStatusChoices(field("note", "string"))).toEqual([]);
    expect(missingStatusChoices(undefined)).toEqual([]);
  });

  it("defines a select field with a labelled choice per status", () => {
    const def = statusFieldDefinition("Status", (s) => s.toUpperCase());
    expect(def).toMatchObject({ name: "approval_status", type: "string", interface: "select" });
    const choices = (def.uiSchema as { enum: Array<{ value: string; label: string }> }).enum;
    expect(choices.map((c) => c.value)).toEqual([...STATUS_VALUES]);
    expect(choices[1]).toEqual({ value: "approved", label: "APPROVED" });
  });
});

describe("cancel guard in the form", () => {
  const collections = [
    { name: "orders", title: "Orders", fields: [field("customer", "belongsTo", "customers")] },
    {
      name: "receipts",
      title: "Receipts",
      fields: [
        field("order", "belongsTo", "orders"),
        field("orders", "belongsToMany", "orders"),
        field("note", "string"),
      ],
    },
    { name: "returns", title: "Returns", fields: [field("order", "belongsTo", "orders")] },
  ];

  it("offers the many-to-one fields of other collections that point to the collection", () => {
    expect(cancelGuardChoices(collections, "orders").map((c) => c.value)).toEqual([
      "receipts.order",
      "returns.order",
    ]);
    expect(cancelGuardChoices(collections, undefined)).toEqual([]);
  });

  it("goes to the server as collection and field, and back", () => {
    const form = { ...emptyForm(), collectionName: "orders", titleField: "code" };
    form.steps[0]!.reviewerIds = ["1"];
    const input = toProcessInput({ ...form, cancelGuard: "receipts.order" }, fields);
    expect(input.cancelGuard).toEqual({ collectionName: "receipts", field: "order" });
    expect(toProcessInput(form, fields)).not.toHaveProperty("cancelGuard");
    const row = { ...input, id: 1, revision: 1 } as unknown as ProcessRow;
    expect(toFormValues(row).cancelGuard).toBe("receipts.order");
    expect(toFormValues({ ...row, cancelGuard: null }).cancelGuard).toBeUndefined();
  });
});

describe("locks in the form", () => {
  const record: ProcessRow = { ...row, mode: "record", itemsField: null };
  const lineFields = [field("qty", "integer"), field("received", "integer")];

  it("sends writable fields with typed values, and leaves empty settings out", () => {
    const values = {
      ...toFormValues(record),
      linesField: "lines",
      writableRecord: [
        { field: "code", values: [] },
        { field: "total", values: ["5", " "] },
        { field: undefined, values: [] },
      ],
      writableLines: [{ field: "received", values: [] }],
    };
    expect(toProcessInput(values, fields, lineFields).lockExceptions).toEqual({
      record: [{ field: "code" }, { field: "total", values: [5] }],
      lines: [{ field: "received" }],
    });
    // Without lines, only the record's are sent.
    expect(
      toProcessInput({ ...values, linesField: undefined }, fields, lineFields).lockExceptions,
    ).toEqual({ record: [{ field: "code" }, { field: "total", values: [5] }], lines: [] });
    const empty = toProcessInput(toFormValues(record), fields);
    expect(empty).not.toHaveProperty("lockExceptions");
    expect(empty).not.toHaveProperty("resultFields");
    expect(empty).not.toHaveProperty("linesField");
  });

  it("reads and sends result fields, typed by the field", () => {
    const values = toFormValues({
      ...record,
      lockExceptions: { record: [{ field: "total", values: [5] }], lines: [] },
      resultFields: [
        { when: "approved", field: "code", value: "ok" },
        { when: "cancelled", field: "urgent", value: false },
      ],
    });
    expect(values.writableRecord).toEqual([{ field: "total", values: ["5"] }]);
    expect(values.resultFields).toEqual([
      { when: "approved", field: "code", value: "ok" },
      { when: "cancelled", field: "urgent", value: "false" },
    ]);
    expect(toProcessInput(values, fields).resultFields).toEqual([
      { when: "approved", field: "code", value: "ok" },
      { when: "cancelled", field: "urgent", value: false },
    ]);
  });

  it("offers plain fields and many-to-one links, not keys or computed values", () => {
    const list = [
      ...fields,
      { ...field("id", "bigInt"), interface: "id" },
      field("doubled", "formula"),
      field("updatedAt", "updatedAt"),
      field("approval_status", "string"),
    ];
    expect(writableChoices(list, ["approval_status"]).map((f) => f.name)).toEqual([
      "code",
      "total",
      "urgent",
      "data",
      "manager",
      "department",
    ]);
    expect(resultChoices(list).map((f) => f.name)).toEqual([
      "code",
      "total",
      "urgent",
      "approval_status",
    ]);
  });
});

describe("amendments in the form", () => {
  const record: ProcessRow = { ...row, mode: "record", itemsField: null };

  it("reads the lines from the old setting and sends them with the process", () => {
    const values = toFormValues({
      ...record,
      amendment: { linesField: "lines", revisionField: "rev" },
    });
    expect(values).toMatchObject({
      amendment: true,
      linesField: "lines",
      revisionField: "rev",
      keepApprovedLines: true,
    });
    const input = toProcessInput(values, fields);
    expect(input.linesField).toBe("lines");
    expect(input.amendment).toEqual({ revisionField: "rev" });
  });

  it("sends fixed fields, and approved lines only when they may be deleted", () => {
    const values = {
      ...toFormValues(record),
      amendment: true,
      linesField: "lines",
      fixedFields: ["department"],
      keepApprovedLines: false,
    };
    expect(toProcessInput(values, fields).amendment).toEqual({
      fixedFields: ["department"],
      keepApprovedLines: false,
    });
    expect(
      toFormValues({ ...record, amendment: { keepApprovedLines: false } }).keepApprovedLines,
    ).toBe(false);
  });

  it("sends an empty setting when only turned on, and none when off", () => {
    const values = toFormValues(record);
    expect(values.amendment).toBe(false);
    expect("amendment" in toProcessInput(values, fields)).toBe(false);
    expect(toProcessInput({ ...values, amendment: true }, fields).amendment).toEqual({});
  });

  it("is never sent for a line items process", () => {
    const values = { ...toFormValues(row), amendment: true, revisionField: "rev" };
    expect("amendment" in toProcessInput(values, fields)).toBe(false);
  });

  it("offers integer fields for the revision number", () => {
    const choices = fieldChoices([
      field("rev", "integer"),
      field("big", "bigInt"),
      { ...field("id", "bigInt"), interface: "id" },
      field("total", "double"),
    ]);
    expect(choices.revisionFields.map((f) => f.name)).toEqual(["rev", "big"]);
  });
});
