import type { Collection, Database, Transaction } from "@nocobase/database";
import { Op, Transaction as SequelizeTransaction } from "@nocobase/database";
import type { ItemStatus, RequestStatus } from "./engine";
import { sameStored } from "./amendments";
import { bindingOf, isSourceCollection, primaryKey, type Binding } from "./metadata";

/**
 * Write option that marks the plugin's own write of a status field: the lock guard lets
 * it change that field (and only it) on a locked record. Set on the server only; NocoBase
 * actions never pass request input through as write options.
 */
export const STATUS_WRITE = "mhdApprovalsStatusWrite";

interface Logger {
  warn: (message: string, meta?: Record<string, unknown>) => void;
}

/** Values of an item status field (the request's words, so filters match on both fields). */
export type ItemFieldStatus =
  "in_review" | "approved" | "rejected" | "returned" | "withdrawn" | "cancelled";

/**
 * The value of an item's status field, from its request's status and the item's own status
 * in the engine. A rejected item shows it at once; an undecided one follows its request
 * (in review, returned, withdrawn); every item of a cancelled request is cancelled.
 */
export function itemFieldStatus(request: RequestStatus, item: ItemStatus): ItemFieldStatus {
  if (request === "cancelled") return "cancelled";
  if (item === "approved" || item === "rejected") return item;
  if (request === "returned" || request === "withdrawn") return request;
  return "in_review";
}

/**
 * Values of a record's status field: its latest request's status, or `in_amendment` while
 * its approved request is reopened for changes (an amendment not submitted yet).
 */
export type RecordFieldStatus = RequestStatus | "in_amendment";

/** A process's status fields: on the record, and on its items (mode "items"). */
export interface StatusFields {
  statusField: string | null;
  itemStatusField: string | null;
}

/**
 * Keeps a record's status field (a process setting) equal to the status of its latest
 * request. The request tables stay the source of truth; this is a copy for filters,
 * reports and permissions.
 */
export class StatusWriter {
  logger: Logger | null = null;
  /** Records read and written per batch when filling existing records. */
  backfillBatch = 500;

  constructor(private readonly db: Database) {}

  /** Records whose items are read and written per batch when filling existing records. */
  itemBackfillRecords = 50;

  /** The status fields of a process, read in the caller's transaction. */
  async fieldsOf(processId: number, transaction: Transaction): Promise<StatusFields> {
    const row = await this.db.getModel("mhdApprovalProcesses").findOne({
      where: { id: processId },
      attributes: ["statusField", "itemStatusField"],
      transaction,
    });
    return {
      statusField: (row?.get("statusField") as string | null | undefined) ?? null,
      itemStatusField: (row?.get("itemStatusField") as string | null | undefined) ?? null,
    };
  }

  /** The field exists on the collection as a text field (else: warn, and write nothing). */
  private usable(collectionName: string, field: string) {
    const collection = this.db.getCollection(collectionName);
    if (!isSourceCollection(collection) || collection.getField(field)?.type !== "string") {
      this.logger?.warn("approval status field not written: the field no longer exists", {
        collectionName,
        field,
      });
      return null;
    }
    return collection;
  }

