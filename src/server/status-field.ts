import type { Database, Transaction } from "@nocobase/database";
import { Op } from "@nocobase/database";
import type { RequestStatus } from "./engine";
import { isSourceCollection, primaryKey } from "./metadata";

/**
 * Write option that marks the plugin's own write of a status field: the lock guard lets
 * it change that field (and only it) on a locked record. Set on the server only; NocoBase
 * actions never pass request input through as write options.
 */
export const STATUS_WRITE = "mhdApprovalsStatusWrite";

interface Logger {
  warn: (message: string, meta?: Record<string, unknown>) => void;
}

/** Up to this many records are written per transaction when filling existing records. */
const BACKFILL_BATCH = 500;

/**
 * Keeps a record's status field (a process setting) equal to the status of its latest
 * request. The request tables stay the source of truth; this is a copy for filters,
 * reports and permissions.
 */
export class StatusWriter {
  logger: Logger | null = null;

  constructor(private readonly db: Database) {}

  /** The status field of a process, read in the caller's transaction (null without one). */
  async fieldOf(processId: number, transaction: Transaction): Promise<string | null> {
    const row = await this.db.getModel("mhdApprovalProcesses").findOne({
      where: { id: processId },
      attributes: ["statusField"],
      transaction,
    });
    return (row?.get("statusField") as string | null | undefined) ?? null;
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
    status: RequestStatus,
    transaction: Transaction,
  ): Promise<void> {
    if (!field) return;
    const collection = this.db.getCollection(collectionName);
    if (!isSourceCollection(collection) || collection.getField(field)?.type !== "string") {
      this.logger?.warn("approval status field not written: the field no longer exists", {
        collectionName,
        field,
      });
      return;
    }
    const current = await collection.model.findOne({
      where: { [primaryKey(collection)]: sourceKey },
      attributes: [primaryKey(collection), field],
      transaction,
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
   * Sets the field of every record that has requests to its latest request's status (of the
   * processes that write this field). Records without requests are left as they are. Written
   * in batches without hooks: no workflow runs and nothing else changes.
   */
  async backfill(processId: number): Promise<{ updated: number; records: number }> {
    const process = await this.db.getModel("mhdApprovalProcesses").findOne({
      where: { id: processId },
    });
    const collectionName = process?.get("collectionName") as string | undefined;
    const field = process?.get("statusField") as string | null | undefined;
    if (!collectionName || !field) return { updated: 0, records: 0 };
    const collection = this.db.getCollection(collectionName);
    if (!isSourceCollection(collection) || collection.getField(field)?.type !== "string") {
      return { updated: 0, records: 0 };
    }
    const writers = await this.db.getModel("mhdApprovalProcesses").findAll({
      where: { collectionName, [Op.or]: [{ id: processId }, { statusField: field }] },
      attributes: ["id"],
    });
    const requests = await this.db.getModel("mhdApprovalRequests").findAll({
      where: {
        sourceCollection: collectionName,
        processId: { [Op.in]: writers.map((p) => p.get("id")) },
      },
      attributes: ["id", "sourceKey", "status"],
      order: [["id", "DESC"]],
      raw: true,
    });
    const latest = new Map<string, string>();
    for (const r of requests as unknown as Array<{ sourceKey: string; status: string }>) {
      if (!latest.has(r.sourceKey)) latest.set(r.sourceKey, r.status);
    }
    const byStatus = new Map<string, string[]>();
    for (const [key, status] of latest)
      byStatus.set(status, [...(byStatus.get(status) ?? []), key]);

    const pk = primaryKey(collection);
    let updated = 0;
    for (const [status, keys] of byStatus) {
      for (let i = 0; i < keys.length; i += BACKFILL_BATCH) {
        const batch = keys.slice(i, i + BACKFILL_BATCH);
        const [count] = await collection.model.update({ [field]: status } as never, {
          where: {
            [pk]: { [Op.in]: batch },
            [Op.or]: [{ [field]: null }, { [field]: { [Op.ne]: status } }],
          },
          hooks: false,
          silent: true,
        });
        updated += count;
      }
    }
    return { updated, records: latest.size };
  }
}
