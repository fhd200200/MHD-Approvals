import type { Database, Model, Transaction } from "@nocobase/database";
import { Op, Transaction as SequelizeTransaction } from "@nocobase/database";
import {
  canReadField,
  hasCapability,
  readableFields,
  requireCapability,
  requireVisibleRecord,
  viewScope,
  visibleKeys,
  type Actor,
} from "./access";
import {
  ApprovalError,
  RECORD_ITEM_ID,
  decidableItems,
  decide,
  isReviewer,
  resolveSteps,
  returnRequest,
  startRequest,
  stepOutcome,
  tiersOf,
  submissionPolicy,
  userIdsFrom,
  withdrawRequest,
  cancelRequest,
  type EngineState,
  type FrozenStep,
  type HistoryEntry,
  type RequestStatus,
  type StepDefinition,
  type UserId,
} from "./engine";
import {
  appendsFor,
  bindingOf,
  cancelGuardBinding,
  isAssociation,
  isSensitive,
  isSourceCollection,
  lockedLines,
  primaryKey,
  snapshotFields,
  snapshotOf,
  titleFieldOf,
  titledAssociations,
  validateProcess,
  writableColumn,
} from "./metadata";
import type { ApprovalEvent, Effects } from "./effects";
import {
  diffVersions,
  readVersion,
  restoreVersion,
  type AmendmentSetting,
  type StoredVersion,
  type VersionDiff,
} from "./amendments";
import { formatNumber, numberPeriod } from "../shared/numbering";
import type { SnapshotField } from "../shared/fields";
import { fromEngine } from "./effects";
import { amendmentMarker, parentMarker, type LockRules, type WritableColumns } from "./guards";
import { ApprovalStore, type TaskChanges } from "./store";
import type { RecordFieldStatus } from "./status-field";
import type { LockExceptions, ProcessInput, ProcessMatrix, ResultField } from "./validation";

type Data = Record<string, unknown>;
type ModelStatic = ReturnType<Database["getModel"]>;

interface ProcessRow {
  id: number;
  title: string;
  description?: string | null;
  collectionName: string;
  mode: "record" | "items";
  itemsField?: string | null;
  titleField: string;
  initiators: { userIds: Array<string | number>; roleNames: string[] };
  steps: StepDefinition[];
  lockAfterApproval: boolean;
  notificationChannel?: string | null;
  customPage: boolean;
  numberFormat?: string | null;
  matrix?: ProcessMatrix | null;
  statusField?: string | null;
  itemStatusField?: string | null;
  cancelGuard?: { collectionName: string; field: string } | null;
  amendment?: AmendmentSetting | null;
  linesField?: string | null;
  lockExceptions?: LockExceptions | null;
  resultFields?: ResultField[] | null;
  enabled: boolean;
  revision: number;
}

const plain = (row: Model) => row.get({ plain: true }) as Data;

/**
 * A saved process in the current shape. Processes saved before 1.0.0-beta.7 picked
 * matrix rows by role: a step with `matrixRoles` now takes the matrix's approver rows
 * (`fromMatrix`), and the matrix's `roleField` is dropped.
 */
function processData(row: Model): Data {
  const data = plain(row);
  const steps = (data.steps ?? []) as Array<Data & { matrixRoles?: unknown[] }>;
  const matrix = data.matrix as Data | null | undefined;
  if (matrix) {
    const rest = { ...matrix };
    delete rest.roleField;
    data.matrix = rest;
  }
  data.steps = steps.map(({ matrixRoles, ...step }) =>
    matrixRoles?.length ? { ...step, fromMatrix: true } : step,
  );
  // Before 1.0.0-beta.15 the lines field was an amendment setting. It is the process's own
  // now, and stays mirrored in the amendment setting for readers of the earlier shape.
  const amendment = data.amendment as AmendmentSetting | null | undefined;
  data.linesField = (data.linesField as string | null | undefined) ?? amendment?.linesField ?? null;
  if (amendment) {
    const rest: AmendmentSetting = { ...amendment };
    delete rest.linesField;
    data.amendment = data.linesField ? { ...rest, linesField: data.linesField } : rest;
  }
  return data;
}
const processRow = (row: Model) => processData(row) as unknown as ProcessRow;

/** At most this many approval matrix rows are read for one submission. */
export const MATRIX_ROW_LIMIT = 1000;

/** The choices of a select-like field, as `{ enum: [{ value, label }] }` (or nothing). */
function choicesOf(uiSchema: Data | undefined): {
  enum?: Array<{ value: unknown; label: string }>;
} {
  const list = uiSchema?.enum;
  if (!Array.isArray(list)) return {};
  return {
    enum: list
      .filter((o): o is Data => !!o && typeof o === "object" && "value" in o)
      .map((o) => ({ value: o.value, label: String(o.label ?? o.value) })),
  };
}

export class ApprovalService {
  readonly store: ApprovalStore;
  /** Called after a process is created, changed or deleted (lock bindings depend on it). */
  onProcessesChanged: () => Promise<void> = async () => {};
  /** Called when a submission locks records of these collections (the lock guard skips others). */
  onLocking: (collections: string[]) => Promise<void> = async () => {};
  /** Writes notifications and workflow events to the outbox (set by the plugin). */
  effects: Effects | null = null;

  constructor(private readonly db: Database) {
    this.store = new ApprovalStore(db);
  }

  /**
   * READ COMMITTED on every dialect: each statement sees the latest committed data.
   * Under MySQL's default REPEATABLE READ, a read after waiting for a row lock could
   * still return the transaction's older snapshot.
   */
  private transaction<T>(fn: (t: Transaction) => Promise<T>, outer?: Transaction): Promise<T> {
    // A caller's transaction (a synchronous workflow) is joined, not nested.
    if (outer) return fn(outer);
    return this.db.sequelize.transaction(
      { isolationLevel: SequelizeTransaction.ISOLATION_LEVELS.READ_COMMITTED },
      fn,
    );
  }

  // ---------------------------------------------------------------- processes

  async listProcesses(actor: Actor) {
    requireCapability(actor, "configure");
    const rows = await this.store.model("mhdApprovalProcesses").findAll({ order: [["id", "ASC"]] });
    return rows.map(processData);
  }

  async getProcess(actor: Actor, id: number) {
    requireCapability(actor, "configure");
    return processData(await this.findProcess(id));
  }

  async saveProcess(actor: Actor, id: number | undefined, values: ProcessInput) {
    requireCapability(actor, "configure");
    validateProcess(this.db, values);
    await this.requireChannel(values.notificationChannel);
    const Processes = this.store.model("mhdApprovalProcesses");
    const row = await this.transaction(async (transaction) => {
      // Optional settings left out of the input are cleared, not kept from the saved row
      // (the editor leaves out a setting that was emptied).
      const row = {
        ...values,
        description: values.description ?? null,
        itemsField: values.itemsField ?? null,
        notificationChannel: values.notificationChannel ?? null,
        numberFormat: values.numberFormat ?? null,
        matrix: values.matrix ?? null,
        statusField: values.statusField ?? null,
        itemStatusField: values.itemStatusField ?? null,
        cancelGuard: values.cancelGuard ?? null,
        amendment: values.amendment ? withoutLines(values.amendment) : null,
        linesField: values.linesField ?? values.amendment?.linesField ?? null,
        lockExceptions:
          values.lockExceptions &&
          (values.lockExceptions.record.length > 0 || values.lockExceptions.lines.length > 0)
            ? values.lockExceptions
            : null,
        resultFields: values.resultFields?.length ? values.resultFields : null,
      };
      if (id === undefined) return Processes.create({ ...row, revision: 1 }, { transaction });
      const existing = await Processes.findOne({
        where: { id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!existing) throw new ApprovalError("NOT_FOUND", "Approval process not found.");
      const inUse = await this.store
        .model("mhdApprovalRequests")
        .count({ where: { processId: id }, transaction });
      if (
        inUse > 0 &&
        (existing.get("collectionName") !== values.collectionName ||
          existing.get("mode") !== values.mode ||
          (existing.get("itemsField") ?? undefined) !== values.itemsField)
      ) {
        throw new ApprovalError(
          "PROCESS_IN_USE",
          "The collection and approval mode cannot change after requests exist. Create a new process instead.",
        );
      }
      return existing.update(
        { ...row, revision: (existing.get("revision") as number) + 1 },
        { transaction },
      );
    });
    await this.onProcessesChanged();
    return plain(row);
  }

  /** Sets the status field of the records that have requests (see `StatusWriter.backfill`). */
  async backfillStatus(actor: Actor, id: number) {
    requireCapability(actor, "configure");
    const process = processRow(await this.findProcess(id));
    if (!process.statusField && !process.itemStatusField) {
      throw new ApprovalError("INVALID_PROCESS", "This process has no status field.");
    }
    return this.store.status.backfill(id);
  }

  async setProcessEnabled(actor: Actor, id: number, enabled: boolean) {
    requireCapability(actor, "configure");
    const row = await this.findProcess(id);
    await row.update({ enabled });
    return plain(row);
  }

  async deleteProcess(actor: Actor, id: number) {
    requireCapability(actor, "configure");
    await this.transaction(async (transaction) => {
      // Exclusive lock first: waits for in-flight submissions, which hold a shared one.
      await this.findProcess(id, transaction, "update");
      const used = await this.store
        .model("mhdApprovalRequests")
        .count({ where: { processId: id }, transaction });
      if (used > 0) {
        throw new ApprovalError(
          "PROCESS_IN_USE",
          "This process has requests and cannot be deleted. Disable it instead.",
        );
      }
      const deleted = await this.store
        .model("mhdApprovalProcesses")
        .destroy({ where: { id }, transaction });
      if (deleted === 0) throw new ApprovalError("NOT_FOUND", "Approval process not found.");
    });
    await this.onProcessesChanged();
    return { id };
  }

  /** A process may only name a notification channel that exists. */
  private async requireChannel(name: string | undefined): Promise<void> {
    if (!name) return;
    const channels = this.db.getCollection("notificationChannels");
    const found = channels ? await channels.model.count({ where: { name } }) : 0;
    if (found === 0) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        `Notification channel "${name}" was not found. Create it in Notification manager first.`,
      );
    }
  }

  /** Collections, fields, users and roles for the process editor. */
  async metadata(actor: Actor) {
    requireCapability(actor, "configure");
    const collections = [...this.db.collections.values()].filter(isSourceCollection).map((c) => ({
      name: c.name,
      title: (c.options.title as string | undefined) ?? c.name,
      fields: [...c.fields.values()]
        .filter((f) => !isSensitive(f))
        .map((f) => ({
          name: f.name,
          type: f.type,
          interface: (f.options.interface as string | undefined) ?? null,
          title: ((f.options.uiSchema as Data | undefined)?.title as string | undefined) ?? f.name,
          target: isAssociation(f) ? (f.target as string) : null,
          ...choicesOf(f.options.uiSchema as Data | undefined),
        })),
    }));
    const [users, roles] = await Promise.all([
      this.db.getModel("users").findAll({
        attributes: ["id", "nickname", "username"],
        order: [["id", "ASC"]],
        limit: 1000,
      }),
      this.db.getModel("roles").findAll({ attributes: ["name", "title"] }),
    ]);
    const channelCollection = this.db.getCollection("notificationChannels");
    const channels = channelCollection
      ? await channelCollection.model.findAll({
          attributes: ["name", "title", "notificationType"],
          order: [["createdAt", "ASC"]],
        })
      : [];
    return {
      collections,
      users: users.map((u) => ({
        id: String(u.get("id")),
        name: (u.get("nickname") as string) || (u.get("username") as string),
      })),
      roles: roles
        .filter((r) => r.get("name") !== "anonymous")
        .map((r) => ({ name: r.get("name") as string, title: r.get("title") as string })),
      notificationChannels: channels.map((c) => ({
        name: c.get("name") as string,
        title: (c.get("title") as string) || (c.get("name") as string),
        type: c.get("notificationType") as string,
      })),
    };
  }

  /** Collections (records and item collections) used by any process, enabled or not. */
  async boundCollections(transaction?: Transaction): Promise<Set<string>> {
    const rows = await this.store
      .model("mhdApprovalProcesses")
      .findAll(transaction ? { transaction } : {});
    const names = new Set<string>();
    for (const p of rows.map((row) => processRow(row))) {
      names.add(p.collectionName);
      if (!this.db.getCollection(p.collectionName)) continue;
      const lines = linesOf(this.db, p);
      if (lines) names.add(lines.collection.name);
    }
    return names;
  }

