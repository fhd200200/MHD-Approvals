import type { MetadataField, ProcessInput, ProcessRow } from "../api";

/** Operators the server accepts for step conditions. */
export const OPERATORS = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "notIn",
  "empty",
  "notEmpty",
] as const;
export type Operator = (typeof OPERATORS)[number];

/** Operators that take no value, and those that take a list. */
export const NO_VALUE: readonly Operator[] = ["empty", "notEmpty"];
export const LIST_VALUE: readonly Operator[] = ["in", "notIn"];

const NUMERIC = new Set([
  "integer",
  "bigInt",
  "float",
  "double",
  "decimal",
  "real",
  "number",
  "sort",
]);

/** What the form edits: flat, string-based fields that antd inputs work with. */
export interface FormValues {
  title: string;
  description?: string;
  collectionName?: string;
  mode: "record" | "items";
  itemsField?: string;
  titleField?: string;
  initiatorUserIds: string[];
  initiatorRoles: string[];
  steps: FormStep[];
  notificationChannel?: string;
  lockAfterApproval: boolean;
  enabled: boolean;
}

export interface FormStep {
  id: string;
  title: string;
  agreement: "all" | "any";
  reviewerSource: "users" | "field";
  reviewerIds: string[];
  reviewerField?: string;
  conditions: Array<{ field?: string; operator: Operator; value?: string }>;
}

let counter = 0;
/** A step id that is unique within a process (letters, digits, `-`, `_`). */
export function newStepId(existing: string[] = []): string {
  for (;;) {
    counter += 1;
    const id = `step_${Date.now().toString(36)}${counter}`;
    if (!existing.includes(id)) return id;
  }
}

export function emptyStep(existing: string[] = []): FormStep {
  return {
    id: newStepId(existing),
    title: "",
    agreement: "all",
    reviewerSource: "users",
    reviewerIds: [],
    conditions: [],
  };
}

export function emptyForm(): FormValues {
  return {
    title: "",
    mode: "record",
    initiatorUserIds: [],
    initiatorRoles: [],
    steps: [emptyStep()],
    lockAfterApproval: true,
    enabled: true,
  };
}

function valueToText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}

/** A saved process as form values (nulls become empty, ids become strings). */
export function toFormValues(row: ProcessRow): FormValues {
  return {
    title: row.title,
    description: row.description ?? undefined,
    collectionName: row.collectionName,
    mode: row.mode,
    itemsField: row.itemsField ?? undefined,
    titleField: row.titleField,
    initiatorUserIds: (row.initiators?.userIds ?? []).map(String),
    initiatorRoles: row.initiators?.roleNames ?? [],
    steps: row.steps.map((s) => ({
      id: s.id,
      title: s.title,
      agreement: s.agreement,
      reviewerSource: s.reviewerField ? "field" : "users",
      reviewerIds: (s.reviewerIds ?? []).map(String),
      reviewerField: s.reviewerField,
      conditions: (s.conditions ?? []).map((c) => ({
        field: c.field,
        operator: c.operator as Operator,
        value: valueToText(c.value),
      })),
    })),
    notificationChannel: row.notificationChannel ?? undefined,
    lockAfterApproval: row.lockAfterApproval,
    enabled: row.enabled,
  };
}

function convert(text: string, field: MetadataField | undefined): string | number | boolean {
  const trimmed = text.trim();
  if (field && NUMERIC.has(field.type) && trimmed !== "" && !Number.isNaN(Number(trimmed))) {
    return Number(trimmed);
  }
  if (field?.type === "boolean" && (trimmed === "true" || trimmed === "false")) {
    return trimmed === "true";
  }
  return trimmed;
}

const blankToUndefined = (value: string | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

/**
 * Form values as the server's process definition. Condition values are typed by the
 * field (numbers for numeric fields, lists for `in` / `notIn`); only the reviewer
 * source the user chose is sent.
 */
export function toProcessInput(values: FormValues, fields: MetadataField[]): ProcessInput {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const description = blankToUndefined(values.description);
  return {
    title: values.title.trim(),
    ...(description ? { description } : {}),
    collectionName: values.collectionName ?? "",
    mode: values.mode,
    ...(values.mode === "items" && values.itemsField ? { itemsField: values.itemsField } : {}),
    titleField: values.titleField ?? "",
    initiators: { userIds: values.initiatorUserIds, roleNames: values.initiatorRoles },
    steps: values.steps.map((s) => ({
      id: s.id,
      title: s.title.trim(),
      agreement: s.agreement,
      reviewerIds: s.reviewerSource === "users" ? s.reviewerIds : [],
      ...(s.reviewerSource === "field" && s.reviewerField
        ? { reviewerField: s.reviewerField }
        : {}),
      conditions: s.conditions
        .filter((c) => c.field)
        .map((c) => {
          const field = byName.get(c.field as string);
          if (NO_VALUE.includes(c.operator))
            return { field: c.field as string, operator: c.operator };
          if (LIST_VALUE.includes(c.operator)) {
            const items = (c.value ?? "")
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean)
              .map((v) => convert(v, field) as string | number);
            return { field: c.field as string, operator: c.operator, value: items };
          }
          return {
            field: c.field as string,
            operator: c.operator,
            value: convert(c.value ?? "", field),
          };
        }),
    })),
    lockAfterApproval: values.lockAfterApproval,
    ...(values.notificationChannel ? { notificationChannel: values.notificationChannel } : {}),
    enabled: values.enabled,
  };
}

/** Fields of a collection that can serve as each setting (the server validates again). */
export function fieldChoices(fields: MetadataField[]) {
  const scalar = fields.filter((f) => !f.target);
  return {
    titleFields: scalar.filter((f) => !["json", "jsonb", "password"].includes(f.type)),
    itemsFields: fields.filter((f) => f.type === "hasMany"),
    reviewerFields: fields.filter(
      (f) =>
        f.target === "users" &&
        ["belongsTo", "belongsToMany", "hasMany", "hasOne"].includes(f.type),
    ),
    conditionFields: scalar,
  };
}
