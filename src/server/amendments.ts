import type { Collection, Database, Model, Transaction } from "@nocobase/database";
import { ApprovalError } from "./engine";
import { amendmentLines, isSensitive, primaryKey } from "./metadata";

type Data = Record<string, unknown>;

/** A process's amendment setting (mode "record"). */
export interface AmendmentSetting {
  /** The process's lines field (see `ProcessInput.linesField`). */
  linesField?: string;
  revisionField?: string;
  /** Fields of the record that an amendment may not change. */
  fixedFields?: string[];
  /** Lines of the approved version may not be removed (unless false). */
  keepApprovedLines?: boolean;
}

/** The lines of a stored version, in key order. Their link to the record is not stored. */
export interface StoredLines {
  collectionName: string;
  /** The column of a line that holds the record's key, and that key. */
  foreignKey: string;
  parentValue: string;
  rows: Array<{ key: string; values: Data }>;
}

/**
 * A record and its lines as stored values: every column, foreign keys included, except the
 * primary key, timestamps and authors, values NocoBase computes (formula fields), sensitive
 * fields and the fields the plugin writes itself (status and revision).
 */
export interface StoredVersion {
  record: Data;
  lines: StoredLines | null;
  /** The record's field that the lines came through (read again for the amended version). */
  linesField?: string;
}

const SKIPPED_TYPES = new Set(["formula", "createdAt", "updatedAt", "createdBy", "updatedBy"]);
const SKIPPED_NAMES = new Set(["createdAt", "updatedAt", "createdById", "updatedById"]);

/** The columns of a collection that a stored version keeps. */
function storedColumns(collection: Collection, exclude: ReadonlySet<string>): string[] {
  const pk = primaryKey(collection);
  return Object.keys(collection.model.getAttributes()).filter((attribute) => {
    if (attribute === pk || exclude.has(attribute) || SKIPPED_NAMES.has(attribute)) return false;
    const field = collection.getField(attribute);
    return !field || (!SKIPPED_TYPES.has(field.type) && !isSensitive(field));
  });
}

function stored(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  return value === undefined ? null : value;
}

function valuesOf(row: Model, columns: string[]): Data {
  const values: Data = {};
  for (const column of columns) values[column] = stored(row.get(column));
  return values;
}

/**
 * Whether two stored values are the same: numbers by value ("10.00" and 10 are equal),
 * dates by instant, anything else by its JSON.
 */
export function sameStored(a: unknown, b: unknown): boolean {
  const x = stored(a);
  const y = stored(b);
  if (x === null || y === null) return x === y;
  const number = (v: unknown) =>
    typeof v === "number" || typeof v === "bigint" || (typeof v === "string" && v.trim() !== "")
      ? Number(v)
      : Number.NaN;
  if (
    (typeof x === "number" || typeof y === "number") &&
    Number.isFinite(number(x)) &&
    Number.isFinite(number(y))
  ) {
    return number(x) === number(y);
  }
  if (typeof x === "string" && typeof y === "string") {
    if (x === y) return true;
    // Decimal columns come back as text: "10.00" and "10.0" are the same amount.
    const numeric = /^-?\d+(\.\d+)?$/;
    if (numeric.test(x) && numeric.test(y)) return Number(x) === Number(y);
    const dx = Date.parse(x);
    const dy = Date.parse(y);
    return /^\d{4}-\d{2}-\d{2}T/.test(x) && /^\d{4}-\d{2}-\d{2}T/.test(y) && dx === dy;
  }
  return JSON.stringify(x) === JSON.stringify(y);
}

/** The stored values of `values` that differ from the row's. */
function differing(row: Model, values: Data, columns: ReadonlySet<string>): Data {
  const changed: Data = {};
  for (const [column, value] of Object.entries(values)) {
    if (!columns.has(column)) continue; // A field deleted since.
    if (!sameStored(row.get(column), value)) changed[column] = value;
  }
  return changed;
}

export interface VersionTarget {
  collectionName: string;
  sourceKey: string;
  setting: AmendmentSetting;
  /** Fields the plugin writes itself (status, revision): never stored or restored. */
  own: ReadonlySet<string>;
}

/**
 * Reads the record and its lines as a stored version, with row locks held until the
 * transaction ends (unless `lock` is false: a plain read, for showing the changes).
 */
export async function readVersion(
  db: Database,
  target: VersionTarget,
  transaction: Transaction,
  lock = true,
): Promise<StoredVersion> {
  const locking = lock ? { lock: transaction.LOCK.UPDATE } : {};
  const collection = db.getCollection(target.collectionName);
  if (!collection) throw new ApprovalError("SOURCE_FORBIDDEN", "The record does not exist.");
  const pk = primaryKey(collection);
  const record = await collection.model.findOne({
    where: { [pk]: target.sourceKey },
    transaction,
    ...locking,
  });
  if (!record) throw new ApprovalError("SOURCE_FORBIDDEN", "The record does not exist.");
  const version: StoredVersion = {
    record: valuesOf(record, storedColumns(collection, target.own)),
    lines: null,
  };
  if (target.setting.linesField) {
    const link = amendmentLines(db, collection.name, target.setting.linesField);
    const parentValue = record.get(link.sourceKey);
    const linePk = primaryKey(link.collection);
    const rows = await link.collection.model.findAll({
      where: { [link.foreignKey]: parentValue },
      order: [[linePk, "ASC"]],
      transaction,
      ...locking,
    });
    const columns = storedColumns(link.collection, new Set([link.foreignKey]));
    version.linesField = target.setting.linesField;
    version.lines = {
      collectionName: link.collection.name,
      foreignKey: link.foreignKey,
      parentValue: String(parentValue),
      rows: rows.map((row) => ({ key: String(row.get(linePk)), values: valuesOf(row, columns) })),
    };
  }
  return version;
}

