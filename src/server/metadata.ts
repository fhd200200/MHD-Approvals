import type { Collection, Database, Field } from "@nocobase/database";
import { ApprovalError } from "./engine";
import { INTERNAL_PREFIX } from "./schema";
import type { ProcessInput } from "./validation";
import { isBusinessField, type SnapshotField } from "../shared/fields";

type Data = Record<string, unknown>;

const SYSTEM_COLLECTIONS = new Set([
  "apiKeys",
  "asyncTasks",
  "attachments",
  "issuedTokens",
  "tokenBlacklist",
]);

const ASSOCIATIONS = new Set(["belongsTo", "hasOne", "hasMany", "belongsToMany", "belongsToArray"]);
const SINGLE_ASSOCIATIONS = new Set(["belongsTo", "hasOne"]);
const SENSITIVE_TYPES = new Set(["password"]);
/** Fields whose values are objects or lists: they cannot be matched by value. */
const STRUCTURED_TYPES = new Set(["json", "jsonb", "array", "set"]);
const SENSITIVE_NAME = /(password|passwd|secret|token|salt|hash|apikey|api_key|credential)/i;

/** A business collection created in the Collection Manager with a single primary key. */
export function isSourceCollection(collection: Collection | undefined): collection is Collection {
  if (!collection) return false;
  const { name, options } = collection;
  return (
    options.loadedFromCollectionManager === true &&
    options.hidden !== true &&
    options.dataCategory !== "system" &&
    !SYSTEM_COLLECTIONS.has(name) &&
    !name.startsWith(INTERNAL_PREFIX) &&
    collection.model.primaryKeyAttributes.length === 1
  );
}

export function primaryKey(collection: Collection): string {
  return collection.model.primaryKeyAttribute;
}

export function isAssociation(field: Field | undefined): boolean {
  return !!field && ASSOCIATIONS.has(field.type);
}

export function isSensitive(field: Field): boolean {
  return (
    SENSITIVE_TYPES.has(field.type) ||
    field.options.hidden === true ||
    SENSITIVE_NAME.test(field.name)
  );
}

function requireSource(db: Database, name: string): Collection {
  const collection = db.getCollection(name);
  if (!isSourceCollection(collection)) {
    throw new ApprovalError(
      "INVALID_PROCESS",
      `"${name}" is not a business collection with a single primary key.`,
    );
  }
  return collection;
}

interface ResolvedPath {
  /** Association prefixes that must be appended to load this path. */
  appends: string[];
  /** True when the path passes through a to-many association (it can yield several values). */
  toMany: boolean;
  last: Field;
}

/** Walks a dot path through associations. Every segment must be a real field. */
export function resolvePath(db: Database, collectionName: string, path: string): ResolvedPath {
  let collection = db.getCollection(collectionName);
  const parts = path.split(".");
  const appends: string[] = [];
  let toMany = false;
  let field: Field | undefined;
  for (const [index, part] of parts.entries()) {
    field = collection?.getField(part);
    if (!field || isSensitive(field)) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        `Field "${path}" does not exist on "${collectionName}".`,
      );
    }
    if (isAssociation(field)) {
      appends.push(parts.slice(0, index + 1).join("."));
      if (!isSingleAssociation(field)) toMany = true;
      collection = db.getCollection(field.target as string);
    } else if (index < parts.length - 1) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        `Field "${path}" does not exist on "${collectionName}".`,
      );
    }
  }
  return { appends, toMany, last: field as Field };
}

export interface Binding {
  collectionName: string;
  /** Items association (mode "items"). */
  items?: {
    field: string;
    collectionName: string;
    /** Column on the item that references the parent. */
    foreignKey: string;
    /** Column on the parent that the foreign key points to. */
    sourceKey: string;
  };
}

export function bindingOf(
  db: Database,
  process: Pick<ProcessInput, "collectionName" | "mode" | "itemsField">,
): Binding {
  const binding: Binding = { collectionName: process.collectionName };
  if (process.mode === "items" && process.itemsField) {
    const field = db.getCollection(process.collectionName)?.getField(process.itemsField);
    if (field) {
      binding.items = {
        field: process.itemsField,
        collectionName: field.target as string,
        foreignKey: field.options.foreignKey as string,
        sourceKey:
          (field.options.sourceKey as string) ??
          primaryKey(db.getCollection(process.collectionName)),
      };
    }
  }
  return binding;
}

