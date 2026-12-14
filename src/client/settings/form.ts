import type {
  Agreement,
  CancelGuard,
  LockExceptions,
  MetadataField,
  ProcessInput,
  ProcessMatrix,
  ProcessRow,
  RecordStatus,
  RequestStatus,
  ResultField,
  WritableField,
} from "../api";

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
  /** Approval matrix (process-wide); a step can then take its reviewers from it. */
  useMatrix: boolean;
  matrix: FormMatrix;
  lockAfterApproval: boolean;
  customPage: boolean;
  /** The record's field that holds the latest request's status (written by the plugin). */
  statusField?: string;
  /** Line items mode: the items' field kept set to each item's status. */
  itemStatusField?: string;
  /** Cancel guard as "collection.field" (names have no dots), see `cancelGuardChoices`. */
  cancelGuard?: string;
  /** Record mode: the record's has-many field whose rows are locked (and amended) with it. */
  linesField?: string;
  /** Fields still writable while locked: of the record, and of its lines (or items). */
  writableRecord: FormWritable[];
  writableLines: FormWritable[];
  /** Fields set when a request is approved or cancelled. */
  resultFields: FormResult[];
  /** Approved records may be amended (record mode). */
  amendment: boolean;
  /** The record's integer field set to the revision number when an amendment is approved. */
  revisionField?: string;
  /** Fields of the record that cannot change during an amendment. */
  fixedFields: string[];
  /** The approved lines can be changed but not deleted during an amendment. */
  keepApprovedLines: boolean;
  enabled: boolean;
}

/** A writable field as the form edits it: any value when `values` is empty. */
export interface FormWritable {
  field?: string;
  values: string[];
}

export interface FormResult {
  when: "approved" | "cancelled";
  field?: string;
  value?: string;
}

export interface FormMatrix {
  collectionName?: string;
  userField?: string;
  typeField?: string;
  typeValue?: string;
  matches: Array<{ matrixField?: string; recordField?: string }>;
  activeField?: string;
  orderField?: string;
  /** Initiators from the matrix: rows whose participation field holds `initiatorValue`. */
  participationField?: string;
  initiatorValue?: string;
}

const emptyMatrix = (): FormMatrix => ({ matches: [] });

export interface FormStep {
  id: string;
  title: string;
  agreement: Agreement;
  /** Fixed users, a user field on the record, both (combined), or the approval matrix. */
  reviewerSource: "users" | "field" | "both" | "matrix";
  /** When no reviewer is found: refuse the submission, or skip the step. */
  whenEmpty?: "fail" | "skip";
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
    whenEmpty: "fail",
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
    writableRecord: [],
    writableLines: [],
    resultFields: [],
    amendment: false,
    fixedFields: [],
    keepApprovedLines: true,
    useMatrix: false,
    matrix: emptyMatrix(),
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
      reviewerSource: s.fromMatrix
        ? "matrix"
        : s.reviewerField
          ? s.reviewerIds?.length
            ? "both"
            : "field"
          : "users",
      reviewerIds: (s.reviewerIds ?? []).map(String),
      reviewerField: s.reviewerField,
      whenEmpty: s.whenEmpty ?? "fail",
      conditions: (s.conditions ?? []).map(conditionToForm),
    })),
    notificationChannel: row.notificationChannel ?? undefined,
    numberFormat: row.numberFormat ?? undefined,
    useMatrix: !!row.matrix,
    matrix: row.matrix
      ? {
          collectionName: row.matrix.collectionName,
          userField: row.matrix.userField,
          typeField: row.matrix.typeField,
          typeValue: row.matrix.typeValue === undefined ? undefined : String(row.matrix.typeValue),
          matches: row.matrix.matches ?? [],
          activeField: row.matrix.activeField,
          orderField: row.matrix.orderField,
          participationField: row.matrix.participationField,
          initiatorValue:
            row.matrix.initiatorValue === undefined ? undefined : String(row.matrix.initiatorValue),
        }
      : emptyMatrix(),
    lockAfterApproval: row.lockAfterApproval,
    customPage: row.customPage ?? false,
    statusField: row.statusField ?? undefined,
    itemStatusField: row.itemStatusField ?? undefined,
    cancelGuard: row.cancelGuard
      ? `${row.cancelGuard.collectionName}.${row.cancelGuard.field}`
      : undefined,
    linesField: row.linesField ?? row.amendment?.linesField ?? undefined,
    writableRecord: (row.lockExceptions?.record ?? []).map(writableToForm),
    writableLines: (row.lockExceptions?.lines ?? []).map(writableToForm),
    resultFields: (row.resultFields ?? []).map((r) => ({
      when: r.when,
      field: r.field,
      value: String(r.value),
    })),
    amendment: !!row.amendment,
    revisionField: row.amendment?.revisionField ?? undefined,
    fixedFields: row.amendment?.fixedFields ?? [],
    keepApprovedLines: row.amendment?.keepApprovedLines !== false,
    enabled: row.enabled,
  };
}