/**
 * Writes a stored version back, through the repositories (hooks and workflows run, formula
 * fields are computed again): the record's values, lines added since removed, lines changed
 * since set back, lines removed since created again with their key. Only values that differ
 * are written. Any failure (a workflow or a rule that refuses a write) is RESTORE_FAILED:
 * the caller's transaction is rolled back.
 */
export async function restoreVersion(
  db: Database,
  collectionName: string,
  sourceKey: string,
  version: StoredVersion,
  transaction: Transaction,
): Promise<void> {
  try {
    await restore(db, collectionName, sourceKey, version, transaction);
  } catch (error) {
    if (error instanceof ApprovalError && error.code === "RESTORE_FAILED") throw error;
    const why = error instanceof Error ? error.message : String(error);
    throw new ApprovalError(
      "RESTORE_FAILED",
      `The record could not be set back to its approved version: ${why}`,
      { cause: why },
    );
  }
}

async function restore(
  db: Database,
  collectionName: string,
  sourceKey: string,
  version: StoredVersion,
  transaction: Transaction,
): Promise<void> {
  const fail = (why: string): never => {
    throw new ApprovalError(
      "RESTORE_FAILED",
      `The record could not be set back to its approved version: ${why}`,
    );
  };
  const collection = db.getCollection(collectionName);
  if (!collection) return fail("its collection no longer exists.");
  const pk = primaryKey(collection);
  const record = await collection.model.findOne({
    where: { [pk]: sourceKey },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!record) return fail("the record no longer exists.");
  const changed = differing(
    record,
    version.record,
    new Set(Object.keys(collection.model.getAttributes())),
  );
  if (Object.keys(changed).length > 0) {
    await db.getRepository(collectionName).update({
      filterByTk: sourceKey,
      values: changed,
      transaction,
    });
  }

  const lines = version.lines;
  if (!lines) return;
  const target = db.getCollection(lines.collectionName);
  if (!target) return fail(`the lines collection "${lines.collectionName}" no longer exists.`);
  const linePk = primaryKey(target);
  const columns = new Set(Object.keys(target.model.getAttributes()));
  const current = await target.model.findAll({
    where: { [lines.foreignKey]: lines.parentValue },
    order: [[linePk, "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const byKey = new Map(current.map((row) => [String(row.get(linePk)), row]));
  const wanted = new Set(lines.rows.map((row) => row.key));
  const repository = db.getRepository(lines.collectionName);
  const added = [...byKey.keys()].filter((key) => !wanted.has(key));
  if (added.length > 0) await repository.destroy({ filterByTk: added, transaction });
  for (const { key, values } of lines.rows) {
    const row = byKey.get(key);
    if (row) {
      const diff = differing(row, values, columns);
      if (Object.keys(diff).length > 0) {
        await repository.update({ filterByTk: key, values: diff, transaction });
      }
      continue;
    }
    const kept = Object.fromEntries(Object.entries(values).filter(([c]) => columns.has(c)));
    // Moved to another record since: brought back. Removed: created again with its key.
    const moved = await target.model.findOne({
      where: { [linePk]: key },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (moved) {
      await repository.update({
        filterByTk: key,
        values: { ...kept, [lines.foreignKey]: lines.parentValue },
        transaction,
      });
    } else {
      await repository.create({
        values: { ...kept, [linePk]: key, [lines.foreignKey]: lines.parentValue },
        transaction,
      });
    }
  }
}

/** One value that changed: by column, as stored. */
export interface ColumnChange {
  column: string;
  before: unknown;
  after: unknown;
}

export interface VersionDiff {
  record: ColumnChange[];
  lines: {
    collectionName: string;
    added: Array<{ key: string; values: Data }>;
    removed: Array<{ key: string; values: Data }>;
    changed: Array<{ key: string; values: Data; changes: ColumnChange[] }>;
  } | null;
}

function changes(before: Data, after: Data): ColumnChange[] {
  const columns = new Set([...Object.keys(before), ...Object.keys(after)]);
  const result: ColumnChange[] = [];
  for (const column of columns) {
    // A column only one side has (a field added or deleted in between) is not a change.
    if (!(column in before) || !(column in after)) continue;
    if (!sameStored(before[column], after[column])) {
      result.push({ column, before: before[column], after: after[column] });
    }
  }
  return result;
}

/** What changed between two stored versions, by column. */
export function diffVersions(before: StoredVersion, after: StoredVersion): VersionDiff {
  const diff: VersionDiff = { record: changes(before.record, after.record), lines: null };
  const lines = after.lines ?? before.lines;
  if (!lines) return diff;
  const old = new Map((before.lines?.rows ?? []).map((r) => [r.key, r.values]));
  const now = new Map((after.lines?.rows ?? []).map((r) => [r.key, r.values]));
  diff.lines = { collectionName: lines.collectionName, added: [], removed: [], changed: [] };
  for (const [key, values] of now) {
    const was = old.get(key);
    if (!was) {
      diff.lines.added.push({ key, values });
      continue;
    }
    const c = changes(was, values);
    if (c.length > 0) diff.lines.changed.push({ key, values, changes: c });
  }
  for (const [key, values] of old) {
    if (!now.has(key)) diff.lines.removed.push({ key, values });
  }
  return diff;
}
