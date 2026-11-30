import type { Collection, Database, Field } from "@nocobase/database";
import { ApprovalError } from "./engine";
import { INTERNAL_PREFIX } from "./schema";
import type { ProcessInput } from "./validation";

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

/** Associations to load so that reviewer fields and conditions can be evaluated. */
export function appendsFor(db: Database, collectionName: string, paths: string[]): string[] {
  const appends = new Set<string>();
  for (const path of paths) {
    for (const append of resolvePath(db, collectionName, path).appends) appends.add(append);
  }
  return [...appends];
}

/** Plain, non-sensitive field values of a record — the audit snapshot. */
export function snapshotOf(collection: Collection, record: Data): Data {
  const snapshot: Data = {};
  for (const field of collection.fields.values()) {
    if (isAssociation(field) || isSensitive(field)) continue;
    if (field.name in record) snapshot[field.name] = record[field.name];
  }
  return snapshot;
}

export function isSingleAssociation(field: Field | undefined): boolean {
  return !!field && SINGLE_ASSOCIATIONS.has(field.type);
}
