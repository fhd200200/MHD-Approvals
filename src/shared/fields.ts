/**
 * Which fields of a collection are worth showing to a person, and how they are
 * described to the client. Shared by the server (request snapshot) and the client
 * (the default request page).
 */

/** Interfaces of fields NocoBase manages itself: ids, timestamps, authors, sort order. */
export const SYSTEM_INTERFACES = new Set([
  "id",
  "snowflakeId",
  "createdAt",
  "updatedAt",
  "createdBy",
  "updatedBy",
  "sort",
  "tableoid",
  "password",
]);

/** The parts of a field (server `Field.options` or client `CollectionField`) this needs. */
export interface FieldShape {
  name: string;
  type?: string;
  interface?: string | null;
  primaryKey?: boolean;
  isForeignKey?: boolean;
  hidden?: boolean;
}

/**
 * True for a field a person entered or chose: it has an interface (fields without one
 * are internal, such as foreign keys), is not a key, and is not one NocoBase fills in.
 */
export function isBusinessField(field: FieldShape): boolean {
  if (!field.interface || SYSTEM_INTERFACES.has(field.interface)) return false;
  if (field.primaryKey || field.isForeignKey || field.hidden) return false;
  return field.type !== "sort" && field.type !== "password";
}

/** A field of the request snapshot as the client shows it. */
export interface SnapshotField {
  name: string;
  /** The field's title as configured (may be an i18n template such as `{{t("Name")}}`). */
  title: string;
  interface: string | null;
  type: string;
  /** Choices of select-like fields, to show labels instead of stored values. */
  enum?: Array<{ value: unknown; label: string; color?: string }>;
}
