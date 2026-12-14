import type { CollectionOptions } from "@nocobase/database";

/**
 * Internal collections. They are defined directly on the database (not through the
 * Collection Manager), so they never appear in the UI, and the plugin blocks their
 * generic REST resources: all access goes through the `mhdApprovals` actions.
 */
const id = { name: "id", type: "bigInt", autoIncrement: true, primaryKey: true, allowNull: false };
/**
 * Every backup includes the approval data (`required`): the requests, their decisions,
 * timeline and locks are business records, and a backup without them would restore
 * records unlocked and their approvals lost. Only the delivery queue is optional (`log`).
 */
const base = { autoGenId: false, timestamps: true, dumpRules: "required" as const };

export const COLLECTIONS: CollectionOptions[] = [
  {
    ...base,
    name: "mhdApprovalProcesses",
    fields: [
      id,
      { name: "title", type: "string", allowNull: false },
      { name: "description", type: "text" },
      { name: "collectionName", type: "string", allowNull: false },
      { name: "mode", type: "string", allowNull: false },
      { name: "itemsField", type: "string" },
      { name: "titleField", type: "string", allowNull: false },
      { name: "initiators", type: "json", allowNull: false, defaultValue: {} },
      { name: "steps", type: "json", allowNull: false, defaultValue: [] },
      { name: "lockAfterApproval", type: "boolean", allowNull: false, defaultValue: true },
      { name: "notificationChannel", type: "string" },
      // Request page: the page designed in the UI editor instead of the built-in one.
      { name: "customPage", type: "boolean", allowNull: false, defaultValue: false },
      // Request numbers, e.g. "LPO-{YYYY}-{seq:5}" (see shared/numbering).
      { name: "numberFormat", type: "string" },
      // Approval matrix: a collection that lists who reviews what (see ProcessMatrix).
      { name: "matrix", type: "json" },
      // A field of the record that the plugin keeps set to the latest request's status.
      { name: "statusField", type: "string" },
      // A field of the items (mode "items") that the plugin keeps set to each item's status.
      { name: "itemStatusField", type: "string" },
      // Cancelling an approved request is refused while records of this collection point
      // to the record through this many-to-one field, e.g. goods receipts of an order.
      { name: "cancelGuard", type: "json" },
      // Approved records may be amended: `{ revisionField?, fixedFields?, keepApprovedLines? }`,
      // or null (see amendments.ts). Mode "record" only.
      { name: "amendment", type: "json" },
      // Mode "record": the one-to-many field of the lines saved with the record. They are
      // locked with it, and an amendment stores and restores them.
      { name: "linesField", type: "string" },
      // Fields still writable while locked: `{ record: [{ field, values? }], lines: [...] }`.
      { name: "lockExceptions", type: "json" },
      // Fields the plugin sets when a request ends: `[{ when, field, value }]`.
      { name: "resultFields", type: "json" },
      { name: "enabled", type: "boolean", allowNull: false, defaultValue: true },
      { name: "revision", type: "integer", allowNull: false, defaultValue: 1 },
    ],
    indexes: [{ fields: ["collectionName"] }],
  },
  {
    ...base,
    name: "mhdApprovalRequests",
    fields: [
      id,
      { name: "processId", type: "bigInt", allowNull: false },
      { name: "processRevision", type: "integer", allowNull: false },
      { name: "processTitle", type: "string", allowNull: false },
      // The request number from the process's format (null without one: shown as "#<id>").
      { name: "number", type: "string" },
      { name: "mode", type: "string", allowNull: false },
      { name: "sourceCollection", type: "string", allowNull: false },
      { name: "sourceKey", type: "string", allowNull: false },
      { name: "itemsCollection", type: "string" },
      { name: "title", type: "string", allowNull: false },
      // The source field the title was copied from: readers without access to it see "#<key>".
      { name: "titleField", type: "string" },
      { name: "initiatorId", type: "string", allowNull: false },
      { name: "status", type: "string", allowNull: false },
      { name: "currentStep", type: "integer", allowNull: false, defaultValue: 0 },
      { name: "steps", type: "json", allowNull: false },
      { name: "version", type: "integer", allowNull: false, defaultValue: 1 },
      { name: "previousRequestId", type: "bigInt", unique: true },
      // The amendment this request submits (an approved record reopened for changes).
      { name: "amendmentId", type: "bigInt" },
      { name: "lockAfterApproval", type: "boolean", allowNull: false, defaultValue: true },
      { name: "notificationChannel", type: "string" },
      { name: "snapshot", type: "json" },
      { name: "completedAt", type: "date" },
      {
        name: "items",
        type: "hasMany",
        target: "mhdApprovalItems",
        foreignKey: "requestId",
        onDelete: "CASCADE",
      },
      {
        name: "tasks",
        type: "hasMany",
        target: "mhdApprovalTasks",
        foreignKey: "requestId",
        onDelete: "CASCADE",
      },
      {
        name: "decisions",
        type: "hasMany",
        target: "mhdApprovalDecisions",
        foreignKey: "requestId",
        onDelete: "CASCADE",
      },
      {
        name: "events",
        type: "hasMany",
        target: "mhdApprovalEvents",
        foreignKey: "requestId",
        onDelete: "CASCADE",
      },
    ],
    indexes: [
      { fields: ["sourceCollection", "sourceKey"] },
      { fields: ["initiatorId", "status"] },
      { fields: ["status"] },
      { fields: ["processId"] },
      { fields: ["number"] },
    ],
  },
  {
    ...base,
    // The last sequence value per process and period ("", "2026", "2026-12").
    name: "mhdApprovalCounters",
    fields: [
      id,
      { name: "processId", type: "bigInt", allowNull: false },
      { name: "period", type: "string", allowNull: false, defaultValue: "" },
      { name: "value", type: "bigInt", allowNull: false, defaultValue: 0 },
    ],
    indexes: [{ fields: ["processId", "period"], unique: true }],
  },
  {
    ...base,
    name: "mhdApprovalItems",
    fields: [
      id,
      { name: "requestId", type: "bigInt", allowNull: false },
      { name: "itemKey", type: "string", allowNull: false },
      { name: "title", type: "string" },
      { name: "status", type: "string", allowNull: false },
    ],
    indexes: [{ fields: ["requestId", "itemKey"], unique: true }],
  },
  {
    ...base,
    name: "mhdApprovalTasks",
    fields: [
      id,
      { name: "requestId", type: "bigInt", allowNull: false },
      { name: "stepIndex", type: "integer", allowNull: false },
      { name: "userId", type: "string", allowNull: false },
      // pending | waiting (a later turn of a "sequence" step) | done | cancelled
      { name: "status", type: "string", allowNull: false },
    ],
    indexes: [
      { fields: ["requestId", "stepIndex", "userId"], unique: true },
      { fields: ["userId", "status"] },
    ],
  },
  {
    ...base,
    name: "mhdApprovalDecisions",
    fields: [
      id,
      { name: "requestId", type: "bigInt", allowNull: false },
      { name: "stepIndex", type: "integer", allowNull: false },
      { name: "itemKey", type: "string", allowNull: false },
      { name: "userId", type: "string", allowNull: false },
      { name: "decision", type: "string", allowNull: false },
      { name: "comment", type: "text" },
    ],
    // One decision per reviewer, item and step — enforced by the database.
    indexes: [{ fields: ["requestId", "stepIndex", "itemKey", "userId"], unique: true }],
  },
  {
    ...base,
    name: "mhdApprovalEvents",
    fields: [
      id,
      { name: "requestId", type: "bigInt", allowNull: false },
      { name: "type", type: "string", allowNull: false },
      { name: "actorId", type: "string" },
      { name: "stepIndex", type: "integer" },
      { name: "comment", type: "text" },
      { name: "data", type: "json" },
    ],
    indexes: [{ fields: ["requestId"] }],
  },
  {
    ...base,
    name: "mhdApprovalLocks",
    fields: [
      id,
      { name: "collectionName", type: "string", allowNull: false },
      { name: "recordKey", type: "string", allowNull: false },
      { name: "requestId", type: "bigInt", allowNull: false },
    ],
    // A record can be locked by one request only: this also blocks double submission.
    indexes: [{ fields: ["collectionName", "recordKey"], unique: true }, { fields: ["requestId"] }],
  },
  {
    ...base,
    // Amendments of approved records: the record and its lines as they were approved
    // (restored when the amendment is rejected, withdrawn or discarded) and as amended.
    name: "mhdApprovalAmendments",
    fields: [
      id,
      { name: "processId", type: "bigInt", allowNull: false },
      { name: "sourceCollection", type: "string", allowNull: false },
      { name: "sourceKey", type: "string", allowNull: false },
      // The approved request it amends, and the request that submits it (once submitted).
      { name: "baseRequestId", type: "bigInt", allowNull: false },
      { name: "requestId", type: "bigInt" },
      { name: "revision", type: "integer", allowNull: false },
      // open | applied | restored
      { name: "status", type: "string", allowNull: false },
      { name: "reason", type: "text", allowNull: false },
      { name: "actorId", type: "string", allowNull: false },
      // Stored values (see amendments.ts): before the changes, and after them once closed.
      { name: "before", type: "json", allowNull: false },
      { name: "after", type: "json" },
      // Who closed it and how: approved, rejected, withdrawn or discarded.
      { name: "closedBy", type: "string" },
      { name: "closedHow", type: "string" },
      { name: "closedAt", type: "date" },
    ],
    indexes: [{ fields: ["sourceCollection", "sourceKey"] }, { fields: ["baseRequestId"] }],
  },
  {
    ...base,
    // Side effects (notifications, workflow events) written in the same transaction as
    // the state change and delivered after commit, with retries. Not needed in a backup.
    dumpRules: { group: "log" },
    name: "mhdApprovalOutbox",
    fields: [
      id,
      { name: "requestId", type: "bigInt", allowNull: false },
      // notify | workflow
      { name: "kind", type: "string", allowNull: false },
      { name: "event", type: "string", allowNull: false },
      { name: "payload", type: "json", allowNull: false },
      // pending | done | failed
      { name: "status", type: "string", allowNull: false, defaultValue: "pending" },
      { name: "attempts", type: "integer", allowNull: false, defaultValue: 0 },
      // Not before this time: the next retry, or the end of a delivery lease.
      { name: "availableAt", type: "date", allowNull: false },
      { name: "lastError", type: "text" },
    ],
    indexes: [{ fields: ["status", "availableAt"] }, { fields: ["requestId"] }],
  },
];

export const INTERNAL_PREFIX = "mhdApproval";
export const RESOURCE = "mhdApprovals";
