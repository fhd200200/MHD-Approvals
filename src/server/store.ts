import type { Database, Model, Transaction } from "@nocobase/database";
import { Op, UniqueConstraintError } from "@nocobase/database";
import {
  ApprovalError,
  TERMINAL_STATUSES,
  pendingReviewers,
  waitingReviewers,
  type EngineEvent,
  type EngineState,
  type FrozenStep,
  type RequestStatus,
  type Transition,
  type UserId,
} from "./engine";
import { itemFieldStatus, StatusWriter } from "./status-field";

/** Reviewers who got a new pending task, and those whose pending task was cancelled. */
export interface TaskChanges {
  assigned: UserId[];
  cancelled: UserId[];
}

/**
 * Row-level persistence of the approval state. Every function takes the caller's
 * transaction; nothing here checks permissions.
 */
export class ApprovalStore {
  readonly status: StatusWriter;

  constructor(private readonly db: Database) {
    this.status = new StatusWriter(db);
  }

  model(name: string) {
    return this.db.getModel(name);
  }

  /**
   * The next sequence value of a process in a period. The counter row stays locked
   * until the transaction ends, so concurrent submissions get consecutive values, and
   * a submission that rolls back gives its value back.
   */
  async nextSequence(processId: number, period: string, transaction: Transaction): Promise<number> {
    const Counters = this.model("mhdApprovalCounters");
    await Counters.findOrCreate({
      where: { processId, period },
      defaults: { value: 0 },
      transaction,
    });
    const row = await Counters.findOne({
      where: { processId, period },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const value = Number(row?.get("value") ?? 0) + 1;
    await row?.update({ value }, { transaction });
    return value;
  }

  /** Loads a request row and takes a row lock that serialises all writers of this request. */
  async lockRequest(id: number, transaction: Transaction): Promise<Model> {
    const row = await this.model("mhdApprovalRequests").findOne({
      where: { id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row) throw new ApprovalError("NOT_FOUND", "Approval request not found.");
    return row;
  }

  async loadState(request: Model, transaction?: Transaction): Promise<EngineState> {
    const requestId = request.get("id");
    const [items, decisions] = await Promise.all([
      this.model("mhdApprovalItems").findAll({
        where: { requestId },
        order: [["id", "ASC"]],
        ...(transaction ? { transaction } : {}),
      }),
      this.model("mhdApprovalDecisions").findAll({
        where: { requestId },
        order: [["id", "ASC"]],
        ...(transaction ? { transaction } : {}),
      }),
    ]);
    return {
      status: request.get("status") as RequestStatus,
      currentStep: request.get("currentStep") as number,
      steps: request.get("steps") as FrozenStep[],
      items: items.map((i) => ({
        id: i.get("itemKey") as string,
        status: i.get("status") as never,
      })),
      decisions: decisions.map((d) => ({
        itemId: d.get("itemKey") as string,
        stepIndex: d.get("stepIndex") as number,
        reviewerId: d.get("userId") as string,
        decision: d.get("decision") as never,
      })),
    };
  }

  /**
   * Writes the difference between `before` and the transition's resulting state.
   * `writeStatus: false` leaves the record's status field to the caller (an amendment that
   * ends writes its own value, after restoring or numbering the record).
   */
  async persist(
    request: Model,
    before: EngineState,
    transition: Transition,
    actorId: UserId,
    comment: string | undefined,
    transaction: Transaction,
    options: { writeStatus?: boolean } = {},
  ): Promise<TaskChanges> {
    const after = transition.state;
    const requestId = request.get("id") as number;

    const added = after.decisions.slice(before.decisions.length);
    if (added.length > 0) {
      try {
        await this.model("mhdApprovalDecisions").bulkCreate(
          added.map((d) => ({
            requestId,
            stepIndex: d.stepIndex,
            itemKey: d.itemId,
            userId: d.reviewerId,
            decision: d.decision,
            comment: comment ?? null,
          })),
          { transaction },
        );
      } catch (error) {
        if (error instanceof UniqueConstraintError) {
          throw new ApprovalError("ALREADY_DECIDED", "This decision was already recorded.");
        }
        throw error;
      }
    }

    const previous = new Map(before.items.map((i) => [i.id, i.status]));
    for (const status of ["approved", "rejected"] as const) {
      const keys = after.items
        .filter((i) => i.status === status && previous.get(i.id) !== status)
        .map((i) => i.id);
      if (keys.length > 0) {
        await this.model("mhdApprovalItems").update(
          { status },
          { where: { requestId, itemKey: { [Op.in]: keys } }, transaction },
        );
      }
    }

    const terminal = TERMINAL_STATUSES.includes(after.status);
    // Finished now: a request leaving review. A cancellation keeps the approval's time.
    const finished = terminal && before.status === "in_review";
    await request.update(
      {
        status: after.status,
        currentStep: after.currentStep,
        version: (request.get("version") as number) + 1,
        ...(finished ? { completedAt: new Date() } : {}),
      },
      { transaction },
    );
    const fields = await this.status.fieldsOf(request.get("processId") as number, transaction);
    if (after.status !== before.status && options.writeStatus !== false) {
      await this.status.write(
        request.get("sourceCollection") as string,
        request.get("sourceKey") as string,
        fields.statusField,
        after.status,
        transaction,
      );
    }
    const itemsCollection = request.get("itemsCollection") as string | null;
    if (fields.itemStatusField && itemsCollection) {
      // Only the items whose field value changes (a decision on some items, or a request
      // that is completed, returned, withdrawn or cancelled).
      const was = new Map(
        before.items.map((i) => [i.id, itemFieldStatus(before.status, i.status)]),
      );
      const changes = after.items
        .map((i) => ({ key: i.id, status: itemFieldStatus(after.status, i.status) }))
        .filter((c) => was.get(c.key) !== c.status);
      await this.status.writeItems(itemsCollection, fields.itemStatusField, changes, transaction);
    }

    await this.addEvents(requestId, transition.events, actorId, comment, transaction);
    const changes = await this.syncTasks(requestId, after, transaction);
    if (terminal) await this.releaseLocks(request, after.status, transaction);
    return changes;
  }

  async addEvents(
    requestId: number,
    events: EngineEvent[],
    actorId: UserId,
    comment: string | undefined,
    transaction: Transaction,
  ): Promise<void> {
    const rows = events.map((event) => {
      switch (event.type) {
        case "decided":
          return {
            type: "decided",
            actorId,
            stepIndex: event.stepIndex,
            comment: comment ?? null,
            data: { decision: event.decision, itemKeys: event.itemIds },
          };
        case "advanced":
          return { type: "advanced", stepIndex: event.toStep, data: { fromStep: event.fromStep } };
        case "completed":
          return { type: "completed", data: { status: event.status } };
        case "returned":
          return {
            type: "returned",
            actorId,
            stepIndex: event.stepIndex,
            comment: comment ?? null,
          };
        case "withdrawn":
          return { type: "withdrawn", actorId, comment: comment ?? null };
        case "cancelled":
          return {
            type: "cancelled",
            actorId,
            comment: comment ?? null,
            data: { previousStatus: event.previousStatus },
          };
      }
    });
    if (rows.length > 0) {
      await this.model("mhdApprovalEvents").bulkCreate(
        rows.map((row) => ({ requestId, ...row })),
        { transaction },
      );
    }
  }

  /**
   * Makes the open tasks match the current step: a pending task for each reviewer who can
   * act now, a waiting one for each reviewer whose turn is still to come ("sequence").
   * A waiting task that becomes pending counts as newly assigned (it is announced then).
   */
  async syncTasks(
    requestId: number,
    state: EngineState,
    transaction: Transaction,
  ): Promise<TaskChanges> {
    const changes: TaskChanges = { assigned: [], cancelled: [] };
    const Tasks = this.model("mhdApprovalTasks");
    const inReview = state.status === "in_review";
    const wanted = new Set(inReview ? pendingReviewers(state) : []);
    const waiting = new Set(inReview ? waitingReviewers(state) : []);
    const open = await Tasks.findAll({
      where: { requestId, status: { [Op.in]: ["pending", "waiting"] } },
      transaction,
    });
    for (const task of open) {
      const stepIndex = task.get("stepIndex") as number;
      const userId = task.get("userId") as string;
      const status = task.get("status") as string;
      if (stepIndex === state.currentStep && wanted.has(userId)) {
        if (status === "waiting") {
          await task.update({ status: "pending" }, { transaction });
          changes.assigned.push(userId);
        }
        continue;
      }
      if (stepIndex === state.currentStep && waiting.has(userId) && status === "waiting") continue;
      const acted = state.decisions.some(
        (d) => d.stepIndex === stepIndex && d.reviewerId === userId,
      );
      await task.update({ status: acted ? "done" : "cancelled" }, { transaction });
      // Only a reviewer who was told about the task is told it went away.
      if (!acted && status === "pending") changes.cancelled.push(userId);
    }
    if (wanted.size === 0 && waiting.size === 0) return changes;
    const existing = await Tasks.findAll({
      where: { requestId, stepIndex: state.currentStep },
      attributes: ["userId"],
      transaction,
    });
    const have = new Set(existing.map((t) => t.get("userId") as string));
    const missing = [
      ...[...wanted].map((userId) => ({ userId, status: "pending" })),
      ...[...waiting].map((userId) => ({ userId, status: "waiting" })),
    ].filter((task) => !have.has(task.userId));
    if (missing.length > 0) {
      await Tasks.bulkCreate(
        missing.map((task) => ({ requestId, stepIndex: state.currentStep, ...task })),
        { transaction },
      );
    }
    changes.assigned.push(
      ...missing.filter((task) => task.status === "pending").map((task) => task.userId),
    );
    return changes;
  }

  async createLocks(
    requestId: number,
    locks: Array<{ collectionName: string; recordKey: string }>,
    transaction: Transaction,
  ): Promise<void> {
    try {
      await this.model("mhdApprovalLocks").bulkCreate(
        locks.map((lock) => ({ ...lock, requestId })),
        { transaction },
      );
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new ApprovalError(
          "RECORD_LOCKED",
          "This record or one of its items is already locked by another approval request.",
        );
      }
      throw error;
    }
  }

  /** Approved requests keep their locks when the process asks for it; others release them. */
  async releaseLocks(
    request: Model,
    status: RequestStatus,
    transaction: Transaction,
  ): Promise<void> {
    // A cancelled request was approved: its record stays as the approval left it (locked
    // when the process keeps approved records locked, open otherwise).
    const keep =
      (status === "approved" || status === "partially_approved" || status === "cancelled") &&
      request.get("lockAfterApproval") === true;
    if (keep) return;
    await this.model("mhdApprovalLocks").destroy({
      where: { requestId: request.get("id") },
      transaction,
    });
  }

  async lockedKeys(
    collectionName: string,
    keys: string[],
    transaction?: Transaction,
  ): Promise<Map<string, number>> {
    if (keys.length === 0) return new Map();
    const rows = await this.model("mhdApprovalLocks").findAll({
      where: { collectionName, recordKey: { [Op.in]: keys } },
      attributes: ["recordKey", "requestId"],
      // A locking read is a "current read": under MySQL REPEATABLE READ a plain SELECT
      // would use the transaction's older snapshot and miss a lock committed since.
      ...(transaction ? { transaction, lock: transaction.LOCK.SHARE } : {}),
    });
    return new Map(rows.map((r) => [r.get("recordKey") as string, Number(r.get("requestId"))]));
  }

  /** The process of each request, by request id. */
  async processesOf(requestIds: number[], transaction?: Transaction): Promise<Map<number, number>> {
    if (requestIds.length === 0) return new Map();
    const rows = await this.model("mhdApprovalRequests").findAll({
      where: { id: { [Op.in]: requestIds } },
      attributes: ["id", "processId"],
      ...(transaction ? { transaction } : {}),
    });
    return new Map(rows.map((r) => [Number(r.get("id")), Number(r.get("processId"))]));
  }

  /** Display names for user ids — nickname or username, never e-mail. */
  async userNames(ids: Iterable<string>): Promise<Map<string, string>> {
    const unique = [...new Set(ids)].filter((id) => /^\d+$/.test(id));
    if (unique.length === 0) return new Map();
    const rows = await this.db.getModel("users").findAll({
      where: { id: { [Op.in]: unique } },
      attributes: ["id", "nickname", "username"],
    });
    return new Map(
      rows.map((u) => [
        String(u.get("id")),
        (u.get("nickname") as string) || (u.get("username") as string) || `#${u.get("id")}`,
      ]),
    );
  }
}