/** Checks a process definition against the current database metadata. */
export function validateProcess(db: Database, input: ProcessInput): void {
  const source = requireSource(db, input.collectionName);
  const titleField = source.getField(input.titleField);
  if (!titleField || isAssociation(titleField) || isSensitive(titleField)) {
    throw new ApprovalError(
      "INVALID_PROCESS",
      `Title field "${input.titleField}" must be a plain field.`,
    );
  }
  if (input.mode === "items") {
    const field = source.getField(input.itemsField as string);
    if (field?.type !== "hasMany") {
      throw new ApprovalError(
        "INVALID_PROCESS",
        "The items field must be a one-to-many association.",
      );
    }
    requireSource(db, field.target as string);
  }
  validateMatrix(db, input);
  validateStatusField(source, input);
  validateItemStatusField(db, source, input);
  if (input.cancelGuard) cancelGuardBinding(db, input.collectionName, input.cancelGuard);
  validateAmendment(db, source, input);
  validateLocking(db, source, input);
  for (const step of input.steps) {
    if (step.reviewerField) {
      const { last } = resolvePath(db, input.collectionName, step.reviewerField);
      if (isAssociation(last) && last.target !== "users") {
        throw new ApprovalError(
          "INVALID_PROCESS",
          `Reviewer field "${step.reviewerField}" must point to users.`,
        );
      }
    }
    for (const condition of step.conditions) {
      const { last, toMany } = resolvePath(db, input.collectionName, condition.field);
      if (toMany) {
        throw new ApprovalError(
          "INVALID_PROCESS",
          `Condition field "${condition.field}" goes through a to-many association; use a field of the record or of a single related record.`,
        );
      }
      if (isAssociation(last)) {
        throw new ApprovalError(
          "INVALID_PROCESS",
          `Condition field "${condition.field}" must be a plain field.`,
        );
      }
    }
  }
}

/**
 * The item status field (mode "items"): a text or select field of the items, nullable, not a
 * key, a unique field or the items' link to the record.
 */
function validateItemStatusField(db: Database, source: Collection, input: ProcessInput): void {
  const name = input.itemStatusField;
  if (!name) return;
  const fail = (why: string): never => {
    throw new ApprovalError("INVALID_PROCESS", `Item status field "${name}" ${why}`);
  };
  if (input.mode !== "items") fail("needs the line items mode.");
  const link = source.getField(input.itemsField as string);
  const items = db.getCollection(link?.target as string);
  if (!items) return fail("needs the items field.");
  const field = items.getField(name);
  if (!field) fail(`is not a field of "${items.name}".`);
  const f = field as Field;
  if (name === link?.options.foreignKey) fail("cannot be the items' link to the record.");
  if (f.type !== "string" || isSensitive(f) || isAssociation(f)) {
    fail("must be a single line text or select field.");
  }
  if (f.options.primaryKey || f.options.unique || name === primaryKey(items)) {
    fail("cannot be a key or a unique field.");
  }
  if (f.options.allowNull === false) fail("must accept empty values (it cannot be required).");
}

/**
 * The status field: a text or select field of the record that nothing else uses. The
 * plugin owns its value (see `StatusWriter`), so it cannot be a field the process reads.
 */
function validateStatusField(source: Collection, input: ProcessInput): void {
  const name = input.statusField;
  if (!name) return;
  const field = source.getField(name);
  const fail = (why: string) => {
    throw new ApprovalError("INVALID_PROCESS", `Status field "${name}" ${why}`);
  };
  if (!field) fail(`is not a field of "${source.name}".`);
  const f = field as Field;
  if (f.type !== "string" || isSensitive(f) || isAssociation(f)) {
    fail("must be a single line text or select field.");
  }
  if (f.options.primaryKey || f.options.unique || name === primaryKey(source)) {
    fail("cannot be a key or a unique field.");
  }
  // New records start without a status (the guard drops a value they are given), so the
  // field must accept empty values.
  if (f.options.allowNull === false) fail("must accept empty values (it cannot be required).");
  const used = new Set<string>([input.titleField]);
  for (const step of input.steps) {
    if (step.reviewerField) used.add(step.reviewerField.split(".")[0] as string);
    for (const c of step.conditions) used.add(c.field.split(".")[0] as string);
  }
  for (const match of input.matrix?.matches ?? []) used.add(match.recordField);
  if (used.has(name)) fail("is used by the process (title, reviewers, conditions or matrix).");
}