  /**
   * Writes items' statuses in the caller's transaction, one item at a time through the
   * repository: the items collection's "after update" workflows run for each item whose
   * status changes. Items locked first (in key order), so a backfill waits for the decision.
   * Items no longer in the collection are skipped.
   */
  async writeItems(
    collectionName: string,
    field: string | null,
    changes: Array<{ key: string; status: ItemFieldStatus }>,
    transaction: Transaction,
  ): Promise<void> {
    if (!field || changes.length === 0) return;
    const collection = this.usable(collectionName, field);
    if (!collection) return;
    const pk = primaryKey(collection);
    const rows = await collection.model.findAll({
      where: { [pk]: { [Op.in]: changes.map((c) => c.key) } },
      attributes: [pk, field],
      order: [[pk, "ASC"]],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const current = new Map(rows.map((r) => [String(r.get(pk)), r.get(field)]));
    const repository = this.db.getRepository(collectionName);
    for (const change of changes) {
      if (!current.has(change.key) || current.get(change.key) === change.status) continue;
      await repository.update({
        filterByTk: change.key,
        values: { [field]: change.status },
        transaction,
        silent: true,
        [STATUS_WRITE]: field,
      } as never);
    }
  }

  /**
   * Writes the status in the caller's transaction, through the repository: the record's
   * "after update" workflows run, `updatedAt` and `updatedBy` stay as they were. A field
   * that no longer exists is skipped (with a warning): the decision matters more than the copy.
   */
  async write(
    collectionName: string,
    sourceKey: string,
    field: string | null,
    status: RecordFieldStatus,
    transaction: Transaction,
  ): Promise<void> {
    if (!field) return;
    const collection = this.usable(collectionName, field);
    if (!collection) return;
    const current = await collection.model.findOne({
      where: { [primaryKey(collection)]: sourceKey },
      attributes: [primaryKey(collection), field],
      transaction,
      // Held until commit: a backfill of this record waits for the decision (see `backfill`).
      lock: transaction.LOCK.UPDATE,
    });
    if (!current || current.get(field) === status) return;
    await this.db.getRepository(collectionName).update({
      filterByTk: sourceKey,
      values: { [field]: status },
      transaction,
      silent: true,
      [STATUS_WRITE]: field,
    } as never);
  }

  /**
   * Writes an amendment's revision number to the record's revision field (a whole-number
   * field), like `write`: through the repository, marked as the plugin's own write of that
   * field. A field that no longer fits is skipped with a warning.
   */
  async writeRevision(
    collectionName: string,
    sourceKey: string,
    field: string | null | undefined,
    revision: number,
    transaction: Transaction,
  ): Promise<void> {
    if (!field) return;
    const collection = this.db.getCollection(collectionName);
    if (
      !isSourceCollection(collection) ||
      !["integer", "bigInt"].includes(collection.getField(field)?.type ?? "")
    ) {
      this.logger?.warn("amendment revision not written: the field no longer fits", {
        collectionName,
        field,
      });
      return;
    }
    await this.db.getRepository(collectionName).update({
      filterByTk: sourceKey,
      values: { [field]: revision },
      transaction,
      silent: true,
      [STATUS_WRITE]: field,
    } as never);
  }

  /**
   * Writes the value a request's result sets on its record (a process's `resultFields`),
   * like `write`: through the repository, so the record's workflows run, marked as the
   * plugin's own write of that field. Skipped when the value is there already, or (with a
   * warning) when the field no longer exists.
   */
  async writeField(
    collectionName: string,
    sourceKey: string,
    field: string,
    value: string | number | boolean,
    transaction: Transaction,
  ): Promise<void> {
    const collection = this.db.getCollection(collectionName);
    if (!isSourceCollection(collection) || !collection.getField(field)) {
      this.logger?.warn("approval result not written: the field no longer exists", {
        collectionName,
        field,
      });
      return;
    }
    const current = await collection.model.findOne({
      where: { [primaryKey(collection)]: sourceKey },
      attributes: [primaryKey(collection), field],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!current || sameStored(current.get(field), value)) return;
    await this.db.getRepository(collectionName).update({
      filterByTk: sourceKey,
      values: { [field]: value },
      transaction,
      silent: true,
      [STATUS_WRITE]: field,
    } as never);
  }

  /**
   * Fills a process's status fields for the records that have requests: the record's field
   * with its latest request's status, and (mode "items") each item of that request with its
   * own status. Records and items without requests are left as they are. Written in batches
   * without hooks: no workflow runs and nothing else changes.
   */
  async backfill(processId: number): Promise<{ updated: number; records: number; items: number }> {
    const none = { updated: 0, records: 0, items: 0 };
    const process = await this.db.getModel("mhdApprovalProcesses").findOne({
      where: { id: processId },
    });
    const collectionName = process?.get("collectionName") as string | undefined;
    if (!process || !collectionName) return none;
    const collection = this.db.getCollection(collectionName);
    if (!isSourceCollection(collection)) return none;
    const field = process.get("statusField") as string | null;
    const itemField = process.get("itemStatusField") as string | null;
    const result = { ...none };
    if (field && collection.getField(field)?.type === "string") {
      const done = await this.backfillRecords(processId, collection, field);
      result.updated += done.updated;
      result.records = done.records;
    }
    const binding = bindingOf(this.db, {
      collectionName,
      mode: process.get("mode") as "record" | "items",
      itemsField: (process.get("itemsField") as string | null) ?? undefined,
    });
    const items = binding.items ? this.db.getCollection(binding.items.collectionName) : undefined;
    if (
      itemField &&
      binding.items &&
      isSourceCollection(items) &&
      items.getField(itemField)?.type === "string"
    ) {
      const done = await this.backfillItems(processId, collection, items, binding.items, itemField);
      result.items = done.updated;
      result.records = Math.max(result.records, done.records);
    }
    return result;
  }

  /**
   * The processes writing a field: this one, and those of the collection naming it too (for
   * an item field, through the same items field: other items are other rows).
   */
  private async writers(
    processId: number,
    collectionName: string,
    column: string,
    field: string,
    itemsField?: string,
  ) {
    const same = itemsField ? { [column]: field, itemsField } : { [column]: field };
    const rows = await this.db.getModel("mhdApprovalProcesses").findAll({
      where: { collectionName, [Op.or]: [{ id: processId }, same] },
      attributes: ["id"],
    });
    return rows.map((p) => p.get("id"));
  }

  /**
   * The records with requests of these processes, a batch at a time (keyset on the key):
   * memory stays bounded whatever the size of the history. Each batch runs in its own
   * transaction.
   */
  private async eachBatch(
    collectionName: string,
    processIds: unknown[],
    size: number,
    run: (keys: string[], transaction: Transaction) => Promise<number>,
  ): Promise<{ updated: number; records: number }> {
    const requests = this.db.getModel("mhdApprovalRequests");
    const scope = { sourceCollection: collectionName, processId: { [Op.in]: processIds } };
    let updated = 0;
    let records = 0;
    // The column name: it differs from the attribute when the database is underscored, and
    // Sequelize passes group and order strings through as they are.
    const keyColumn = this.db.sequelize.col(columnOf(requests, "sourceKey"));
    let after: string | null = null;
    for (;;) {
      const page = (await requests.findAll({
        where: { ...scope, ...(after === null ? {} : { sourceKey: { [Op.gt]: after } }) },
        attributes: ["sourceKey"],
        group: [keyColumn],
        order: [[keyColumn, "ASC"]],
        limit: size,
        raw: true,
      })) as unknown as Array<{ sourceKey: string }>;
      if (page.length === 0) break;
      const keys = page.map((r) => r.sourceKey);
      after = keys[keys.length - 1] as string;
      records += keys.length;
      updated += await this.db.sequelize.transaction(
        { isolationLevel: SequelizeTransaction.ISOLATION_LEVELS.READ_COMMITTED },
        (transaction) => run(keys, transaction),
      );
    }
    return { updated, records };
  }

  /** Writes `value` to the rows of `keys` whose field differs, without hooks. */
  private async setWhereDifferent(
    collection: Collection,
    field: string,
    byValue: Map<string, string[]>,
    transaction: Transaction,
  ): Promise<number> {
    const pk = primaryKey(collection);
    let count = 0;
    for (const [value, keys] of byValue) {
      for (let i = 0; i < keys.length; i += 1000) {
        const [n] = await collection.model.update({ [field]: value } as never, {
          where: {
            [pk]: { [Op.in]: keys.slice(i, i + 1000) },
            [Op.or]: [{ [field]: null }, { [field]: { [Op.ne]: value } }],
          },
          hooks: false,
          silent: true,
          transaction,
        });
        count += n;
      }
    }
    return count;
  }

  /**
   * Each batch locks its records, then reads their latest status: a decision in progress
   * (it holds its record's row lock, see `write`) is waited for, and one committed since wins.
   */
  private async backfillRecords(processId: number, collection: Collection, field: string) {
    const ids = await this.writers(processId, collection.name, "statusField", field);
    const pk = primaryKey(collection);
    return this.eachBatch(collection.name, ids, this.backfillBatch, async (keys, transaction) => {
      await collection.model.findAll({
        where: { [pk]: { [Op.in]: keys } },
        attributes: [pk],
        order: [[pk, "ASC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const latest = await this.latestUnderLock(collection.name, ids, keys, transaction);
      const amended = await this.amendmentStates(collection.name, latest, transaction);
      const byValue = new Map<string, string[]>();
      for (const [key, { status }] of latest) {
        const value = amended.get(key) ?? status;
        byValue.set(value, [...(byValue.get(value) ?? []), key]);
      }
      return this.setWhereDifferent(collection, field, byValue, transaction);
    });
  }

  /**
   * The items of each record's latest request, with their own status. Each batch first locks
   * the items of its records, in key order: a submission or decision that changes an item's
   * value locks the same rows (see `writeItems`), so one in progress is waited for, and the
   * latest request and item statuses are read after it.
   */
  private async backfillItems(
    processId: number,
    collection: Collection,
    items: Collection,
    link: NonNullable<Binding["items"]>,
    field: string,
  ) {
    const ids = await this.writers(
      processId,
      collection.name,
      "itemStatusField",
      field,
      link.field,
    );
    const pk = primaryKey(collection);
    const itemPk = primaryKey(items);
    return this.eachBatch(
      collection.name,
      ids,
      this.itemBackfillRecords,
      async (keys, transaction) => {
        const parents = await collection.model.findAll({
          where: { [pk]: { [Op.in]: keys } },
          attributes: [...new Set([pk, link.sourceKey])],
          transaction,
        });
        await items.model.findAll({
          where: { [link.foreignKey]: { [Op.in]: parents.map((r) => r.get(link.sourceKey)) } },
          attributes: [itemPk],
          order: [[itemPk, "ASC"]],
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        const latest = await this.latestUnderLock(collection.name, ids, keys, transaction);
        const requestStatus = new Map([...latest.values()].map((r) => [r.id, r.status]));
        const rows = (await this.db.getModel("mhdApprovalItems").findAll({
          where: { requestId: { [Op.in]: [...requestStatus.keys()] } },
          attributes: ["requestId", "itemKey", "status"],
          raw: true,
          transaction,
        })) as unknown as Array<{ requestId: number; itemKey: string; status: ItemStatus }>;
        const byValue = new Map<string, string[]>();
        for (const row of rows) {
          const request = requestStatus.get(Number(row.requestId));
          if (!request) continue;
          const value = itemFieldStatus(request, row.status);
          byValue.set(value, [...(byValue.get(value) ?? []), row.itemKey]);
        }
        return this.setWhereDifferent(items, field, byValue, transaction);
      },
    );
  }

  /**
   * The value of records whose status does not follow their latest request: `in_amendment`
   * while an amendment is open and not submitted, `approved` when the latest request was an
   * amendment that was rejected or withdrawn (the record was set back to its approved version).
   */
  private async amendmentStates(
    collectionName: string,
    latest: Map<string, { id: number; status: RequestStatus; amendmentId: number | null }>,
    transaction: Transaction,
  ): Promise<Map<string, RecordFieldStatus>> {
    const result = new Map<string, RecordFieldStatus>();
    if (latest.size === 0) return result;
    const referenced = [...latest.values()]
      .map((r) => r.amendmentId)
      .filter((id): id is number => id !== null);
    const rows = (await this.db.getModel("mhdApprovalAmendments").findAll({
      where: {
        sourceCollection: collectionName,
        sourceKey: { [Op.in]: [...latest.keys()] },
        [Op.or]: [{ status: "open" }, ...(referenced.length ? [{ id: referenced }] : [])],
      },
      attributes: ["id", "sourceKey", "baseRequestId", "status"],
      raw: true,
      transaction,
    })) as unknown as Array<{
      id: number;
      sourceKey: string;
      baseRequestId: number;
      status: string;
    }>;
    for (const row of rows) {
      const request = latest.get(row.sourceKey);
      if (!request) continue;
      if (row.status === "open" && Number(row.baseRequestId) === request.id) {
        result.set(row.sourceKey, "in_amendment");
      } else if (row.status === "restored" && Number(row.id) === request.amendmentId) {
        result.set(row.sourceKey, "approved");
      }
    }
    return result;
  }

  /** Each record's latest request, read in the batch's transaction after its locks. */
  private async latestUnderLock(
    collectionName: string,
    processIds: unknown[],
    keys: string[],
    transaction: Transaction,
  ): Promise<Map<string, { id: number; status: RequestStatus; amendmentId: number | null }>> {
    const requests = this.db.getModel("mhdApprovalRequests");
    const { fn, col } = this.db.sequelize;
    const scope = { sourceCollection: collectionName, processId: { [Op.in]: processIds } };
    const ids = (await requests.findAll({
      where: { ...scope, sourceKey: { [Op.in]: keys } },
      attributes: [[fn("MAX", col(columnOf(requests, "id"))), "id"]],
      group: [col(columnOf(requests, "sourceKey"))],
      raw: true,
      transaction,
    })) as unknown as Array<{ id: number | string }>;
    const rows = (await requests.findAll({
      where: { id: { [Op.in]: ids.map((r) => r.id) } },
      attributes: ["id", "sourceKey", "status", "amendmentId"],
      raw: true,
      transaction,
    })) as unknown as Array<{
      id: number;
      sourceKey: string;
      status: RequestStatus;
      amendmentId: number | null;
    }>;
    return new Map(
      rows.map((r) => [
        r.sourceKey,
        {
          id: Number(r.id),
          status: r.status,
          amendmentId: r.amendmentId === null ? null : Number(r.amendmentId),
        },
      ]),
    );
  }
}

/** The database column of a model attribute (underscored databases rename them). */
function columnOf(model: { rawAttributes: Record<string, { field?: string }> }, attribute: string) {
  return model.rawAttributes[attribute]?.field ?? attribute;
}