  /** What each process lets through its locks (see `LockGuards`), by process id. */
  async lockRules(transaction?: Transaction): Promise<Map<number, LockRules>> {
    const rows = await this.store
      .model("mhdApprovalProcesses")
      .findAll(transaction ? { transaction } : {});
    const map = new Map<number, LockRules>();
    for (const p of rows.map((row) => processRow(row))) {
      const source = this.db.getCollection(p.collectionName);
      if (!isSourceCollection(source)) continue;
      const lines = linesOf(this.db, p);
      const owned = new Set(
        [p.statusField, p.itemStatusField, p.amendment?.revisionField].filter(
          (f): f is string => !!f,
        ),
      );
      // A setting that no longer fits the database lets nothing through.
      const columnOf = (collection: typeof source, field: string) => {
        try {
          return writableColumn(collection, field, owned, "Field");
        } catch {
          return null;
        }
      };
      const writable = (
        collection: typeof source | undefined,
        list: Array<{ field: string; values?: Array<string | number> }> | undefined,
      ): WritableColumns => {
        const columns: WritableColumns = new Map();
        if (!collection) return columns;
        for (const item of list ?? []) {
          const column = columnOf(collection, item.field);
          if (column) columns.set(column, item.values ? new Set(item.values.map(String)) : null);
        }
        return columns;
      };
      map.set(Number(p.id), {
        collectionName: source.name,
        linesCollection: lines?.collection.name ?? null,
        record: writable(source, p.lockExceptions?.record),
        lines: writable(lines?.collection, p.lockExceptions?.lines),
        fixed: new Set(
          (p.amendment?.fixedFields ?? [])
            .map((field) => columnOf(source, field))
            .filter((c): c is string => !!c),
        ),
      });
    }
    return map;
  }

  /**
   * The locks of a record: the record itself and, with lines (mode "record"), each of its
   * lines and a marker that blocks adding lines to it. Read under the record's row lock.
   */
  private async recordLocks(
    process: ProcessRow,
    collectionName: string,
    sourceKey: string,
    transaction: Transaction,
  ): Promise<Array<{ collectionName: string; recordKey: string }>> {
    const locks = [{ collectionName, recordKey: sourceKey }];
    const lines = process.mode === "record" ? linesOf(this.db, process) : null;
    if (!lines) return locks;
    const source = this.db.getCollection(collectionName);
    const record = await source.model.findOne({
      where: { [primaryKey(source)]: sourceKey },
      attributes: [...new Set([primaryKey(source), lines.sourceKey])],
      transaction,
    });
    const parentValue = record?.get(lines.sourceKey);
    if (parentValue === undefined || parentValue === null) return locks;
    const linePk = primaryKey(lines.collection);
    const rows = await lines.collection.model.findAll({
      where: { [lines.foreignKey]: parentValue },
      attributes: [linePk],
      order: [[linePk, "ASC"]],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    return [
      ...locks,
      ...rows.map((row: Model) => ({
        collectionName: lines.collection.name,
        recordKey: String(row.get(linePk)),
      })),
      {
        collectionName: lines.collection.name,
        recordKey: parentMarker(lines.foreignKey, parentValue),
      },
    ];
  }

  /** Writes the fields a process sets when a request ends this way (see `resultFields`). */
  private async writeResults(
    request: Model,
    status: "approved" | "cancelled",
    transaction: Transaction,
  ): Promise<void> {
    const row = await this.store.model("mhdApprovalProcesses").findOne({
      where: { id: request.get("processId") },
      transaction,
    });
    const results = row ? (processRow(row).resultFields ?? []) : [];
    for (const result of results.filter((r) => r.when === status)) {
      await this.store.status.writeField(
        request.get("sourceCollection") as string,
        request.get("sourceKey") as string,
        result.field,
        result.value,
        transaction,
      );
    }
  }

  /**
   * Locks the records a process approved before its records were kept locked (or before it
   * locked their lines): each record whose latest request of the process is approved,
   * partially approved or cancelled, without an open amendment. Locks the request holds
   * already are kept and the missing ones added; a record with a lock of another request
   * is left as it is.
   */
  async lockApproved(actor: Actor, id: number) {
    requireCapability(actor, "configure");
    const process = processRow(await this.findProcess(id));
    if (!process.lockAfterApproval) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        'Turn on "Keep the record locked after approval" first.',
      );
    }
    const requests = await this.store.model("mhdApprovalRequests").findAll({
      where: { processId: id },
      attributes: ["id", "sourceCollection", "sourceKey", "status", "mode", "itemsCollection"],
      order: [["id", "ASC"]],
    });
    const latest = new Map<string, Model>();
    for (const r of requests) latest.set(`${r.get("sourceCollection")}:${r.get("sourceKey")}`, r);
    const kept = ["approved", "partially_approved", "cancelled"];
    let locked = 0;
    let skipped = 0;
    for (const request of latest.values()) {
      if (!kept.includes(request.get("status") as string)) continue;
      const done = await this.transaction(async (transaction) => {
        const sourceCollection = request.get("sourceCollection") as string;
        const sourceKey = request.get("sourceKey") as string;
        const source = this.db.getCollection(sourceCollection);
        if (!isSourceCollection(source)) return false;
        await this.lockRecord(sourceCollection, sourceKey, transaction);
        const exists = await source.model.count({
          where: { [primaryKey(source)]: sourceKey },
          transaction,
        });
        if (!exists || (await this.openAmendment(sourceCollection, sourceKey, transaction))) {
          return false;
        }
        const requestId = request.get("id") as number;
        const Locks = this.store.model("mhdApprovalLocks");
        let locks = await this.recordLocks(process, sourceCollection, sourceKey, transaction);
        if (request.get("mode") === "items") {
          const items = await this.store.model("mhdApprovalItems").findAll({
            where: { requestId },
            attributes: ["itemKey"],
            transaction,
          });
          const binding = linesOf(this.db, process);
          const record = await source.model.findOne({
            where: { [primaryKey(source)]: sourceKey },
            transaction,
          });
          const itemsCollection = request.get("itemsCollection") as string;
          locks = [
            ...locks,
            ...items.map((i) => ({
              collectionName: itemsCollection,
              recordKey: i.get("itemKey") as string,
            })),
            ...(binding && record
              ? [
                  {
                    collectionName: itemsCollection,
                    recordKey: parentMarker(binding.foreignKey, record.get(binding.sourceKey)),
                  },
                ]
              : []),
          ];
        }
        const held = await Locks.findAll({
          where: {
            [Op.or]: locks.map((l) => ({
              collectionName: l.collectionName,
              recordKey: l.recordKey,
            })),
          },
          attributes: ["collectionName", "recordKey", "requestId"],
          transaction,
        });
        // Held by another request: the record is left as it is.
        if (held.some((h) => String(h.get("requestId")) !== String(requestId))) return false;
        const mine = new Set(
          held.map((h) => `${h.get("collectionName")}\u0000${h.get("recordKey")}`),
        );
        const missing = locks.filter((l) => !mine.has(`${l.collectionName}\u0000${l.recordKey}`));
        if (missing.length === 0) return false;
        await this.onLocking([...new Set(missing.map((l) => l.collectionName))]);
        await this.store.createLocks(requestId, missing, transaction);
        return true;
      });
      if (done) locked++;
      else skipped++;
    }
    return { locked, skipped };
  }

  /** The status fields of each collection, records' and items' (only the plugin may write them). */
  async statusFields(transaction?: Transaction): Promise<Map<string, Set<string>>> {
    const rows = await this.store.model("mhdApprovalProcesses").findAll({
      where: {
        [Op.or]: [
          { statusField: { [Op.ne]: null } },
          { itemStatusField: { [Op.ne]: null } },
          { amendment: { [Op.ne]: null } },
        ],
      },
      ...(transaction ? { transaction } : {}),
    });
    const map = new Map<string, Set<string>>();
    const add = (name: string, field: string) =>
      map.set(name, (map.get(name) ?? new Set()).add(field));
    for (const p of rows.map((row) => processRow(row))) {
      if (p.statusField) add(p.collectionName, p.statusField);
      // The amendments' revision number: also written by the plugin only.
      if (p.amendment?.revisionField) add(p.collectionName, p.amendment.revisionField);
      if (!p.itemStatusField || !this.db.getCollection(p.collectionName)) continue;
      const binding = bindingOf(this.db, { ...p, itemsField: p.itemsField ?? undefined });
      if (binding.items) add(binding.items.collectionName, p.itemStatusField);
    }
    return map;
  }

  /** Loads a process; inside a transaction, `lock` holds its row until commit. */
  private async findProcess(
    id: number,
    transaction?: Transaction,
    lock?: "share" | "update",
  ): Promise<Model> {
    const row = await this.store.model("mhdApprovalProcesses").findOne({
      where: { id },
      ...(transaction ? { transaction } : {}),
      ...(transaction && lock
        ? { lock: lock === "share" ? transaction.LOCK.SHARE : transaction.LOCK.UPDATE }
        : {}),
    });
    if (!row) throw new ApprovalError("NOT_FOUND", "Approval process not found.");
    return row;
  }

  // ---------------------------------------------------------------- submission

  /**
   * The fixed initiator rules. A process that takes its initiators from the approval
   * matrix passes here; the matrix is checked against the record (`requireMatrixInitiator`).
   */
  private isInitiator(
    actor: { userId: UserId; roleNames: string[] },
    process: ProcessRow,
  ): boolean {
    if (usesMatrixInitiators(process)) return true;
    const { userIds = [], roleNames = [] } = process.initiators ?? {};
    if (userIds.length === 0 && roleNames.length === 0) return true;
    return (
      userIds.map(String).includes(actor.userId) ||
      actor.roleNames.some((role) => roleNames.includes(role))
    );
  }

  private async history(collectionName: string, sourceKey: string, transaction?: Transaction) {
    const rows = await this.store.model("mhdApprovalRequests").findAll({
      where: { sourceCollection: collectionName, sourceKey },
      attributes: ["id", "processId", "initiatorId", "status"],
      order: [["id", "ASC"]],
      ...(transaction ? { transaction } : {}),
    });
    return rows.map((r): HistoryEntry => ({
      id: String(r.get("id")),
      processId: String(r.get("processId")),
      initiatorId: r.get("initiatorId") as string,
      status: r.get("status") as RequestStatus,
      sequence: Number(r.get("id")),
    }));
  }

  async submit(
    actor: Actor,
    input: { processId: number; sourceKey: string | number; comment?: string },
  ) {
    return this.submitFor(
      { userId: actor.userId, roleNames: actor.roleNames, checks: actor },
      input,
    );
  }

  /**
   * Submission by a workflow ("Submit for approval" node): the workflow, configured by
   * an administrator, names the initiator. The process's initiator rules apply to that
   * user; their record permissions are not checked (there is no request context to
   * evaluate their role's data scope in). Locks, history and reviewers apply as usual.
   */
  async submitAsSystem(
    initiatorId: UserId,
    input: { processId: number; sourceKey: string | number; comment?: string },
    transaction?: Transaction,
  ) {
    if (!/^\d+$/.test(initiatorId)) {
      throw new ApprovalError("INVALID_INPUT", "The initiator must be a user id.");
    }
    const user = await this.db.getRepository("users").findOne({
      filterByTk: initiatorId,
      appends: ["roles"],
      ...(transaction ? { transaction } : {}),
    });
    if (!user) throw new ApprovalError("INVALID_INPUT", "The initiator user does not exist.");
    const roles = (user.get("roles") as Model[] | undefined) ?? [];
    return this.submitFor(
      {
        userId: String(user.get("id")),
        roleNames: roles.map((r) => r.get("name") as string),
        checks: null,
      },
      input,
      transaction,
    );
  }

