import type { Database, Model, Transaction } from "@nocobase/database";
import { Op } from "@nocobase/database";

type Data = Record<string, unknown>;

export type OutboxKind = "notify" | "workflow";

export interface OutboxEntry {
  requestId: number;
  kind: OutboxKind;
  event: string;
  payload: Data;
}

/**
 * What a handler reports for one delivery:
 * - `done`: delivered, never try again;
 * - `retry`: not confirmed yet (try again later, counts as an attempt);
 * - `failed`: permanent failure (no retry).
 */
export type DeliveryResult = { status: "done" } | { status: "retry" | "failed"; reason: string };

export type OutboxHandler = (entry: OutboxEntry & { id: number }) => Promise<DeliveryResult>;

export interface OutboxOptions {
  /** Attempts before a row is marked failed. */
  maxAttempts?: number;
  /** How long a claimed row is reserved for the node delivering it. */
  leaseMs?: number;
  /** Delay before the first retry; doubles on each attempt. */
  retryBaseMs?: number;
  /** Maximum delay between retries. */
  retryMaxMs?: number;
  /** How often each node looks for due rows (catches rows from crashed or other nodes). */
  sweepMs?: number;
  /** Delivered rows older than this are deleted. */
  keepDoneMs?: number;
  /** Rows handled per pass. */
  batchSize?: number;
}

interface Logger {
  warn: (message: string, meta?: Data) => void;
  error: (message: string, meta?: Data) => void;
}

const DEFAULTS: Required<OutboxOptions> = {
  maxAttempts: 8,
  leaseMs: 60_000,
  retryBaseMs: 5_000,
  retryMaxMs: 30 * 60_000,
  sweepMs: 30_000,
  keepDoneMs: 30 * 24 * 60 * 60_000,
  batchSize: 50,
};

const MODEL = "mhdApprovalOutbox";

/**
 * Transactional outbox. Callers add rows inside the transaction that changes the
 * approval state; once it commits, any node claims due rows with a lease (an atomic
 * conditional UPDATE) and hands them to a handler. Delivery is at least once:
 * handlers must tolerate a repeat (the workflow handler deduplicates by event key).
 */
export class Outbox {
  private readonly options: Required<OutboxOptions>;
  private readonly handlers = new Map<OutboxKind, OutboxHandler>();
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private lastPurge = 0;

  constructor(
    private readonly db: Database,
    private readonly logger: Logger,
    options: OutboxOptions = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  handle(kind: OutboxKind, handler: OutboxHandler): void {
    this.handlers.set(kind, handler);
  }

  /** Adds rows in the caller's transaction and delivers them once it commits. */
  async add(entries: OutboxEntry[], transaction: Transaction): Promise<void> {
    if (entries.length === 0) return;
    const now = new Date();
    await this.db.getModel(MODEL).bulkCreate(
      entries.map((e) => ({ ...e, status: "pending", attempts: 0, availableAt: now })),
      { transaction },
    );
    transaction.afterCommit(() => this.kick());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.kick(), this.options.sweepMs);
    this.timer.unref?.();
    this.kick();
  }

  /** Stops the sweep and waits for the pass in progress. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Runs a delivery pass soon; concurrent kicks coalesce into one more pass. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.drain();
        } while (this.again);
      } catch (error) {
        this.logger.error("approval outbox pass failed", { error: String(error) });
      } finally {
        this.running = null;
      }
    })();
  }

  /** Delivers every due row (tests and shutdown use this to wait for delivery). */
  async flush(): Promise<void> {
    await this.running;
    await this.drain();
  }

  private async drain(): Promise<void> {
    const Outbox = this.db.getModel(MODEL);
    for (;;) {
      const due = await Outbox.findAll({
        where: { status: "pending", availableAt: { [Op.lte]: new Date() } },
        order: [["id", "ASC"]],
        limit: this.options.batchSize,
      });
      let claimed = 0;
      for (const row of due) {
        if (await this.claim(row)) {
          claimed += 1;
          await this.deliver(row);
        }
      }
      if (due.length < this.options.batchSize || claimed === 0) break;
    }
    await this.purge();
  }

  /** Reserves a row for this node: only one concurrent UPDATE can match the old values. */
  private async claim(row: Model): Promise<boolean> {
    const attempts = row.get("attempts") as number;
    const [count] = await this.db.getModel(MODEL).update(
      {
        attempts: attempts + 1,
        availableAt: new Date(Date.now() + this.options.leaseMs),
      },
      {
        where: {
          id: row.get("id"),
          status: "pending",
          attempts,
          availableAt: { [Op.lte]: new Date() },
        },
        hooks: false,
      },
    );
    if (count === 1) row.set("attempts", attempts + 1, { raw: true });
    return count === 1;
  }

  private async renewLease(id: number, attempts: number): Promise<void> {
    try {
      await this.db
        .getModel(MODEL)
        .update(
          { availableAt: new Date(Date.now() + this.options.leaseMs) },
          { where: { id, attempts, status: "pending" }, hooks: false },
        );
    } catch (error) {
      this.logger.warn("approval outbox lease renewal failed", {
        outboxId: id,
        error: String(error),
      });
    }
  }

  private async deliver(row: Model): Promise<void> {
    const entry = {
      id: Number(row.get("id")),
      requestId: Number(row.get("requestId")),
      kind: row.get("kind") as OutboxKind,
      event: row.get("event") as string,
      payload: (row.get("payload") ?? {}) as Data,
    };
    const attempts = row.get("attempts") as number;
    let result: DeliveryResult;
    const handler = this.handlers.get(entry.kind);
    if (!handler) {
      result = { status: "failed", reason: `No handler for "${entry.kind}" deliveries.` };
    } else {
      // Keep the lease while the handler runs, so no other node claims the row meanwhile.
      // At most one renewal in flight; it must finish before the result is written, or it
      // could overwrite the retry time with a new lease.
      let renewing: Promise<void> | null = null;
      const renew = setInterval(
        () => {
          renewing ??= this.renewLease(entry.id, attempts).finally(() => {
            renewing = null;
          });
        },
        Math.max(Math.floor(this.options.leaseMs / 3), 10),
      );
      try {
        result = await handler(entry);
      } catch (error) {
        result = {
          status: "retry",
          reason: error instanceof Error ? error.message : String(error),
        };
      } finally {
        clearInterval(renew);
        await renewing;
      }
    }

    const Outbox = this.db.getModel(MODEL);
    const where = { id: entry.id, attempts };
    if (result.status === "done") {
      await Outbox.update({ status: "done", lastError: null }, { where, hooks: false });
      return;
    }
    const final = result.status === "failed" || attempts >= this.options.maxAttempts;
    const delay = Math.min(this.options.retryBaseMs * 2 ** (attempts - 1), this.options.retryMaxMs);
    await Outbox.update(
      {
        status: final ? "failed" : "pending",
        lastError: result.reason.slice(0, 2000),
        availableAt: new Date(Date.now() + delay),
      },
      { where, hooks: false },
    );
    if (final) {
      this.logger.warn("approval side effect failed", {
        outboxId: entry.id,
        requestId: entry.requestId,
        kind: entry.kind,
        event: entry.event,
        attempts,
        reason: result.reason,
      });
    }
  }

  private async purge(): Promise<void> {
    if (Date.now() - this.lastPurge < 60 * 60_000) return;
    this.lastPurge = Date.now();
    await this.db.getModel(MODEL).destroy({
      where: {
        status: "done",
        updatedAt: { [Op.lt]: new Date(Date.now() - this.options.keepDoneMs) },
      },
      hooks: false,
    });
  }
}