function writableToForm(w: WritableField): FormWritable {
  return { field: w.field, values: (w.values ?? []).map(String) };
}

/** Writable fields as the server takes them: values typed by the field, empty lists left out. */
function toWritable(list: FormWritable[], fields: MetadataField[]): WritableField[] {
  const byName = new Map(fields.map((f) => [f.name, f]));
  return list
    .filter((w): w is FormWritable & { field: string } => !!w.field)
    .map((w) => {
      const values = w.values
        .filter((v) => v.trim() !== "")
        .map((v) => convertListItem(v, byName.get(w.field)));
      return values.length ? { field: w.field, values } : { field: w.field };
    });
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
export function toProcessInput(
  values: FormValues,
  fields: MetadataField[],
  /** The fields of the lines (or items), to type their writable values. */
  linesFields: MetadataField[] = [],
): ProcessInput {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const description = blankToUndefined(values.description);
  const results: ResultField[] = values.resultFields
    .filter((r): r is FormResult & { field: string } => !!r.field)
    .map((r) => ({
      when: r.when,
      field: r.field,
      value: convert(r.value ?? "", byName.get(r.field)),
    }));
  return {
    title: values.title.trim(),
    ...(description ? { description } : {}),
    collectionName: values.collectionName ?? "",
    mode: values.mode,
    ...(values.mode === "items" && values.itemsField ? { itemsField: values.itemsField } : {}),
    titleField: values.titleField ?? "",
    initiators: usesMatrixInitiators(values)
      ? { userIds: [], roleNames: [] }
      : { userIds: values.initiatorUserIds, roleNames: values.initiatorRoles },
    steps: values.steps.map((s) => ({
      id: s.id,
      title: s.title.trim(),
      agreement: s.agreement,
      reviewerIds: s.reviewerSource === "users" || s.reviewerSource === "both" ? s.reviewerIds : [],
      ...((s.reviewerSource === "field" || s.reviewerSource === "both") && s.reviewerField
        ? { reviewerField: s.reviewerField }
        : {}),
      ...(s.reviewerSource === "matrix" ? { fromMatrix: true } : {}),
      ...(s.whenEmpty === "skip" ? { whenEmpty: "skip" as const } : {}),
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
    ...(values.useMatrix ? { matrix: toMatrixInput(values.matrix) } : {}),
    customPage: values.customPage,
    ...(values.statusField ? { statusField: values.statusField } : {}),
    ...(values.mode === "items" && values.itemStatusField
      ? { itemStatusField: values.itemStatusField }
      : {}),
    ...(values.cancelGuard ? { cancelGuard: parseCancelGuard(values.cancelGuard) } : {}),
    ...(values.mode === "record" && values.linesField ? { linesField: values.linesField } : {}),
    ...lockExceptionsInput(values, fields, linesFields),
    ...(results.length ? { resultFields: results } : {}),
    ...(values.mode === "record" && values.amendment
      ? {
          amendment: {
            ...(values.revisionField ? { revisionField: values.revisionField } : {}),
            ...(values.fixedFields.length ? { fixedFields: values.fixedFields } : {}),
            ...(values.keepApprovedLines ? {} : { keepApprovedLines: false }),
          },
        }
      : {}),
    enabled: values.enabled,
  };
}

/** The fields still writable while locked; the lines' only when the process has lines. */
function lockExceptionsInput(
  values: FormValues,
  fields: MetadataField[],
  linesFields: MetadataField[],
): { lockExceptions?: LockExceptions } {
  const hasLines = values.mode === "items" || !!values.linesField;
  const record = toWritable(values.writableRecord, fields);
  const lines = hasLines ? toWritable(values.writableLines, linesFields) : [];
  return record.length || lines.length ? { lockExceptions: { record, lines } } : {};
}

/** Types NocoBase computes or keeps itself: a lock never counts them, and they cannot be set. */
const AUTOMATIC_TYPES = new Set([
  "formula",
  "createdAt",
  "updatedAt",
  "createdBy",
  "updatedBy",
  "sort",
]);

/**
 * Fields that may stay writable while locked, or be fixed in an amendment: plain fields and
 * many-to-one links, not keys, passwords or values NocoBase computes. The server checks more
 * (fields the process writes, the lines' link to the record).
 */
export function writableChoices(fields: MetadataField[], exclude: Array<string | undefined> = []) {
  const skip = new Set(exclude.filter(Boolean));
  return fields.filter(
    (f) =>
      !skip.has(f.name) &&
      !AUTOMATIC_TYPES.has(f.type) &&
      f.interface !== "id" &&
      f.type !== "password" &&
      (!f.target || f.type === "belongsTo"),
  );
}

/** Fields a request's result can set: plain fields, not keys or computed values. */
export function resultChoices(fields: MetadataField[], exclude: Array<string | undefined> = []) {
  return writableChoices(fields, exclude).filter(
    (f) => !f.target && !["json", "jsonb", "array", "set"].includes(f.type),
  );
}

/**
 * Matrix and record fields compared by value: plain fields (not JSON or lists, which the
 * server refuses) and many-to-one links.
 */
export function isComparable(f: Pick<MetadataField, "type" | "target">): boolean {
  if (f.target) return f.type === "belongsTo";
  return !["json", "jsonb", "array", "set"].includes(f.type);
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
    // Text and select fields (the server also refuses fields the process itself uses).
    statusFields: scalar.filter((f) => f.type === "string"),
    // Integer fields for the revision number (the server refuses keys and used fields).
    revisionFields: scalar.filter(
      (f) => (f.type === "integer" || f.type === "bigInt") && f.interface !== "id",
    ),
  };
}

/** Item status field choices: text and select fields of the items (the server checks more). */
export function itemStatusChoices(itemFields: MetadataField[]): MetadataField[] {
  return itemFields.filter((f) => !f.target && f.type === "string");
}

/** The form's "collection.field" cancel guard as the server takes it. */
export function parseCancelGuard(value: string): CancelGuard {
  const dot = value.indexOf(".");
  return { collectionName: value.slice(0, dot), field: value.slice(dot + 1) };
}

/**
 * Cancel guard choices: many-to-one fields of other collections that point to the process's
 * collection (e.g. the order of a goods receipt). The server checks the key too.
 */
export function cancelGuardChoices(
  collections: Array<{ name: string; title: string; fields: MetadataField[] }>,
  collectionName: string | undefined,
): Array<{ value: string; label: string }> {
  if (!collectionName) return [];
  return collections
    .filter((c) => c.name !== collectionName)
    .flatMap((c) =>
      c.fields
        .filter((f) => f.type === "belongsTo" && f.target === collectionName)
        .map((f) => ({
          value: `${c.name}.${f.name}`,
          label: `${c.title} → ${f.title} (${c.name}.${f.name})`,
        })),
    );
}

/**
 * The values written to the status field, in order. `in_amendment` is written only by
 * processes that allow amending approved records.
 */
export const STATUS_VALUES: readonly RecordStatus[] = [
  "in_review",
  "approved",
  "partially_approved",
  "rejected",
  "returned",
  "withdrawn",
  "cancelled",
  "in_amendment",
];

/** The name of the status field the editor creates. */
export const STATUS_FIELD_NAME = "approval_status";

/**
 * The values written to the item status field, in order: an item is never partially
 * approved. They are request statuses, so they share their labels.
 */
export const ITEM_STATUS_VALUES: readonly RequestStatus[] = STATUS_VALUES.filter(
  (v): v is RequestStatus => v !== "partially_approved" && v !== "in_amendment",
);

/** The name of the item status field the editor creates. */
export const ITEM_STATUS_FIELD_NAME = "item_approval_status";

/**
 * The status values a select field does not offer as choices. They are still stored, but
 * shown as raw values. A text field (no choices) needs none.
 */
export function missingStatusChoices(
  field: MetadataField | undefined,
  values: readonly RecordStatus[] = STATUS_VALUES,
  /** Values the process never writes (`in_amendment` without amendments). */
  unused: readonly RecordStatus[] = [],
): RecordStatus[] {
  if (!field?.enum) return [];
  const offered = new Set(field.enum.map((o) => String(o.value)));
  return values.filter((v) => !offered.has(v) && !unused.includes(v));
}

/** A select field for the collection manager, with a choice (and its label) per status. */
export function statusFieldDefinition(
  title: string,
  label: (status: RecordStatus) => string,
  name = STATUS_FIELD_NAME,
  values: readonly RecordStatus[] = STATUS_VALUES,
): Record<string, unknown> {
  return {
    name,
    type: "string",
    interface: "select",
    uiSchema: {
      type: "string",
      title,
      "x-component": "Select",
      enum: values.map((value) => ({ value, label: label(value) })),
    },
  };
}

/** The matrix settings as the server takes them (empty choices left out). */
export function toMatrixInput(m: FormMatrix): ProcessMatrix {
  const typeValue = m.typeValue?.trim();
  return {
    collectionName: m.collectionName ?? "",
    userField: m.userField ?? "",
    ...(m.typeField && typeValue ? { typeField: m.typeField, typeValue } : {}),
    matches: (m.matches ?? [])
      .filter((x) => x.matrixField && x.recordField)
      .map((x) => ({ matrixField: x.matrixField as string, recordField: x.recordField as string })),
    ...(m.activeField ? { activeField: m.activeField } : {}),
    ...(m.orderField ? { orderField: m.orderField } : {}),
    // A participation field without a value is sent as is, so that the server refuses it
    // rather than the restriction silently disappearing.
    ...(m.participationField ? { participationField: m.participationField } : {}),
    ...(m.participationField && m.initiatorValue?.trim()
      ? { initiatorValue: m.initiatorValue.trim() }
      : {}),
  };
}

/** Whether the form takes the initiators from the approval matrix (fixed ones are then unused). */
export function usesMatrixInitiators(values: Pick<FormValues, "useMatrix" | "matrix">): boolean {
  return (
    values.useMatrix && !!values.matrix.participationField && !!values.matrix.initiatorValue?.trim()
  );
}