  /**
   * Initiator rules always apply to `who`. `checks: null` skips the record visibility
   * checks (trusted, server-side callers without a request context).
   */
  private async submitFor(
    who: { userId: UserId; roleNames: string[]; checks: Actor | null },
    input: { processId: number; sourceKey: string | number; comment?: string },
    outer?: Transaction,
  ) {
    const actor = who.checks;
    return this.transaction(async (transaction) => {
      // Shared lock: a concurrent deletion waits, then sees this request and refuses.
      const processModel = await this.findProcess(input.processId, transaction, "share");
      const process = processRow(processModel);
      if (!process.enabled) {
        throw new ApprovalError("PROCESS_DISABLED", "This approval process is disabled.");
      }
      const collection = this.db.getCollection(process.collectionName);
      if (!isSourceCollection(collection)) {
        throw new ApprovalError("INVALID_PROCESS", "The process collection no longer exists.");
      }
      if (!this.isInitiator(who, process)) {
        throw new ApprovalError(
          "NOT_ELIGIBLE",
          actor
            ? "You are not allowed to submit with this process."
            : "The initiator is not allowed to submit with this process.",
        );
      }
      const pk = primaryKey(collection);
      if (actor) {
        await requireVisibleRecord(actor, this.db, collection.name, input.sourceKey, transaction);
      }

      // Row lock on the source record: concurrent edits wait for this submission (and vice versa).
      const locked = await collection.model.findOne({
        where: { [pk]: input.sourceKey },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!locked) throw new ApprovalError("SOURCE_FORBIDDEN", "The record does not exist.");
      // Again under the lock: an edit we waited for may have moved it out of the user's scope.
      if (actor) {
        await requireVisibleRecord(actor, this.db, collection.name, input.sourceKey, transaction);
      }
      const sourceKey = String(locked.get(pk));

      // Read under the record's lock: every change to an amendment holds it first.
      const amendment = await this.openAmendment(collection.name, sourceKey, transaction);
      const policy = submissionPolicy(
        await this.history(collection.name, sourceKey, transaction),
        who.userId,
        String(process.id),
        amendment ? amendmentRef(amendment) : null,
      );
      const amendmentId =
        policy.kind === "amendment" || policy.kind === "resubmit" ? policy.amendmentId : undefined;
      const amendmentInfo = amendment && amendmentId ? amendmentSummary(amendment) : null;

      const paths = process.steps.flatMap((s) => [
        ...(s.reviewerField ? [s.reviewerField] : []),
        ...(s.conditions ?? []).map((c) => c.field),
      ]);
      // Reviewer fields and conditions, and the titles of related records for the snapshot.
      const appends = [
        ...new Set([
          ...appendsFor(this.db, collection.name, paths),
          ...titledAssociations(collection).map((f) => f.name),
        ]),
      ];
      const record = await this.db.getRepository(collection.name).findOne({
        filterByTk: sourceKey,
        ...(appends.length ? { appends } : {}),
        transaction,
      });
      if (!record) throw new ApprovalError("SOURCE_FORBIDDEN", "The record does not exist.");
      const data = record.toJSON() as Data;
      await this.requireMatrixInitiator(
        process,
        collection.name,
        data,
        who.userId,
        actor !== null,
        transaction,
      );
      const matrix = await this.matrixReviewers(process, collection.name, data, transaction);
      const steps: FrozenStep[] = resolveSteps(process.steps, data, matrix);

      let itemKeys = [RECORD_ITEM_ID];
      let itemsCollection: string | null = null;
      let itemSnapshots: Array<{ key: string; values: Data }> = [];
      let parentLock: { collectionName: string; recordKey: string } | null = null;
      const binding = bindingOf(this.db, {
        ...process,
        itemsField: process.itemsField ?? undefined,
      });
      if (process.mode === "items") {
        if (!binding.items)
          throw new ApprovalError("INVALID_PROCESS", "The items field no longer exists.");
        itemsCollection = binding.items.collectionName;
        const target = this.db.getCollection(itemsCollection);
        const itemPk = primaryKey(target);
        const parentValue = locked.get(binding.items.sourceKey) as string;
        // Marks "items of this parent are locked": blocks adding or moving items into it.
        parentLock = {
          collectionName: itemsCollection,
          recordKey: parentMarker(binding.items.foreignKey, parentValue),
        };
        const itemAppends = titledAssociations(target).map((f) => f.name);
        const items: Model[] = await this.db.getRepository(itemsCollection).find({
          filter: { [binding.items.foreignKey]: parentValue },
          sort: [itemPk],
          ...(itemAppends.length ? { appends: itemAppends } : {}),
          transaction,
        });
        itemKeys = items.map((i) => String(i.get(itemPk)));
        itemSnapshots = items.map((i) => ({
          key: String(i.get(itemPk)),
          values: snapshotOf(target, i.toJSON() as Data),
        }));
      }
      const state = startRequest(steps, itemKeys);

      const title = String(data[process.titleField] ?? `#${sourceKey}`).slice(0, 200);
      const number =
        policy.kind === "amendment" && amendment
          ? await this.amendmentNumber(amendment, transaction)
          : await this.requestNumber(process, policy, transaction);
      const request = await this.store.model("mhdApprovalRequests").create(
        {
          number,
          processId: process.id,
          processRevision: process.revision,
          processTitle: process.title,
          mode: process.mode,
          sourceCollection: collection.name,
          sourceKey,
          itemsCollection,
          title,
          titleField: process.titleField,
          initiatorId: who.userId,
          status: "in_review",
          currentStep: 0,
          steps,
          version: 1,
          previousRequestId: policy.kind === "new" ? null : Number(policy.previousRequestId),
          amendmentId: amendmentId ? Number(amendmentId) : null,
          lockAfterApproval: process.lockAfterApproval,
          notificationChannel: process.notificationChannel ?? null,
          snapshot: { record: snapshotOf(collection, data), items: itemSnapshots },
        },
        { transaction },
      );
      const requestId = request.get("id") as number;
      if (amendment && amendmentId) {
        await amendment.update({ requestId }, { transaction });
      }

      await this.store.model("mhdApprovalItems").bulkCreate(
        itemKeys.map((itemKey) => ({ requestId, itemKey, status: "pending" })),
        { transaction },
      );
      const recordLocks = await this.recordLocks(process, collection.name, sourceKey, transaction);
      await this.onLocking([
        ...new Set([
          ...recordLocks.map((l) => l.collectionName),
          ...(itemsCollection ? [itemsCollection] : []),
        ]),
      ]);
      await this.store.createLocks(
        requestId,
        [
          ...recordLocks,
          ...(itemsCollection
            ? itemKeys.map((recordKey) => ({
                collectionName: itemsCollection as string,
                recordKey,
              }))
            : []),
          ...(parentLock ? [parentLock] : []),
        ],
        transaction,
      );
      await this.store.status.write(
        collection.name,
        sourceKey,
        process.statusField ?? null,
        "in_review",
        transaction,
      );
      if (itemsCollection) {
        await this.store.status.writeItems(
          itemsCollection,
          process.itemStatusField ?? null,
          itemKeys.map((key) => ({ key, status: "in_review" as const })),
          transaction,
        );
      }
      // A workflow submits in the initiator's name: the timeline says so.
      const via = actor ? {} : { via: "workflow" };
      await this.store.model("mhdApprovalEvents").create(
        {
          requestId,
          type: policy.kind === "resubmit" ? "resubmitted" : "submitted",
          actorId: who.userId,
          stepIndex: 0,
          comment: input.comment ?? null,
          data:
            policy.kind === "new"
              ? actor
                ? null
                : via
              : {
                  previousRequestId: policy.previousRequestId,
                  ...(amendmentInfo ? { amendment: amendmentInfo } : {}),
                  ...via,
                },
        },
        { transaction },
      );
      const changes = await this.store.syncTasks(requestId, state, transaction);
      await this.effects?.emit(
        {
          request,
          events: [
            policy.kind === "resubmit"
              ? {
                  type: "resubmitted",
                  data: {
                    previousRequestId: Number(policy.previousRequestId),
                    ...(amendmentInfo ? { amendment: amendmentInfo } : {}),
                  },
                }
              : amendmentInfo
                ? { type: "submitted", data: { amendment: amendmentInfo } }
                : { type: "submitted" },
          ],
          actorId: who.userId,
          comment: input.comment ?? null,
          changes,
        },
        transaction,
      );
      return { id: requestId, status: "in_review" as const, version: 1 };
    }, outer);
  }

  // ---------------------------------------------------------------- decisions

  private canRead(actor: Actor, request: Model, taskUserIds: Set<string>): boolean {
    return (
      request.get("initiatorId") === actor.userId ||
      taskUserIds.has(actor.userId) ||
      hasCapability(actor, "listAll") ||
      // Whoever may cancel or amend approved requests opens them (the record must still be
      // visible).
      hasCapability(actor, "cancelApproved") ||
      hasCapability(actor, "amendApproved")
    );
  }

  private async taskUsers(requestId: number, transaction?: Transaction): Promise<Set<string>> {
    const rows = await this.store.model("mhdApprovalTasks").findAll({
      where: { requestId },
      attributes: ["userId"],
      ...(transaction ? { transaction } : {}),
    });
    return new Set(rows.map((r) => r.get("userId") as string));
  }

  /** Shared prologue: lock, authorise, check the version, load the engine state. */
  private async open(actor: Actor, requestId: number, version: number, transaction: Transaction) {
    const request = await this.store.lockRequest(requestId, transaction);
    if (!this.canRead(actor, request, await this.taskUsers(requestId, transaction))) {
      // Same answer as a missing request: do not reveal that it exists.
      throw new ApprovalError("NOT_FOUND", "Approval request not found.");
    }
    await requireVisibleRecord(
      actor,
      this.db,
      request.get("sourceCollection") as string,
      request.get("sourceKey") as string,
      transaction,
    );
    if (request.get("version") !== version) {
      throw new ApprovalError(
        "STALE_REQUEST",
        "This request changed since you opened it. Reload and try again.",
      );
    }
    return { request, state: await this.store.loadState(request, transaction) };
  }

  async decide(
    actor: Actor,
    input: {
      requestId: number;
      version: number;
      decision: "approve" | "reject";
      itemKeys?: Array<string | number>;
      comment?: string;
    },
  ) {
    if (input.decision === "reject" && !input.comment) {
      throw new ApprovalError("COMMENT_REQUIRED", "Enter a reason for the rejection.");
    }
    return this.transaction(async (transaction) => {
      const { request, state } = await this.open(
        actor,
        input.requestId,
        input.version,
        transaction,
      );
      let itemIds: string[];
      if (request.get("mode") === "record") {
        if (input.itemKeys) {
          throw new ApprovalError("INVALID_INPUT", "Whole-record requests take no item keys.");
        }
        itemIds = [RECORD_ITEM_ID];
      } else {
        if (!input.itemKeys) throw new ApprovalError("EMPTY_DECISION", "Select at least one item.");
        itemIds = input.itemKeys.map(String);
      }
      const transition = decide(state, {
        reviewerId: actor.userId,
        itemIds,
        decision: input.decision,
      });
      await this.finish(request, state, transition, actor.userId, input.comment, transaction);
      return this.summary(request);
    });
  }

  async returnToInitiator(
    actor: Actor,
    input: { requestId: number; version: number; comment?: string },
  ) {
    if (!input.comment) {
      throw new ApprovalError("COMMENT_REQUIRED", "Explain what needs to change.");
    }
    return this.transaction(async (transaction) => {
      const { request, state } = await this.open(
        actor,
        input.requestId,
        input.version,
        transaction,
      );
      const transition = returnRequest(state, actor.userId);
      const changes = await this.store.persist(
        request,
        state,
        transition,
        actor.userId,
        input.comment,
        transaction,
      );
      await this.effects?.emit(
        {
          request,
          events: fromEngine(transition.events),
          actorId: actor.userId,
          comment: input.comment ?? null,
          changes,
        },
        transaction,
      );
      return this.summary(request);
    });
  }

  async withdraw(actor: Actor, input: { requestId: number; version: number; comment?: string }) {
    return this.transaction(async (transaction) => {
      const { request, state } = await this.open(
        actor,
        input.requestId,
        input.version,
        transaction,
      );
      const transition = withdrawRequest(state, actor.userId, request.get("initiatorId") as UserId);
      await this.finish(request, state, transition, actor.userId, input.comment, transaction);
      return this.summary(request);
    });
  }

  /**
   * Cancels an approved request (the `cancelApproved` capability, with a reason). The record
   * cannot be submitted again; its locks stay as the approval left them.
   */
  async cancel(actor: Actor, input: { requestId: number; version: number; reason: string }) {
    requireCapability(actor, "cancelApproved");
    if (!input.reason) {
      throw new ApprovalError("COMMENT_REQUIRED", "Enter a reason for the cancellation.");
    }
    return this.transaction(async (transaction) => {
      const { request, state } = await this.open(
        actor,
        input.requestId,
        input.version,
        transaction,
      );
      const transition = cancelRequest(state, actor.userId);
      await this.requireCurrentApproval(request, transaction);
      await this.requireNothingGuarded(request, transaction);
      const changes = await this.store.persist(
        request,
        state,
        transition,
        actor.userId,
        input.reason,
        transaction,
      );
      await this.writeResults(request, "cancelled", transaction);
      await this.effects?.emit(
        {
          request,
          events: fromEngine(transition.events),
          actorId: actor.userId,
          comment: input.reason,
          changes,
          deciders: [...new Set(state.decisions.map((d) => d.reviewerId))],
        },
        transaction,
      );
      return this.summary(request);
    });
  }

  /**
   * Persists a decision or a withdrawal and emits its effects. A request that submits an
   * amendment and ends here closes it: approved, the record keeps its changes and gets its
   * revision number; rejected or withdrawn, the record and its lines are set back to the
   * approved version. Either way the record's status field reads "approved" again.
   */
  private async finish(
    request: Model,
    state: EngineState,
    transition: ReturnType<typeof decide>,
    actorId: UserId,
    comment: string | undefined,
    transaction: Transaction,
  ): Promise<void> {
    let events = fromEngine(transition.events);
    const status = transition.state.status;
    const amendmentId = request.get("amendmentId") as number | string | null;
    const ending =
      amendmentId !== null &&
      amendmentId !== undefined &&
      status !== state.status &&
      (status === "approved" || status === "rejected" || status === "withdrawn");
    if (!ending) {
      const changes = await this.store.persist(
        request,
        state,
        transition,
        actorId,
        comment,
        transaction,
      );
      if (status === "approved" && state.status !== "approved") {
        await this.writeResults(request, "approved", transaction);
      }
      await this.emit(request, events, actorId, comment, changes, transaction);
      return;
    }
    const changes = await this.store.persist(
      request,
      state,
      transition,
      actorId,
      comment,
      transaction,
      { writeStatus: false },
    );
    const sourceCollection = request.get("sourceCollection") as string;
    const sourceKey = request.get("sourceKey") as string;
    // The record first, as every change to an amendment does (see `openAmendment`).
    await this.lockRecord(sourceCollection, sourceKey, transaction);
    const amendment = await this.store.model("mhdApprovalAmendments").findOne({
      where: { id: amendmentId, status: "open" },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!amendment) {
      // Closed already (should not happen): the status follows the request as usual.
      await this.store.status.write(
        sourceCollection,
        sourceKey,
        (await this.store.status.fieldsOf(request.get("processId") as number, transaction))
          .statusField,
        status,
        transaction,
      );
      await this.emit(request, events, actorId, comment, changes, transaction);
      return;
    }
    const info = amendmentSummary(amendment);
    if (status === "approved") {
      await this.applyAmendment(amendment, actorId, transaction);
      await this.writeResults(request, "approved", transaction);
      events = events.map((e) =>
        e.type === "completed" ? { ...e, data: { ...e.data, amendment: info } } : e,
      );
    } else {
      await this.restoreAmendment(amendment, status, actorId, comment, transaction);
      events = events.map((e) =>
        e.type === "completed" || e.type === "withdrawn"
          ? { ...e, data: { ...e.data, amendment: info, restored: true } }
          : e,
      );
    }
    await this.emit(request, events, actorId, comment, changes, transaction);
  }

  private async emit(
    request: Model,
    events: ApprovalEvent[],
    actorId: UserId,
    comment: string | undefined | null,
    changes: TaskChanges,
    transaction: Transaction,
  ): Promise<void> {
    await this.effects?.emit(
      { request, events, actorId, comment: comment ?? null, changes },
      transaction,
    );
  }

  // ---------------------------------------------------------------- amendments

  /**
   * Reopens an approved record for changes (the `amendApproved` capability, with a reason):
   * stores the record and its lines as approved, lifts the approval's locks, and sets the
   * status field to `in_amendment`. Only the latest approved request of a record can be
   * amended, by a user who may submit with its process; that user submits the amendment.
   */
  async requestAmendment(
    actor: Actor,
    input: { requestId: number; version: number; reason: string },
  ) {
    requireCapability(actor, "amendApproved");
    if (!input.reason) {
      throw new ApprovalError("COMMENT_REQUIRED", "Enter a reason for the amendment.");
    }
    return this.transaction(async (transaction) => {
      const { request, state } = await this.open(
        actor,
        input.requestId,
        input.version,
        transaction,
      );
      const process = processRow(
        await this.findProcess(request.get("processId") as number, transaction, "share"),
      );
      if (!process.amendment || request.get("mode") !== "record") {
        throw new ApprovalError(
          "AMENDMENT_DISABLED",
          "This process does not allow amending approved records.",
        );
      }
      if (!process.enabled) {
        throw new ApprovalError("PROCESS_DISABLED", "This approval process is disabled.");
      }
      if (state.status !== "approved") {
        throw new ApprovalError("NOT_AMENDABLE", "Only an approved request can be amended.");
      }
      const sourceCollection = request.get("sourceCollection") as string;
      const sourceKey = request.get("sourceKey") as string;
      await this.lockRecord(sourceCollection, sourceKey, transaction);
      if (await this.openAmendment(sourceCollection, sourceKey, transaction)) {
        throw new ApprovalError("AMENDMENT_OPEN", "This record already has an open amendment.");
      }
      if (
        (await this.currentApprovalId(sourceCollection, sourceKey, transaction)) !==
        String(request.get("id"))
      ) {
        throw new ApprovalError(
          "NOT_AMENDABLE",
          "A later request replaced this approval. Amend the record's latest approval.",
        );
      }
      if (!this.isInitiator(actor, process)) {
        throw new ApprovalError(
          "NOT_ELIGIBLE",
          "You are not allowed to submit with this process, so you cannot amend its requests.",
        );
      }
      if (usesMatrixInitiators(process)) {
        await this.requireMatrixInitiator(
          process,
          sourceCollection,
          await this.recordData(sourceCollection, sourceKey, transaction),
          actor.userId,
          true,
          transaction,
        );
      }
      const before = await readVersion(
        this.db,
        {
          collectionName: sourceCollection,
          sourceKey,
          setting: { linesField: process.linesField ?? undefined },
          own: ownFields(process),
        },
        transaction,
      );
      const Amendments = this.store.model("mhdApprovalAmendments");
      const applied = await Amendments.max("revision", {
        where: { sourceCollection, sourceKey, status: "applied" },
        transaction,
      });
      const revision = Number(applied ?? 0) + 1;
      const amendment = await Amendments.create(
        {
          processId: process.id,
          sourceCollection,
          sourceKey,
          baseRequestId: request.get("id"),
          requestId: null,
          revision,
          status: "open",
          reason: input.reason,
          actorId: actor.userId,
          before,
        },
        { transaction },
      );
      // The record can be edited now, but not deleted (see `amendmentMarker`).
      await this.store
        .model("mhdApprovalLocks")
        .destroy({ where: { requestId: request.get("id") }, transaction });
      // Approved lines can be changed but not removed, unless the process allows it.
      const lines = linesOf(this.db, process);
      const keepLines =
        process.mode === "record" && lines && process.amendment?.keepApprovedLines !== false;
      const markers = [
        { collectionName: sourceCollection, recordKey: amendmentMarker(sourceKey) },
        ...(keepLines
          ? (before.lines?.rows ?? []).map((line) => ({
              collectionName: lines.collection.name,
              recordKey: amendmentMarker(line.key),
            }))
          : []),
      ];
      await this.onLocking([...new Set(markers.map((m) => m.collectionName))]);
      await this.store.createLocks(request.get("id") as number, markers, transaction);
      await this.store.status.write(
        sourceCollection,
        sourceKey,
        process.statusField ?? null,
        "in_amendment",
        transaction,
      );
      await request.update({ version: (request.get("version") as number) + 1 }, { transaction });
      const info = amendmentSummary(amendment);
      await this.store.model("mhdApprovalEvents").create(
        {
          requestId: request.get("id"),
          type: "amendment_started",
          actorId: actor.userId,
          comment: input.reason,
          data: { amendment: info },
        },
        { transaction },
      );
      await this.emit(
        request,
        [{ type: "amendment_started", data: { amendment: info } }],
        actor.userId,
        input.reason,
        { assigned: [], cancelled: [] },
        transaction,
      );
      return { ...this.summary(request), amendment: info };
    });
  }

  /**
   * The user who requested an amendment drops it before it is approved: the record and its
   * lines are set back to the approved version. Not while the amendment is in review (it
   * is withdrawn instead, which sets the record back too). Called with the approved request.
   */
  async discardAmendment(actor: Actor, input: { requestId: number; version: number }) {
    return this.transaction(async (transaction) => {
      const { request } = await this.open(actor, input.requestId, input.version, transaction);
      const sourceCollection = request.get("sourceCollection") as string;
      const sourceKey = request.get("sourceKey") as string;
      await this.lockRecord(sourceCollection, sourceKey, transaction);
      const amendment = await this.openAmendment(sourceCollection, sourceKey, transaction, true);
      if (!amendment || String(amendment.get("baseRequestId")) !== String(request.get("id"))) {
        throw new ApprovalError("NOT_FOUND", "This request has no open amendment.");
      }
      if (amendment.get("actorId") !== actor.userId) {
        throw new ApprovalError(
          "FORBIDDEN",
          "Only the user who requested the amendment can discard it.",
        );
      }
      const submitted = amendment.get("requestId") as number | null;
      if (submitted !== null) {
        const last = await this.store
          .model("mhdApprovalRequests")
          .findOne({ where: { id: submitted }, attributes: ["status"], transaction });
        if (last?.get("status") === "in_review") {
          throw new ApprovalError(
            "SUBMISSION_ACTIVE",
            "The amendment is in review. Withdraw it instead.",
          );
        }
      }
      await this.restoreAmendment(amendment, "discarded", actor.userId, undefined, transaction);
      await request.update({ version: (request.get("version") as number) + 1 }, { transaction });
      return this.summary(request);
    });
  }

  /**
   * Closes an approved amendment: the amended version is kept for the comparison, the
   * revision number is written, and the status field reads "approved" again.
   */
  private async applyAmendment(
    amendment: Model,
    actorId: UserId,
    transaction: Transaction,
  ): Promise<void> {
    const sourceCollection = amendment.get("sourceCollection") as string;
    const sourceKey = amendment.get("sourceKey") as string;
    const process = processRow(
      await this.findProcess(amendment.get("processId") as number, transaction),
    );
    const before = amendment.get("before") as StoredVersion;
    const after = await readVersion(
      this.db,
      {
        collectionName: sourceCollection,
        sourceKey,
        setting: { linesField: before.linesField },
        own: ownFields(process),
      },
      transaction,
    );
    await this.store.status.writeRevision(
      sourceCollection,
      sourceKey,
      process.amendment?.revisionField,
      amendment.get("revision") as number,
      transaction,
    );
    await this.store.status.write(
      sourceCollection,
      sourceKey,
      process.statusField ?? null,
      "approved",
      transaction,
    );
    await this.dropAmendmentMarkers(amendment.get("baseRequestId") as number, transaction);
    await amendment.update(
      { status: "applied", after, closedBy: actorId, closedHow: "approved", closedAt: new Date() },
      { transaction },
    );
    await this.store.model("mhdApprovalEvents").create(
      {
        requestId: amendment.get("baseRequestId"),
        type: "amendment_applied",
        actorId,
        data: { amendment: amendmentSummary(amendment) },
      },
      { transaction },
    );
  }

  /**
   * Sets the record and its lines back to the approved version (RESTORE_FAILED when a write
   * is refused), keeps the amended version for the comparison, restores the approval's locks
   * and status, and records the event on the approved request.
   */
  private async restoreAmendment(
    amendment: Model,
    how: "rejected" | "withdrawn" | "discarded",
    actorId: UserId,
    comment: string | undefined,
    transaction: Transaction,
  ): Promise<void> {
    const sourceCollection = amendment.get("sourceCollection") as string;
    const sourceKey = amendment.get("sourceKey") as string;
    const process = processRow(
      await this.findProcess(amendment.get("processId") as number, transaction),
    );
    const before = amendment.get("before") as StoredVersion;
    const after = await readVersion(
      this.db,
      {
        collectionName: sourceCollection,
        sourceKey,
        setting: { linesField: before.linesField },
        own: ownFields(process),
      },
      transaction,
    );
    await restoreVersion(this.db, sourceCollection, sourceKey, before, transaction);
    await this.store.status.write(
      sourceCollection,
      sourceKey,
      process.statusField ?? null,
      "approved",
      transaction,
    );
    await this.dropAmendmentMarkers(amendment.get("baseRequestId") as number, transaction);
    const base = await this.store.model("mhdApprovalRequests").findOne({
      where: { id: amendment.get("baseRequestId") },
      transaction,
    });
    if (base?.get("lockAfterApproval") === true) {
      const locks = await this.recordLocks(process, sourceCollection, sourceKey, transaction);
      await this.onLocking([...new Set(locks.map((l) => l.collectionName))]);
      await this.store.createLocks(base.get("id") as number, locks, transaction);
    }
    await amendment.update(
      { status: "restored", after, closedBy: actorId, closedHow: how, closedAt: new Date() },
      { transaction },
    );
    const info = { ...amendmentSummary(amendment), how };
    await this.store.model("mhdApprovalEvents").create(
      {
        requestId: amendment.get("baseRequestId"),
        type: "amendment_restored",
        actorId,
        comment: comment ?? null,
        data: { amendment: info },
      },
      { transaction },
    );
    if (base) {
      await this.emit(
        base,
        [{ type: "amendment_restored", data: { amendment: info } }],
        actorId,
        comment,
        { assigned: [], cancelled: [] },
        transaction,
      );
    }
  }

  /** Removes an amendment's markers: on the record and on its approved lines. */
  private async dropAmendmentMarkers(
    baseRequestId: number,
    transaction: Transaction,
  ): Promise<void> {
    await this.store.model("mhdApprovalLocks").destroy({
      where: { requestId: baseRequestId, recordKey: { [Op.startsWith]: amendmentMarker("") } },
      transaction,
    });
  }

  /** The record's open amendment, if any. Read after locking the record (`lockRecord`). */
  private async openAmendment(
    collectionName: string,
    sourceKey: string,
    transaction?: Transaction,
    lock = false,
  ): Promise<Model | null> {
    return this.store.model("mhdApprovalAmendments").findOne({
      where: { sourceCollection: collectionName, sourceKey, status: "open" },
      ...(transaction ? { transaction } : {}),
      ...(transaction && lock ? { lock: transaction.LOCK.UPDATE } : {}),
    });
  }

  /**
   * Row lock on a source record. Every change to an amendment takes it first, after the
   * request's own row: amendments of one record are serialised with its submissions.
   */
  private async lockRecord(
    collectionName: string,
    sourceKey: string,
    transaction: Transaction,
  ): Promise<void> {
    const collection = this.db.getCollection(collectionName);
    if (!collection) return;
    await collection.model.findOne({
      where: { [primaryKey(collection)]: sourceKey },
      attributes: [primaryKey(collection)],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  /**
   * The record's current approval: its latest approved (or cancelled) request. Requests after
   * it are amendments that were rejected, withdrawn or discarded (the record was set back to
   * it). A later approved amendment replaces it; a cancelled one leaves no current approval.
   */
  private async currentApprovalId(
    collectionName: string,
    sourceKey: string,
    transaction?: Transaction,
  ): Promise<string | null> {
    const latest = await this.store.model("mhdApprovalRequests").findOne({
      where: {
        sourceCollection: collectionName,
        sourceKey,
        status: { [Op.in]: ["approved", "partially_approved", "cancelled"] },
      },
      attributes: ["id", "status"],
      order: [["id", "DESC"]],
      ...(transaction ? { transaction } : {}),
    });
    return latest && latest.get("status") !== "cancelled" ? String(latest.get("id")) : null;
  }

  /** The number of an amendment's request: the approved request's number and the revision. */
  private async amendmentNumber(amendment: Model, transaction: Transaction) {
    const base = await this.store.model("mhdApprovalRequests").findOne({
      where: { id: amendment.get("baseRequestId") },
      attributes: ["number"],
      transaction,
    });
    const number = base?.get("number") as string | null | undefined;
    if (!number) return null;
    return `${number.replace(/-R\d+$/, "")}-R${amendment.get("revision") as number}`;
  }

  /**
   * A cancellation applies to the record's current approval: its latest request, with no
   * amendment open.
   */
  private async requireCurrentApproval(request: Model, transaction: Transaction): Promise<void> {
    const sourceCollection = request.get("sourceCollection") as string;
    const sourceKey = request.get("sourceKey") as string;
    await this.lockRecord(sourceCollection, sourceKey, transaction);
    if (await this.openAmendment(sourceCollection, sourceKey, transaction)) {
      throw new ApprovalError(
        "AMENDMENT_OPEN",
        "This record has an open amendment. Submit or discard it before cancelling.",
      );
    }
    if (
      (await this.currentApprovalId(sourceCollection, sourceKey, transaction)) !==
      String(request.get("id"))
    ) {
      throw new ApprovalError(
        "NOT_CANCELLABLE",
        "A later request replaced this approval. Cancel the record's latest approval.",
      );
    }
  }

  /**
   * The process's cancel guard: no record of its collection may point to this record. Counted
   * without the actor's permissions (they may not see that collection) and only the count is
   * told. A guard that no longer fits the database refuses the cancellation.
   */
  private async requireNothingGuarded(request: Model, transaction: Transaction): Promise<void> {
    const process = await this.store.model("mhdApprovalProcesses").findOne({
      where: { id: request.get("processId") },
      attributes: ["cancelGuard"],
      transaction,
    });
    const guard = process?.get("cancelGuard") as ProcessRow["cancelGuard"];
    if (!guard) return;
    const { collection, foreignKey } = cancelGuardBinding(
      this.db,
      request.get("sourceCollection") as string,
      guard,
    );
    const count = await collection.model.count({
      where: { [foreignKey]: request.get("sourceKey") },
      transaction,
    });
    if (count > 0) {
      throw new ApprovalError(
        "CANCEL_BLOCKED",
        `This approval cannot be cancelled: ${count} record(s) of "${collection.name}" point to this record.`,
        { count, collectionName: collection.name },
      );
    }
  }

  private summary(request: Model) {
    return {
      id: request.get("id") as number,
      status: request.get("status") as RequestStatus,
      version: request.get("version") as number,
    };
  }

  // ---------------------------------------------------------------- reading

  async get(actor: Actor, requestId: number) {
    const request = await this.store
      .model("mhdApprovalRequests")
      .findOne({ where: { id: requestId } });
    if (!request) throw new ApprovalError("NOT_FOUND", "Approval request not found.");
    const tasks = await this.store
      .model("mhdApprovalTasks")
      .findAll({ where: { requestId }, order: [["id", "ASC"]] });
    const taskUsers = new Set(tasks.map((t) => t.get("userId") as string));
    if (!this.canRead(actor, request, taskUsers)) {
      throw new ApprovalError("NOT_FOUND", "Approval request not found.");
    }
    const sourceCollection = request.get("sourceCollection") as string;
    const sourceKey = request.get("sourceKey") as string;
    await requireVisibleRecord(actor, this.db, sourceCollection, sourceKey);

    const state = await this.store.loadState(request);
    const [decisions, events] = await Promise.all([
      this.store
        .model("mhdApprovalDecisions")
        .findAll({ where: { requestId }, order: [["id", "ASC"]] }),
      this.store
        .model("mhdApprovalEvents")
        .findAll({ where: { requestId }, order: [["id", "ASC"]] }),
    ]);
    const initiatorId = request.get("initiatorId") as string;
    const process = await this.store.model("mhdApprovalProcesses").findOne({
      where: { id: request.get("processId") },
      attributes: ["customPage", "itemsField"],
    });
    // The record's amendments: the one this request submits, and the one open on it.
    const amendments = await this.store.model("mhdApprovalAmendments").findAll({
      where: { sourceCollection, sourceKey },
      attributes: [
        "id",
        "revision",
        "status",
        "reason",
        "actorId",
        "baseRequestId",
        "requestId",
        "closedHow",
        "closedAt",
        "createdAt",
      ],
      order: [["id", "ASC"]],
    });
    const names = await this.store.userNames([
      initiatorId,
      ...state.steps.flatMap((s) => s.reviewerIds),
      ...events.map((e) => e.get("actorId") as string).filter(Boolean),
      ...amendments.map((a) => a.get("actorId") as string),
    ]);
    const user = (id: string | null | undefined) =>
      id ? { id, name: names.get(id) ?? `#${id}` } : null;

    return {
      id: request.get("id"),
      number: (request.get("number") as string | null) ?? null,
      processId: Number(request.get("processId")),
      processTitle: request.get("processTitle"),
      // Show the process's designed page (a deleted process falls back to the built-in one).
      customPage: process?.get("customPage") === true,
      mode: request.get("mode"),
      // The line items association (mode "items"), for the designed page's default layout.
      itemsField:
        request.get("mode") === "items"
          ? ((process?.get("itemsField") as string | null | undefined) ?? null)
          : null,
      sourceCollection,
      sourceKey,
      itemsCollection: request.get("itemsCollection"),
      title: this.displayTitle(actor, request),
      status: state.status,
      version: request.get("version"),
      currentStep: state.currentStep,
      initiator: user(initiatorId),
      previousRequestId: request.get("previousRequestId"),
      createdAt: request.get("createdAt"),
      completedAt: request.get("completedAt"),
      steps: state.steps.map((step, index) => ({
        id: step.id,
        title: step.title,
        agreement: step.agreement,
        reviewers: step.reviewerIds.map((id) => ({
          ...user(id),
          task: (tasks
            .find((t) => t.get("stepIndex") === index && t.get("userId") === id)
            ?.get("status") ?? null) as string | null,
          ...(step.agreement === "sequence"
            ? { tier: tiersOf(step).findIndex((tier) => tier.includes(id)) }
            : {}),
        })),
      })),
      items: state.items.map((item) => ({
        key: item.id,
        status: item.status,
        steps: state.steps.map((step, index) => stepOutcome(step, index, item.id, state.decisions)),
      })),
      decisions: decisions.map((d) => ({
        stepIndex: d.get("stepIndex"),
        itemKey: d.get("itemKey"),
        user: user(d.get("userId") as string),
        decision: d.get("decision"),
        comment: d.get("comment"),
        createdAt: d.get("createdAt"),
      })),
      events: events.map((e) => ({
        type: e.get("type"),
        actor: user(e.get("actorId") as string | null),
        stepIndex: e.get("stepIndex"),
        comment: e.get("comment"),
        data: e.get("data"),
        createdAt: e.get("createdAt"),
      })),
      snapshot: await this.readableSnapshot(actor, request),
      // The amendment this request submits, and the record's amendments (for links).
      amendmentId:
        request.get("amendmentId") === null || request.get("amendmentId") === undefined
          ? null
          : Number(request.get("amendmentId")),
      amendments: amendments.map((a) => ({
        id: Number(a.get("id")),
        revision: a.get("revision"),
        status: a.get("status"),
        reason: a.get("reason"),
        actor: user(a.get("actorId") as string),
        baseRequestId: Number(a.get("baseRequestId")),
        requestId:
          a.get("requestId") === null || a.get("requestId") === undefined
            ? null
            : Number(a.get("requestId")),
        closedHow: a.get("closedHow") ?? null,
        closedAt: a.get("closedAt") ?? null,
        createdAt: a.get("createdAt"),
      })),
      permissions: await this.permissions(actor, request, state),
    };
  }

  /**
   * What an amendment changed, for a reader of its request: the request that submits it,
   * or the approved request it reopened. Compared with the approved version: the amended
   * version once closed, the record as it is now while open. Only fields the reader may
   * read, and related records by their title when the reader may see them.
   */
  async amendmentDiff(actor: Actor, requestId: number) {
    const request = await this.store
      .model("mhdApprovalRequests")
      .findOne({ where: { id: requestId } });
    if (!request || !this.canRead(actor, request, await this.taskUsers(requestId))) {
      throw new ApprovalError("NOT_FOUND", "Approval request not found.");
    }
    const sourceCollection = request.get("sourceCollection") as string;
    const sourceKey = request.get("sourceKey") as string;
    await requireVisibleRecord(actor, this.db, sourceCollection, sourceKey);
    const Amendments = this.store.model("mhdApprovalAmendments");
    const own = request.get("amendmentId");
    const amendment =
      own !== null && own !== undefined
        ? await Amendments.findOne({ where: { id: own } })
        : await Amendments.findOne({
            where: { baseRequestId: request.get("id"), status: "open" },
          });
    if (!amendment) throw new ApprovalError("NOT_FOUND", "This request has no amendment.");
    const before = amendment.get("before") as StoredVersion;
    let after = amendment.get("after") as StoredVersion | null;
    if (!after) {
      const process = processRow(await this.findProcess(amendment.get("processId") as number));
      after = await this.transaction((transaction) =>
        readVersion(
          this.db,
          {
            collectionName: sourceCollection,
            sourceKey,
            setting: { linesField: before.linesField },
            own: ownFields(process),
          },
          transaction,
          false,
        ),
      );
    }
    return {
      amendment: { ...amendmentSummary(amendment), status: amendment.get("status") },
      ...(await this.presentDiff(actor, sourceCollection, diffVersions(before, after))),
    };
  }

  /** A diff by column, as the reader may see it: by field, related records as `{ key, title }`. */
  private async presentDiff(actor: Actor, collectionName: string, diff: VersionDiff) {
    type Change = { field: string; before: unknown; after: unknown };
    // Related records to show by title; dropped when the reader may not see them.
    const pending: Array<{ target: string; key: string; value: Data; drop: () => void }> = [];

    /** Columns of a collection mapped to the fields a reader may see. */
    const fieldsOf = (name: string) => {
      const collection = this.db.getCollection(name);
      const readable = readableFields(actor, name);
      const byColumn = new Map<string, { field: string; target?: string; targetKey?: string }>();
      if (!collection || !readable) return { byColumn, collection };
      const shown = snapshotFields(collection, [...collection.fields.keys()]);
      for (const f of shown) {
        if (readable !== "all" && !readable.has(f.name)) continue;
        const field = collection.getField(f.name);
        if (field?.type === "belongsTo") {
          const target = this.db.getCollection(field.target as string);
          if (!target) continue;
          byColumn.set(field.options.foreignKey as string, {
            field: f.name,
            target: target.name,
            targetKey: (field.options.targetKey as string | undefined) ?? primaryKey(target),
          });
        } else if (!isAssociation(field)) {
          byColumn.set(f.name, { field: f.name });
        }
      }
      return { byColumn, collection };
    };
    const related = (target: string, key: unknown, drop: () => void) => {
      if (key === null || key === undefined) return null;
      const value: Data = { key, title: null };
      pending.push({ target, key: String(key), value, drop });
      return value;
    };
    const valuesOf = (map: ReturnType<typeof fieldsOf>["byColumn"], values: Data) => {
      const result: Data = {};
      for (const [column, value] of Object.entries(values)) {
        const f = map.get(column);
        if (!f) continue;
        result[f.field] = f.target
          ? related(f.target, value, () => Reflect.deleteProperty(result, f.field))
          : value;
      }
      return result;
    };
    const changesOf = (
      map: ReturnType<typeof fieldsOf>["byColumn"],
      list: Array<{ column: string; before: unknown; after: unknown }>,
    ) => {
      const result: Change[] = [];
      for (const c of list) {
        const f = map.get(c.column);
        if (!f) continue;
        const change: Change = { field: f.field, before: c.before, after: c.after };
        if (f.target) {
          const drop = () => {
            const i = result.indexOf(change);
            if (i >= 0) result.splice(i, 1);
          };
          change.before = related(f.target, c.before, drop);
          change.after = related(f.target, c.after, drop);
        }
        result.push(change);
      }
      return result;
    };

    const record = fieldsOf(collectionName);
    const recordChanges = changesOf(record.byColumn, diff.record);
    let lines: {
      added: Array<{ key: string; values: Data }>;
      removed: Array<{ key: string; values: Data }>;
      changed: Array<{ key: string; values: Data; changes: Change[] }>;
    } | null = null;
    let lineFields: SnapshotField[] = [];
    if (diff.lines) {
      const l = fieldsOf(diff.lines.collectionName);
      if (l.collection && readableFields(actor, diff.lines.collectionName)) {
        const added = diff.lines.added.map((r) => ({
          key: r.key,
          values: valuesOf(l.byColumn, r.values),
        }));
        const removed = diff.lines.removed.map((r) => ({
          key: r.key,
          values: valuesOf(l.byColumn, r.values),
        }));
        const changed = diff.lines.changed.map((r) => ({
          key: r.key,
          values: valuesOf(l.byColumn, r.values),
          changes: changesOf(l.byColumn, r.changes),
        }));
        lines = { added, removed, changed };
        lineFields = snapshotFields(
          l.collection,
          [...l.byColumn.values()].map((f) => f.field),
        );
      }
    }

    // Titles of related records the reader may see (title field and record); others dropped.
    const byTarget = new Map<string, Set<string>>();
    for (const p of pending)
      byTarget.set(p.target, (byTarget.get(p.target) ?? new Set()).add(p.key));
    const titles = new Map<string, Map<string, unknown>>();
    for (const [target, keys] of byTarget) {
      const collection = this.db.getCollection(target);
      const title = titleFieldOf(collection);
      const map = new Map<string, unknown>();
      titles.set(target, map);
      if (!collection || !title || !canReadField(actor, target, title)) continue;
      const visible = await visibleKeys(actor, this.db, target, [...keys]);
      if (visible.size === 0) continue;
      const pk = primaryKey(collection);
      const rows = await collection.model.findAll({
        where: { [pk]: [...visible] },
        attributes: [pk, title],
      });
      for (const row of rows) map.set(String(row.get(pk)), row.get(title));
    }
    for (const p of pending) {
      const map = titles.get(p.target);
      if (map?.has(p.key)) p.value.title = map.get(p.key);
      else p.drop();
    }
    // A line whose only changes the reader may not see is not shown as changed.
    if (lines) lines.changed = lines.changed.filter((r) => r.changes.length > 0);
    return {
      record: recordChanges,
      lines,
      fields: {
        record: snapshotFields(
          record.collection,
          [...record.byColumn.values()].map((f) => f.field),
        ),
        lines: lineFields,
      },
    };
  }

  /**
   * The audit snapshot, reduced to what the reader may see today: their permitted
   * fields on the source and item collections, and only items within their data scope.
   * A related record's title is kept only when the reader may read that field and that
   * record (data scope) on its collection.
   * `fields` describes the values worth showing (titles, choices), in the collection's order.
   */
  private async readableSnapshot(actor: Actor, request: Model) {
    const stored = (request.get("snapshot") ?? {}) as {
      record?: Data;
      items?: Array<{ key: string; values: Data }>;
    };
    const pick = (
      collectionName: string,
      values: Data | undefined,
      fields: Set<string> | "all",
    ) => {
      const collection = this.db.getCollection(collectionName);
      const result: Data = {};
      for (const [name, value] of Object.entries(values ?? {})) {
        if (fields !== "all" && !fields.has(name)) continue;
        const field = collection?.getField(name);
        if (isAssociation(field)) {
          const target = field?.target as string;
          const title = titleFieldOf(this.db.getCollection(target));
          if (value !== null && (!title || !canReadField(actor, target, title))) continue;
        }
        result[name] = value;
      }
      return result;
    };
    const sourceCollection = request.get("sourceCollection") as string;
    const recordFields = readableFields(actor, sourceCollection);
    const record = recordFields ? pick(sourceCollection, stored.record, recordFields) : {};
    // Fields the plugin writes itself (status, revision) are not part of the document;
    // older requests stored them, so they are left out here, as read. A deleted process
    // leaves the snapshot as it was.
    const process = await this.store.model("mhdApprovalProcesses").findOne({
      where: { id: request.get("processId") },
      attributes: ["statusField", "amendment"],
    });
    if (process) {
      for (const name of ownFields(processRow(process))) Reflect.deleteProperty(record, name);
    }

    let items: Array<{ key: string; values: Data }> = [];
    const itemsCollection = request.get("itemsCollection") as string | null;
    if (itemsCollection && stored.items?.length && this.db.getCollection(itemsCollection)) {
      const itemFields = readableFields(actor, itemsCollection);
      if (itemFields) {
        const visible = await visibleKeys(
          actor,
          this.db,
          itemsCollection,
          stored.items.map((i) => i.key),
        );
        items = stored.items
          .filter((i) => visible.has(i.key))
          .map((i) => ({ key: i.key, values: pick(itemsCollection, i.values, itemFields) }));
      }
    }
    await this.dropHiddenRelated(actor, [
      { collectionName: sourceCollection, values: record },
      ...(itemsCollection
        ? items.map((i) => ({ collectionName: itemsCollection, values: i.values }))
        : []),
    ]);
    return {
      record,
      items,
      fields: {
        record: snapshotFields(this.db.getCollection(sourceCollection), Object.keys(record)),
        // The items' link back to the record says nothing new on its page.
        items: itemsCollection
          ? snapshotFields(
              this.db.getCollection(itemsCollection),
              items.flatMap((i) => Object.keys(i.values)),
            ).filter((f) => !this.linksTo(itemsCollection, f.name, sourceCollection))
          : [],
      },
    };
  }

  /**
   * Removes related records (`{ key, title }`) outside the reader's data scope on their
   * collection: reading the title field is not enough to see a given related record.
   */
  private async dropHiddenRelated(
    actor: Actor,
    entries: Array<{ collectionName: string; values: Data }>,
  ) {
    const found: Array<{ values: Data; name: string; target: string; key: string }> = [];
    for (const { collectionName, values } of entries) {
      const collection = this.db.getCollection(collectionName);
      for (const [name, value] of Object.entries(values)) {
        const field = collection?.getField(name);
        if (!isAssociation(field) || value === null || typeof value !== "object") continue;
        const key = (value as Data).key;
        const target = field?.target as string;
        if (key === null || key === undefined || !this.db.getCollection(target)) {
          Reflect.deleteProperty(values, name);
          continue;
        }
        found.push({ values, name, target, key: String(key) });
      }
    }
    const byTarget = new Map<string, string[]>();
    for (const f of found) byTarget.set(f.target, [...(byTarget.get(f.target) ?? []), f.key]);
    const visible = new Map<string, Set<string>>();
    for (const [target, keys] of byTarget) {
      visible.set(target, await visibleKeys(actor, this.db, target, keys));
    }
    for (const f of found) {
      if (!visible.get(f.target)?.has(f.key)) Reflect.deleteProperty(f.values, f.name);
    }
  }

  private linksTo(collectionName: string, fieldName: string, target: string): boolean {
    const field = this.db.getCollection(collectionName)?.getField(fieldName);
    return field?.type === "belongsTo" && field.target === target;
  }

  /**
   * The matrix rows that concern a record: of the process's document type, active, and
   * equal to the record on every matching field. `null` when the record lacks a value
   * to match (then no row concerns it).
   */
  private matrixScope(m: ProcessMatrix, sourceName: string, record: Data) {
    const table = this.db.getCollection(m.collectionName);
    const source = this.db.getCollection(sourceName);
    if (!table || !source) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        "The approval matrix collection no longer exists.",
      );
    }
    /** The value a belongs-to field compares by (its foreign key), or the plain value. */
    const column = (fieldName: string) => {
      const field = table.getField(fieldName);
      return field?.type === "belongsTo" ? (field.options.foreignKey as string) : fieldName;
    };
    const recordValue = (fieldName: string) => {
      const field = source.getField(fieldName);
      if (field?.type === "belongsTo") {
        const fk = record[field.options.foreignKey as string];
        if (fk !== undefined) return fk;
        const related = record[fieldName] as Data | null | undefined;
        const key = (field.options.targetKey as string | undefined) ?? "id";
        return related ? related[key] : null;
      }
      return record[fieldName];
    };
    const filter: Data[] = [];
    if (m.typeField) filter.push({ [column(m.typeField)]: m.typeValue });
    if (m.activeField) filter.push({ [m.activeField]: true });
    for (const match of m.matches) {
      const value = recordValue(match.recordField);
      // Only plain values and dates: another object (a JSON field, even of a process saved
      // before it was refused) would be read by the query as filter operators, e.g. {"$ne": …}.
      const plainValue =
        ["string", "number", "boolean", "bigint"].includes(typeof value) ||
        (value instanceof Date && !Number.isNaN(value.getTime()));
      if (!plainValue || value === "") return null;
      filter.push({ [column(match.matrixField)]: value });
    }
    return { table, column, filter };
  }

  /**
   * Who may submit a record, from the approval matrix: the users of its rows marked as
   * initiators (`participationField` = `initiatorValue`). `null` when the process does
   * not take its initiators from the matrix. Read with the system's rights.
   */
  private async matrixInitiators(
    process: ProcessRow,
    sourceName: string,
    record: Data,
    transaction?: Transaction,
  ): Promise<string[] | null> {
    const m = process.matrix;
    if (!m?.participationField || m.initiatorValue === undefined) return null;
    const scope = this.matrixScope(m, sourceName, record);
    if (!scope) return [];
    const user = scope.table.getField(m.userField);
    const rows: Model[] = await this.db.getRepository(m.collectionName).find({
      filter: {
        $and: [...scope.filter, { [scope.column(m.participationField)]: m.initiatorValue }],
      },
      ...(isAssociation(user) ? { appends: [m.userField] } : {}),
      limit: MATRIX_ROW_LIMIT + 1,
      ...(transaction ? { transaction } : {}),
    });
    if (rows.length > MATRIX_ROW_LIMIT) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        `More than ${MATRIX_ROW_LIMIT} initiator rows of the approval matrix match this record.`,
      );
    }
    return [...new Set(rows.flatMap((r) => userIdsFrom((r.toJSON() as Data)[m.userField])))];
  }

  /** Throws unless the matrix lists `userId` as an initiator of the record (when it is used). */
  private async requireMatrixInitiator(
    process: ProcessRow,
    sourceName: string,
    record: Data,
    userId: UserId,
    self: boolean,
    transaction?: Transaction,
  ): Promise<void> {
    const initiators = await this.matrixInitiators(process, sourceName, record, transaction);
    if (initiators === null || initiators.includes(userId)) return;
    throw new ApprovalError(
      "NOT_ELIGIBLE",
      initiators.length === 0
        ? "The approval matrix has no initiator for this record, so nobody can submit it."
        : self
          ? "You are not an initiator of this record in the approval matrix."
          : "The initiator is not an initiator of this record in the approval matrix.",
    );
  }

  /**
   * Reviewers from the process's approval matrix, per step id: the users of the
   * matrix rows of the process's document type, active, and matching the record on the
   * configured fields (except initiator rows); in the matrix's order.
   * Read with the system's rights: the initiator need not see the matrix.
   */
  private async matrixReviewers(
    process: ProcessRow,
    sourceName: string,
    record: Data,
    transaction: Transaction,
  ): Promise<Map<string, string[][]>> {
    const result = new Map<string, string[][]>();
    const m = process.matrix;
    const steps = process.steps.filter((s) => s.fromMatrix);
    if (!m || steps.length === 0) return result;
    const scope = this.matrixScope(m, sourceName, record);
    // A record without a matching value matches no row (its steps then fail or are skipped).
    if (!scope) return result;
    const { table, column } = scope;
    const user = table.getField(m.userField);
    const rows: Model[] = await this.db.getRepository(m.collectionName).find({
      filter: scope.filter.length ? { $and: scope.filter } : {},
      ...(isAssociation(user) ? { appends: [m.userField] } : {}),
      sort: [...(m.orderField ? [m.orderField] : []), primaryKey(table)],
      limit: MATRIX_ROW_LIMIT + 1,
      transaction,
    });
    // Never decide on a partial list: a reviewer beyond the limit could be missed.
    if (rows.length > MATRIX_ROW_LIMIT) {
      throw new ApprovalError(
        "INVALID_PROCESS",
        `More than ${MATRIX_ROW_LIMIT} rows of the approval matrix match this record. Narrow the matrix (document type, matching fields, active rows).`,
      );
    }

    // Rows of initiators (see `matrixInitiators`) never review.
    const plainRows = rows
      .map((r) => r.toJSON() as Data)
      .filter((row) => !isInitiatorRow(m, row, column));
    // Turns by the order field: the database already sorted the rows by it (numbers,
    // text or dates alike); equal values share a turn and rows without one come last
    // (moved here: databases differ on where they put empty values).
    const orderOf = (row: Data): string | null => {
      if (!m.orderField) return "";
      const value = row[m.orderField];
      if (value === null || value === undefined || value === "") return null;
      return value instanceof Date ? value.toISOString() : JSON.stringify(value);
    };
    const ordered = plainRows
      .map((row, index) => ({ row, index, order: orderOf(row) }))
      .sort((a, b) => Number(a.order === null) - Number(b.order === null) || a.index - b.index);
    const seen = new Set<string>();
    const tiers: string[][] = [];
    let tier: string[] = [];
    let last: string | null | undefined;
    for (const { row, order } of ordered) {
      const ids = userIdsFrom(row[m.userField]).filter((id) => !seen.has(id));
      if (ids.length === 0) continue;
      ids.forEach((id) => seen.add(id));
      if (tiers.length === 0 || order !== last) {
        tier = [];
        tiers.push(tier);
      }
      tier.push(...ids);
      last = order;
    }
    for (const step of steps) result.set(step.id, tiers);
    return result;
  }

  /**
   * The number of a new request: a resubmission keeps the number of the request it
   * replaces; otherwise the next one from the process's format (none without a format).
   */
  private async requestNumber(
    process: ProcessRow,
    policy: { kind: string; previousRequestId?: string },
    transaction: Transaction,
  ): Promise<string | null> {
    if (policy.kind === "resubmit" && policy.previousRequestId) {
      const previous = await this.store.model("mhdApprovalRequests").findOne({
        where: { id: policy.previousRequestId },
        attributes: ["number"],
        transaction,
      });
      const kept = previous?.get("number") as string | null | undefined;
      if (kept) return kept;
    }
    const format = process.numberFormat;
    if (!format) return null;
    const now = new Date();
    const seq = await this.store.nextSequence(process.id, numberPeriod(format, now), transaction);
    return formatNumber(format, seq, now);
  }

  /** The frozen title, or "#<key>" when the reader may not see the field it came from. */
  private displayTitle(
    actor: Actor,
    request: Model,
    readable: Map<string, boolean> = new Map(),
  ): string {
    const titleField = request.get("titleField") as string | null;
    const collection = request.get("sourceCollection") as string;
    if (titleField) {
      // One permission check per collection and field, not per row of a list.
      const key = `${collection}\u0000${titleField}`;
      if (!readable.has(key)) readable.set(key, canReadField(actor, collection, titleField));
      if (readable.get(key)) return request.get("title") as string;
    }
    return `#${request.get("sourceKey") as string}`;
  }

  /** What the actor may do next — the client renders buttons from this, never its own rules. */
  private async permissions(actor: Actor, request: Model, state: EngineState) {
    const isInitiator = request.get("initiatorId") === actor.userId;
    const sourceCollection = request.get("sourceCollection") as string;
    const sourceKey = request.get("sourceKey") as string;
    const open = await this.openAmendment(sourceCollection, sourceKey);
    const latest =
      (await this.currentApprovalId(sourceCollection, sourceKey)) === String(request.get("id"));
    const current = state.status === "approved" && latest && !open;
    let canResubmit = false;
    if (isInitiator && ["returned", "rejected", "withdrawn"].includes(state.status)) {
      try {
        const process = await this.findProcess(request.get("processId") as number);
        const policy = submissionPolicy(
          await this.history(sourceCollection, sourceKey),
          actor.userId,
          String(request.get("processId")),
          open ? amendmentRef(open) : null,
        );
        const row = processRow(process);
        canResubmit =
          process.get("enabled") === true &&
          policy.kind === "resubmit" &&
          policy.previousRequestId === String(request.get("id")) &&
          // The initiator rules as they are now (the same checks as a submission).
          this.isInitiator(actor, row);
        if (canResubmit && usesMatrixInitiators(row)) {
          await this.requireMatrixInitiator(
            row,
            sourceCollection,
            await this.recordData(sourceCollection, sourceKey),
            actor.userId,
            true,
          );
        }
      } catch (error) {
        if (!(error instanceof ApprovalError)) throw error;
        canResubmit = false;
      }
    }
    let canAmend = false;
    if (current && request.get("mode") === "record" && hasCapability(actor, "amendApproved")) {
      try {
        const row = processRow(await this.findProcess(request.get("processId") as number));
        canAmend = !!row.amendment && row.enabled && this.isInitiator(actor, row);
        if (canAmend && usesMatrixInitiators(row)) {
          await this.requireMatrixInitiator(
            row,
            sourceCollection,
            await this.recordData(sourceCollection, sourceKey),
            actor.userId,
            true,
          );
        }
      } catch (error) {
        if (!(error instanceof ApprovalError)) throw error;
        canAmend = false;
      }
    }
    let canDiscardAmendment = false;
    if (
      open &&
      String(open.get("baseRequestId")) === String(request.get("id")) &&
      open.get("actorId") === actor.userId
    ) {
      const submitted = open.get("requestId") as number | null;
      const last = submitted
        ? await this.store
            .model("mhdApprovalRequests")
            .findOne({ where: { id: submitted }, attributes: ["status"] })
        : null;
      canDiscardAmendment = last?.get("status") !== "in_review";
    }
    return {
      decidableItemKeys: decidableItems(state, actor.userId),
      canReturn: isReviewer(state, actor.userId),
      canWithdraw: isInitiator && state.status === "in_review",
      // The record's current approval only: its latest request, with no amendment open.
      canCancel:
        (state.status === "approved" || state.status === "partially_approved") &&
        latest &&
        !open &&
        hasCapability(actor, "cancelApproved"),
      canAmend,
      canDiscardAmendment,
      canResubmit,
    };
  }

  async list(
    actor: Actor,
    input: {
      view: "pending" | "mine" | "involved" | "all";
      status?: RequestStatus[];
      processId?: number;
      search?: string;
      submittedFrom?: string;
      submittedTo?: string;
      page: number;
      pageSize: number;
    },
  ) {
    const Requests = this.store.model("mhdApprovalRequests");
    const where: Data[] = [];
    if (input.view === "pending" || input.view === "involved") {
      // The reader's tasks, as a subquery: a reviewer may have thousands of them.
      where.push({ id: { [Op.in]: this.taskRequests(actor.userId, input.view === "pending") } });
    } else if (input.view === "mine") {
      where.push({ initiatorId: actor.userId });
    } else {
      requireCapability(actor, "listAll");
    }
    if (input.status) where.push({ status: { [Op.in]: input.status } });
    if (input.processId) where.push({ processId: input.processId });
    if (input.submittedFrom) where.push({ createdAt: { [Op.gte]: new Date(input.submittedFrom) } });
    if (input.submittedTo) where.push({ createdAt: { [Op.lte]: new Date(input.submittedTo) } });

    // Every request's source must be visible to the reader (permissions and data scope),
    // and the count and pagination apply after that. A collection the reader views
    // without a data scope is allowed as a whole, in the query; records of a scoped one
    // are checked by key.
    const pairs = (await Requests.findAll({
      where: { [Op.and]: where },
      attributes: ["sourceCollection", "titleField"],
      // Column names (they differ from the attributes when the database is underscored).
      group: ["sourceCollection", "titleField"].map(
        (attribute) => Requests.rawAttributes[attribute]?.field ?? attribute,
      ),
      raw: true,
    })) as unknown as Array<{ sourceCollection: string; titleField: string | null }>;
    const open: string[] = [];
    const visibleIds: number[] = [];
    for (const name of new Set(pairs.map((p) => p.sourceCollection))) {
      if (!this.db.getCollection(name)) continue;
      let scope: Data | undefined;
      try {
        scope = await viewScope(actor, this.db, name);
      } catch (error) {
        if (error instanceof ApprovalError) continue;
        throw error;
      }
      if (!scope) {
        open.push(name);
        continue;
      }
      const rows = (await Requests.findAll({
        where: { [Op.and]: [...where, { sourceCollection: name }] },
        attributes: ["id", "sourceKey"],
        raw: true,
      })) as unknown as Array<{ id: number | string; sourceKey: string }>;
      const keys = await visibleKeys(
        actor,
        this.db,
        name,
        rows.map((r) => r.sourceKey),
      );
      for (const r of rows) if (keys.has(r.sourceKey)) visibleIds.push(Number(r.id));
    }
    const empty = { rows: [], count: 0, page: input.page, pageSize: input.pageSize };
    if (open.length === 0 && visibleIds.length === 0) return empty;
    where.push({
      [Op.or]: [
        // A source record may have been deleted since (once its request released it).
        ...open.map((name) => ({
          [Op.and]: [{ sourceCollection: name }, this.recordExists(name)],
        })),
        ...(visibleIds.length ? [{ id: { [Op.in]: visibleIds } }] : []),
      ],
    });
    if (input.search) where.push(await this.searchCondition(actor, input.search, pairs));
    const count = await Requests.count({ where: { [Op.and]: where } });
    const rows = await Requests.findAll({
      where: { [Op.and]: where },
      order: [["id", "DESC"]],
      limit: input.pageSize,
      offset: (input.page - 1) * input.pageSize,
    });
    const names = await this.store.userNames(rows.map((r) => r.get("initiatorId") as string));
    const readable = new Map<string, boolean>();
    return {
      rows: rows.map((r) => {
        const steps = r.get("steps") as FrozenStep[];
        const current = r.get("currentStep") as number;
        return {
          id: r.get("id"),
          number: (r.get("number") as string | null) ?? null,
          processId: r.get("processId"),
          processTitle: r.get("processTitle"),
          mode: r.get("mode"),
          sourceCollection: r.get("sourceCollection"),
          sourceKey: r.get("sourceKey"),
          title: this.displayTitle(actor, r, readable),
          status: r.get("status"),
          currentStepTitle:
            r.get("status") === "in_review" ? (steps[current]?.title ?? null) : null,
          initiator: {
            id: r.get("initiatorId"),
            name: names.get(r.get("initiatorId") as string) ?? `#${r.get("initiatorId")}`,
          },
          version: r.get("version"),
          createdAt: r.get("createdAt"),
          updatedAt: r.get("updatedAt"),
          completedAt: r.get("completedAt"),
        };
      }),
      count,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  /** `(SELECT requestId FROM tasks WHERE userId = … [AND status = 'pending'])`. */
  private taskRequests(userId: UserId, pendingOnly: boolean) {
    const { sequelize } = this.db;
    const Tasks = this.store.model("mhdApprovalTasks");
    const q = sequelize.getQueryInterface().queryGenerator as {
      quoteTable(table: unknown): string;
      quoteIdentifier(name: string): string;
    };
    const column = (name: string) => q.quoteIdentifier(Tasks.rawAttributes[name]?.field ?? name);
    const status = pendingOnly ? ` AND ${column("status")} = 'pending'` : "";
    return sequelize.literal(
      `(SELECT ${column("requestId")} FROM ${q.quoteTable(Tasks.getTableName())} WHERE ${column("userId")} = ${sequelize.escape(userId)}${status})`,
    );
  }

  /**
   * `EXISTS (…)`: the request's source record still exists in `collectionName` (it may
   * have been deleted once its request released it). The stored key (text) is cast to
   * the primary key's type, so the lookup uses the primary key index; the cast applies
   * only to rows of this collection, whose keys all have that type.
   */
  private recordExists(collectionName: string) {
    const { model } = this.db.getCollection(collectionName);
    const { sequelize } = this.db;
    const Requests = this.store.model("mhdApprovalRequests");
    const q = sequelize.getQueryInterface().queryGenerator as {
      quoteTable(table: unknown): string;
      quoteIdentifier(name: string): string;
    };
    const mysql = ["mysql", "mariadb"].includes(sequelize.getDialect());
    const pk = model.primaryKeyAttribute;
    const attribute = model.rawAttributes[pk];
    const column = `o.${q.quoteIdentifier(attribute?.field ?? pk)}`;
    const outer = (name: string) =>
      `${q.quoteIdentifier(Requests.name)}.${q.quoteIdentifier(Requests.rawAttributes[name]?.field ?? name)}`;
    const key = `CASE WHEN ${outer("sourceCollection")} = ${sequelize.escape(collectionName)} THEN ${outer("sourceKey")} END`;
    const type = String((attribute?.type as { key?: string } | undefined)?.key ?? "");
    let condition: string;
    if (["INTEGER", "BIGINT", "SMALLINT", "TINYINT", "MEDIUMINT"].includes(type)) {
      condition = `${column} = CAST(${key} AS ${mysql ? "SIGNED" : "BIGINT"})`;
    } else if (type === "UUID" && !mysql) {
      condition = `${column} = CAST(${key} AS UUID)`;
    } else if (["STRING", "CHAR", "TEXT", "UUID"].includes(type)) {
      condition = `${column} = ${key}`;
    } else {
      // Another key type: compare as text (correct, without the index).
      condition = `CAST(${column} AS ${mysql ? "CHAR" : "TEXT"}) = ${key}`;
    }
    return sequelize.literal(
      `EXISTS (SELECT 1 FROM ${q.quoteTable(model.getTableName())} AS o WHERE ${condition})`,
    );
  }

  /**
   * The condition for a search, ignoring case: the request number (or `#id`), the title
   * where the reader may read the field it came from (so a hidden title cannot be
   * probed), or the initiator's name.
   */
  private async searchCondition(
    actor: Actor,
    search: string,
    pairs: Array<{ sourceCollection: string; titleField: string | null }>,
  ): Promise<Data> {
    const needle = search.toLowerCase();
    // The text itself, not LIKE wildcards.
    const pattern = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const { sequelize } = this.db;
    /** `LOWER(column) LIKE pattern`, for an attribute of a model. */
    const contains = (model: ModelStatic, attribute: string) =>
      sequelize.where(
        sequelize.fn("LOWER", sequelize.col(model.rawAttributes[attribute]?.field ?? attribute)),
        { [Op.like]: pattern },
      );
    const Requests = this.store.model("mhdApprovalRequests");
    const Users = this.db.getModel("users");
    const or: unknown[] = [contains(Requests, "number")];
    const id = /^#?(\d{1,15})$/.exec(needle);
    if (id) or.push({ id: Number(id[1]) });
    // Initiators by the name the list shows: nickname, else username.
    const users = await Users.findAll({
      where: { [Op.or]: [contains(Users, "nickname"), contains(Users, "username")] },
      attributes: ["id", "nickname", "username"],
    });
    const initiators = users
      .filter((u) =>
        String((u.get("nickname") as string) || (u.get("username") as string) || "")
          .toLowerCase()
          .includes(needle),
      )
      .map((u) => String(u.get("id")));
    if (initiators.length) or.push({ initiatorId: { [Op.in]: initiators } });
    for (const { sourceCollection, titleField } of pairs) {
      if (!titleField || !this.db.getCollection(sourceCollection)) continue;
      if (!canReadField(actor, sourceCollection, titleField)) continue;
      or.push({ [Op.and]: [{ sourceCollection }, { titleField }, contains(Requests, "title")] });
    }
    return { [Op.or]: or };
  }

  /** Which processes the actor can use for this record, and its current approval state. */
  async eligibility(actor: Actor, input: { collectionName: string; sourceKey: string | number }) {
    // Approvals exist only on business collections: nothing to say about any other name.
    if (!isSourceCollection(this.db.getCollection(input.collectionName))) {
      return { latest: null, processes: [] };
    }
    await requireVisibleRecord(actor, this.db, input.collectionName, input.sourceKey);
    const sourceKey = String(input.sourceKey);
    const history = await this.history(input.collectionName, sourceKey);
    const latest = history.at(-1);
    const amendment = await this.openAmendment(input.collectionName, sourceKey);
    const processes = await this.store.model("mhdApprovalProcesses").findAll({
      where: { collectionName: input.collectionName, enabled: true },
      order: [["id", "ASC"]],
    });
    // The record, read once and only for processes whose initiators depend on it.
    let record: Data | undefined;
    const results = [];
    for (const row of processes) {
      results.push(
        await (async () => {
          const process = processRow(row);
          if (!this.isInitiator(actor, process)) {
            return {
              id: process.id,
              title: process.title,
              canSubmit: false,
              reason: "NOT_ELIGIBLE",
            };
          }
          try {
            if (usesMatrixInitiators(process)) {
              record ??= await this.recordData(input.collectionName, sourceKey);
              await this.requireMatrixInitiator(
                process,
                input.collectionName,
                record,
                actor.userId,
                true,
              );
            }
            submissionPolicy(
              history,
              actor.userId,
              String(process.id),
              amendment ? amendmentRef(amendment) : null,
            );
            return { id: process.id, title: process.title, canSubmit: true, reason: null };
          } catch (error) {
            if (!(error instanceof ApprovalError)) throw error;
            return { id: process.id, title: process.title, canSubmit: false, reason: error.code };
          }
        })(),
      );
    }
    return {
      latest: latest
        ? {
            id: Number(latest.id),
            status:
              amendment && String(amendment.get("baseRequestId")) === latest.id
                ? ("in_amendment" as const)
                : latest.status,
          }
        : null,
      processes: results,
    };
  }

  /** A record's values as stored, for matching it against the approval matrix. */
  private async recordData(
    collectionName: string,
    sourceKey: string,
    transaction?: Transaction,
  ): Promise<Data> {
    const record = await this.db
      .getRepository(collectionName)
      .findOne({ filterByTk: sourceKey, ...(transaction ? { transaction } : {}) });
    if (!record) throw new ApprovalError("SOURCE_FORBIDDEN", "The record does not exist.");
    return record.toJSON() as Data;
  }

  /** Latest approval status per record, for badges. Records the actor cannot view are omitted. */
  async statuses(
    actor: Actor,
    input: { collectionName: string; sourceKeys: Array<string | number> },
  ) {
    if (!isSourceCollection(this.db.getCollection(input.collectionName))) return {};
    const visible = await visibleKeys(actor, this.db, input.collectionName, input.sourceKeys);
    if (visible.size === 0) return {};
    const rows = await this.store.model("mhdApprovalRequests").findAll({
      where: { sourceCollection: input.collectionName, sourceKey: { [Op.in]: [...visible] } },
      attributes: ["id", "sourceKey", "status", "amendmentId"],
      order: [["id", "DESC"]],
    });
    const result: Record<string, { requestId: number; status: RecordFieldStatus }> = {};
    const amendmentOf = new Map<string, unknown>();
    for (const row of rows) {
      const key = row.get("sourceKey") as string;
      if (result[key]) continue;
      result[key] = {
        requestId: Number(row.get("id")),
        status: row.get("status") as RequestStatus,
      };
      amendmentOf.set(key, row.get("amendmentId"));
    }
    // As the status field reads (see `StatusWriter.amendmentStates`): an open amendment not
    // submitted yet, or a rejected or withdrawn one that set the record back.
    const amendments = await this.store.model("mhdApprovalAmendments").findAll({
      where: {
        sourceCollection: input.collectionName,
        sourceKey: { [Op.in]: Object.keys(result) },
        status: { [Op.in]: ["open", "restored"] },
      },
      attributes: ["id", "sourceKey", "status", "baseRequestId"],
    });
    for (const a of amendments) {
      const key = a.get("sourceKey") as string;
      const latest = result[key];
      if (!latest) continue;
      if (a.get("status") === "open" && Number(a.get("baseRequestId")) === latest.requestId) {
        latest.status = "in_amendment";
      } else if (
        a.get("status") === "restored" &&
        String(a.get("id")) === String(amendmentOf.get(key))
      ) {
        latest.status = "approved";
      }
    }
    return result;
  }
}

/** Whether the process takes its initiators from the approval matrix. */
function usesMatrixInitiators(process: ProcessRow): boolean {
  return !!process.matrix?.participationField && process.matrix.initiatorValue !== undefined;
}

/** Whether a matrix row lists an initiator (see `matrixInitiators`), not a reviewer. */
function isInitiatorRow(
  m: ProcessMatrix,
  row: Data,
  column: (fieldName: string) => string,
): boolean {
  if (!m.participationField || m.initiatorValue === undefined) return false;
  const value = row[column(m.participationField)];
  return value !== null && value !== undefined && String(value) === String(m.initiatorValue);
}

/** The fields the plugin writes itself on the record: never stored or set back by an amendment. */
/** The lines a process locks with its records (see `lockedLines`); none when they no longer fit. */
function linesOf(db: Database, process: ProcessRow) {
  try {
    return lockedLines(db, {
      collectionName: process.collectionName,
      mode: process.mode,
      itemsField: process.itemsField ?? undefined,
      linesField: process.linesField ?? undefined,
    });
  } catch {
    return null;
  }
}

function ownFields(process: ProcessRow): Set<string> {
  return new Set(
    [process.statusField, process.amendment?.revisionField].filter((f): f is string => !!f),
  );
}

/** An amendment setting as stored: its lines field is the process's (`linesField`). */
function withoutLines(amendment: AmendmentSetting): AmendmentSetting {
  const rest = { ...amendment };
  delete rest.linesField;
  return rest;
}

/** An amendment as the submission policy sees it. */
function amendmentRef(amendment: Model) {
  return {
    id: String(amendment.get("id")),
    actorId: amendment.get("actorId") as string,
    baseRequestId: String(amendment.get("baseRequestId")),
  };
}

/** An amendment as events and workflows see it. */
function amendmentSummary(amendment: Model) {
  return {
    id: Number(amendment.get("id")),
    revision: amendment.get("revision") as number,
    baseRequestId: Number(amendment.get("baseRequestId")),
    reason: amendment.get("reason") as string,
  };
}