/** The lines an amendment keeps with the record: a one-to-many field of the record. */
export function amendmentLines(
  db: Database,
  sourceName: string,
  linesField: string,
): { collection: Collection; foreignKey: string; sourceKey: string } {
  const source = db.getCollection(sourceName);
  const field = source?.getField(linesField);
  const lines = db.getCollection(field?.target as string);
  if (field?.type !== "hasMany" || !isSourceCollection(lines) || lines.name === sourceName) {
    throw new ApprovalError(
      "INVALID_PROCESS",
      `Lines "${linesField}" must be a one-to-many field of "${sourceName}".`,
    );
  }
  return {
    collection: lines,
    foreignKey: field.options.foreignKey as string,
    sourceKey: (field.options.sourceKey as string | undefined) ?? primaryKey(source),
  };
}

/**
 * Amendments (mode "record"): the lines field (see `amendmentLines`) and the revision field,
 * a whole-number field of the record that is not a key and that the process does not read.
 */
function validateAmendment(db: Database, source: Collection, input: ProcessInput): void {
  const amendment = input.amendment;
  if (!amendment) return;
  const fail = (why: string): never => {
    throw new ApprovalError("INVALID_PROCESS", `Amendments: ${why}`);
  };
  if (input.mode !== "record") fail("only whole-record approvals can be amended.");
  for (const fixed of amendment.fixedFields ?? []) {
    writableColumn(source, fixed, ownedFields(input), "Amendments: fixed field");
  }
  const name = amendment.revisionField;
  if (!name) return;
  const field = source.getField(name);
  if (!field || !["integer", "bigInt"].includes(field.type) || isSensitive(field)) {
    fail(`the revision field "${name}" must be a whole-number field of "${source.name}".`);
  }
  const f = field as Field;
  if (f.options.primaryKey || f.options.unique || name === primaryKey(source)) {
    fail("the revision field cannot be a key or a unique field.");
  }
  if (f.options.allowNull === false) fail("the revision field must accept empty values.");
  const used = new Set<string>([input.titleField]);
  for (const step of input.steps) {
    if (step.reviewerField) used.add(step.reviewerField.split(".")[0] as string);
    for (const c of step.conditions) used.add(c.field.split(".")[0] as string);
  }
  for (const match of input.matrix?.matches ?? []) used.add(match.recordField);
  if (used.has(name)) fail("the revision field is used by the process.");
}

/** Fields the plugin writes itself on the record and its items: no one else may set them. */
function ownedFields(input: ProcessInput): Set<string> {
  return new Set(
    [input.statusField, input.itemStatusField, input.amendment?.revisionField].filter(
      (f): f is string => !!f,
    ),
  );
}

/**
 * The column a setting names on a collection: a plain field's own, or a many-to-one field's
 * foreign key. Not a key, a sensitive field, a to-many field or a field the plugin writes.
 */
export function writableColumn(
  collection: Collection,
  name: string,
  owned: ReadonlySet<string>,
  what: string,
): string {
  const fail = (why: string): never => {
    throw new ApprovalError("INVALID_PROCESS", `${what} "${name}" ${why}`);
  };
  const field = collection.getField(name);
  if (!field) return fail(`is not a field of "${collection.name}".`);
  if (isSensitive(field)) fail("cannot be a sensitive field.");
  if (name === primaryKey(collection) || field.options.primaryKey) fail("cannot be the key.");
  if (owned.has(name)) fail("is written by the approval process itself.");
  if (field.type === "belongsTo") {
    const fk = field.options.foreignKey as string | undefined;
    if (!fk) fail("has no foreign key.");
    if (owned.has(fk as string)) fail("is written by the approval process itself.");
    return fk as string;
  }
  if (isAssociation(field)) fail("must be a plain or many-to-one field.");
  if (field.type === "formula") fail("is computed: it can always change.");
  return name;
}

/** The lines (mode "record") or items (mode "items") that are locked with the record. */
export function lockedLines(
  db: Database,
  input: Pick<ProcessInput, "collectionName" | "mode" | "itemsField" | "linesField">,
): { collection: Collection; foreignKey: string; sourceKey: string } | null {
  if (input.mode === "items") {
    const items = bindingOf(db, input).items;
    if (!items) return null;
    return {
      collection: db.getCollection(items.collectionName),
      foreignKey: items.foreignKey,
      sourceKey: items.sourceKey,
    };
  }
  return input.linesField ? amendmentLines(db, input.collectionName, input.linesField) : null;
}

