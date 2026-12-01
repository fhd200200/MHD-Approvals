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
  numberFormat?: string;
  lockAfterApproval: boolean;
  customPage: boolean;
  enabled: boolean;
}

export interface FormStep {
  id: string;
  title: string;
  agreement: "all" | "any";
  /** Fixed users, a user field on the record, or both (the engine combines them). */
  reviewerSource: "users" | "field" | "both";
  reviewerIds: string[];
  reviewerField?: string;
  /** `value` for single-value operators; `values` (one entry per item) for `in` / `notIn`. */
  conditions: Array<{ field?: string; operator: Operator; value?: string; values?: string[] }>;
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

/** The channel a new process uses: the first in-app channel, else none. */
export function defaultChannel(
  channels: Array<{ name: string; type: string }>,
): string | undefined {
  return channels.find((c) => c.type === "in-app-message")?.name;
}

export function emptyForm(notificationChannel?: string): FormValues {
  return {
    title: "",
    ...(notificationChannel ? { notificationChannel } : {}),
    mode: "record",
    initiatorUserIds: [],
    initiatorRoles: [],
    steps: [emptyStep()],
    lockAfterApproval: true,
    customPage: false,
    enabled: true,
  };
}

/**
 * Operators offered for a field. JSON values cannot be compared (only `empty` /
 * `notEmpty` work), and the server takes no lists of booleans.
 */
export function operatorsFor(fieldType: string | undefined): readonly Operator[] {
  if (fieldType === "json" || fieldType === "jsonb") return NO_VALUE;
  if (fieldType === "boolean") return OPERATORS.filter((op) => !LIST_VALUE.includes(op));
  return OPERATORS;
}

function conditionToForm(c: { field: string; operator: string; value?: unknown }) {
  const operator = c.operator as Operator;
  if (Array.isArray(c.value)) return { field: c.field, operator, values: c.value.map(String) };
  return {
    field: c.field,
    operator,
    value: c.value === undefined || c.value === null ? undefined : String(c.value),
  };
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
      reviewerSource: s.reviewerField ? (s.reviewerIds?.length ? "both" : "field") : "users",
      reviewerIds: (s.reviewerIds ?? []).map(String),
      reviewerField: s.reviewerField,
      conditions: (s.conditions ?? []).map(conditionToForm),
    })),
    notificationChannel: row.notificationChannel ?? undefined,
    numberFormat: row.numberFormat ?? undefined,
    lockAfterApproval: row.lockAfterApproval,
    customPage: row.customPage ?? false,
    enabled: row.enabled,
  };
}

function convertListItem(text: string, field: MetadataField | undefined): string | number {
  const trimmed = text.trim();
  if (field && NUMERIC.has(field.type) && trimmed !== "" && !Number.isNaN(Number(trimmed))) {
    return Number(trimmed);
  }
  return trimmed;
}

function convert(text: string, field: MetadataField | undefined): string | number | boolean {
  const trimmed = text.trim();
  if (field?.type === "boolean" && (trimmed === "true" || trimmed === "false")) {
    return trimmed === "true";
  }
  return convertListItem(trimmed, field);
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
      reviewerIds: s.reviewerSource !== "field" ? s.reviewerIds : [],
      ...(s.reviewerSource !== "users" && s.reviewerField
        ? { reviewerField: s.reviewerField }
        : {}),
      conditions: s.conditions
        .filter((c) => c.field)
        .map((c) => {
          const field = byName.get(c.field as string);
          if (NO_VALUE.includes(c.operator))
            return { field: c.field as string, operator: c.operator };
          if (LIST_VALUE.includes(c.operator)) {
            const items = (c.values ?? [])
              .filter((v) => v.trim() !== "")
              .map((v) => convertListItem(v, field));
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
    ...(values.numberFormat?.trim() ? { numberFormat: values.numberFormat.trim() } : {}),
    customPage: values.customPage,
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
