import type { AmendmentDiff } from "../api";
import type { SnapshotField } from "../../shared/fields";

export type LineKind = "added" | "removed" | "changed";

/** One cell of a line: its value, and for a changed value the one it replaced. */
export interface DiffCell {
  value: unknown;
  changed: boolean;
  before?: unknown;
}

export interface DiffLineRow {
  key: string;
  kind: LineKind;
  cells: Record<string, DiffCell>;
}

export interface DiffView {
  record: Array<{ field: SnapshotField; before: unknown; after: unknown }>;
  /** The lines' fields that have a value in at least one shown line, in the collection's order. */
  lineFields: SnapshotField[];
  lines: DiffLineRow[];
  /** Nothing the reader may see changed. */
  empty: boolean;
}

const fieldOf = (fields: SnapshotField[], name: string): SnapshotField =>
  fields.find((f) => f.name === name) ?? { name, title: name, interface: null, type: "unknown" };

/** Compares line keys as numbers when both are numbers, else as text. */
function byKey(a: string, b: string): number {
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return a.localeCompare(b);
}

/**
 * An amendment's changes as rows to show: the record's changed fields, and the lines that
 * were added, removed or changed, in key order. A changed line shows all its values, with
 * the changed ones marked and their old value kept.
 */
export function diffView(diff: AmendmentDiff): DiffView {
  const recordFields = diff.fields.record;
  const record = diff.record.map((c) => ({
    field: fieldOf(recordFields, c.field),
    before: c.before,
    after: c.after,
  }));

  const lines: DiffLineRow[] = [];
  const plain = (values: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(values).map(([k, v]) => [k, { value: v, changed: false } as DiffCell]),
    );
  for (const l of diff.lines?.added ?? []) {
    lines.push({ key: l.key, kind: "added", cells: plain(l.values) });
  }
  for (const l of diff.lines?.removed ?? []) {
    lines.push({ key: l.key, kind: "removed", cells: plain(l.values) });
  }
  for (const l of diff.lines?.changed ?? []) {
    const cells = plain(l.values);
    for (const c of l.changes) {
      cells[c.field] = { value: c.after, changed: true, before: c.before };
    }
    lines.push({ key: l.key, kind: "changed", cells });
  }
  lines.sort((a, b) => byKey(a.key, b.key));

  const used = new Set(lines.flatMap((l) => Object.keys(l.cells)));
  const lineFields = diff.fields.lines.filter((f) => used.has(f.name));

  return { record, lineFields, lines, empty: record.length === 0 && lines.length === 0 };
}