/**
 * The lines field, the fields still writable while locked, and the fields the result of a
 * request sets: all must fit the database.
 */
function validateLocking(db: Database, source: Collection, input: ProcessInput): void {
  const linesField = input.linesField ?? input.amendment?.linesField;
  if (linesField) amendmentLines(db, source.name, linesField);
  const owned = ownedFields(input);
  const exceptions = input.lockExceptions;
  for (const item of exceptions?.record ?? []) {
    const column = writableColumn(source, item.field, owned, "Writable field");
    if (item.values && column !== item.field) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        `Writable field "${item.field}": allowed values are for plain fields only.`,
      );
    }
  }
  if (exceptions?.lines.length) {
    const lines = lockedLines(db, { ...input, linesField });
    if (!lines) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        "Writable line fields need the lines field (or the line items field).",
      );
    }
    for (const item of exceptions.lines) {
      const column = writableColumn(lines.collection, item.field, owned, "Writable line field");
      if (column === lines.foreignKey) {
        throw new ApprovalError(
          "INVALID_PROCESS",
          `Writable line field "${item.field}" links the line to the record: lines cannot move.`,
        );
      }
      if (item.values && column !== item.field) {
        throw new ApprovalError(
          "INVALID_PROCESS",
          `Writable line field "${item.field}": allowed values are for plain fields only.`,
        );
      }
    }
  }
  for (const result of input.resultFields ?? []) {
    const column = writableColumn(source, result.field, owned, "Result field");
    if (column !== result.field) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        `Result field "${result.field}" must be a plain field.`,
      );
    }
  }
}

/**
 * The cancel guard's collection and the column that holds the record's key: a many-to-one
 * field of another collection that points to the process's collection by its primary key.
 * Throws INVALID_PROCESS when the setting does not (or no longer) fit the database.
 */
export function cancelGuardBinding(
  db: Database,
  sourceName: string,
  guard: { collectionName: string; field: string },
): { collection: Collection; foreignKey: string } {
  const fail = (why: string): never => {
    throw new ApprovalError("INVALID_PROCESS", `Cancel guard: ${why}`);
  };
  const source = db.getCollection(sourceName);
  const collection = db.getCollection(guard.collectionName);
  if (!isSourceCollection(source) || !isSourceCollection(collection)) {
    return fail(`"${guard.collectionName}" is not a collection that can be used.`);
  }
  if (collection.name === source.name) fail("choose another collection than the process's.");
  const field = collection.getField(guard.field);
  const targetKey = (field?.options.targetKey as string | undefined) ?? primaryKey(source);
  if (
    field?.type !== "belongsTo" ||
    field.target !== source.name ||
    targetKey !== primaryKey(source)
  ) {
    fail(
      `"${guard.field}" must be a many-to-one field of "${collection.name}" that points to "${source.name}".`,
    );
  }
  return { collection, foreignKey: (field as Field).options.foreignKey as string };
}

/**
 * A field of the matrix or the record that can be compared by value: plain (not JSON or a
 * list), or belongs-to. A record's JSON value would reach the matrix query as a filter.
 */
function requireComparable(collection: Collection, fieldName: string, what: string): Field {
  const field = collection.getField(fieldName);
  if (
    !field ||
    isSensitive(field) ||
    STRUCTURED_TYPES.has(field.type) ||
    (isAssociation(field) && field.type !== "belongsTo")
  ) {
    throw new ApprovalError(
      "INVALID_PROCESS",
      `${what} "${fieldName}" must be a plain or many-to-one field of "${collection.name}".`,
    );
  }
  return field;
}

/** Checks the approval matrix settings against the matrix collection and the source. */
export function validateMatrix(db: Database, input: ProcessInput): void {
  const m = input.matrix;
  if (!m) return;
  const table = requireSource(db, m.collectionName);
  const source = requireSource(db, input.collectionName);
  const user = table.getField(m.userField);
  if (!user || !isAssociation(user) || user.target !== "users") {
    throw new ApprovalError(
      "INVALID_PROCESS",
      `The matrix's user field "${m.userField}" must point to users.`,
    );
  }
  if (m.typeField) requireComparable(table, m.typeField, "The document type field");
  if (m.activeField && table.getField(m.activeField)?.type !== "boolean") {
    throw new ApprovalError(
      "INVALID_PROCESS",
      `The matrix's active field "${m.activeField}" must be a checkbox.`,
    );
  }
  if (m.orderField) requireComparable(table, m.orderField, "The order field");
  if (m.participationField) {
    requireComparable(table, m.participationField, "The participation field");
  }
  for (const match of m.matches) {
    requireComparable(table, match.matrixField, "The matrix field");
    requireComparable(source, match.recordField, "The record field");
  }
}

/** Associations to load so that reviewer fields and conditions can be evaluated. */
export function appendsFor(db: Database, collectionName: string, paths: string[]): string[] {
  const appends = new Set<string>();
  for (const path of paths) {
    for (const append of resolvePath(db, collectionName, path).appends) appends.add(append);
  }
  return [...appends];
}

/** The title field of a collection, when it is a readable plain field. */
export function titleFieldOf(collection: Collection | undefined): string | null {
  const name = collection?.options.titleField as string | undefined;
  const field = name ? collection?.getField(name) : undefined;
  if (!field || isAssociation(field) || isSensitive(field)) return null;
  return field.name;
}

/**
 * Single associations (belongs to / has one) of a collection whose target has a title
 * field: the snapshot keeps the related record's key and title, as `{ key, title }`.
 */
export function titledAssociations(collection: Collection): Field[] {
  return [...collection.fields.values()].filter(
    (field) =>
      isSingleAssociation(field) &&
      !isSensitive(field) &&
      titleFieldOf(collection.db.getCollection(field.target as string)) !== null,
  );
}

/**
 * Plain, non-sensitive field values of a record — the audit snapshot. Loaded single
 * associations are kept as `{ key, title }` of the related record.
 */
export function snapshotOf(collection: Collection, record: Data): Data {
  const snapshot: Data = {};
  for (const field of collection.fields.values()) {
    if (isSensitive(field)) continue;
    if (isAssociation(field)) {
      const related = record[field.name] as Data | null | undefined;
      if (!isSingleAssociation(field) || related === undefined) continue;
      const target = collection.db.getCollection(field.target as string);
      const title = titleFieldOf(target);
      if (!target || !title) continue;
      snapshot[field.name] =
        related === null ? null : { key: related[primaryKey(target)], title: related[title] };
      continue;
    }
    if (field.name in record) snapshot[field.name] = record[field.name];
  }
  return snapshot;
}

/**
 * The fields of a snapshot that a person would want to see, in the collection's order,
 * with their titles and choices: business fields only (no ids, timestamps, authors,
 * foreign keys or sort fields). Values of fields deleted since are listed last, by name.
 */
export function snapshotFields(
  collection: Collection | undefined,
  keys: Iterable<string>,
): SnapshotField[] {
  const present = new Set(keys);
  const fields: SnapshotField[] = [];
  for (const field of collection?.fields.values() ?? []) {
    const options = field.options;
    if (!present.delete(field.name) || isSensitive(field)) continue;
    if (
      !isBusinessField({
        name: field.name,
        type: field.type,
        interface: options.interface as string | undefined,
        primaryKey: options.primaryKey === true,
        isForeignKey: options.isForeignKey === true,
        hidden: options.hidden === true,
      })
    ) {
      continue;
    }
    const uiSchema = (options.uiSchema ?? {}) as { title?: unknown; enum?: unknown };
    const info: SnapshotField = {
      name: field.name,
      title: typeof uiSchema.title === "string" && uiSchema.title ? uiSchema.title : field.name,
      interface: (options.interface as string | undefined) ?? null,
      type: field.type,
    };
    if (Array.isArray(uiSchema.enum)) {
      info.enum = (uiSchema.enum as Array<Data>)
        .filter((o) => o && typeof o === "object" && "value" in o)
        .map((o) => ({
          value: o.value,
          label: String(o.label ?? o.value),
          ...(typeof o.color === "string" ? { color: o.color } : {}),
        }));
    }
    fields.push(info);
  }
  // Only fields listed by a snapshot that this collection no longer has.
  return [
    ...fields,
    ...[...present].map((name) => ({ name, title: name, interface: null, type: "unknown" })),
  ];
}

export function isSingleAssociation(field: Field | undefined): boolean {
  return !!field && SINGLE_ASSOCIATIONS.has(field.type);
}
