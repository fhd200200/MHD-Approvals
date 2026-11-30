import type { Database, Model, Transaction } from "@nocobase/database";
import { ApprovalError } from "./engine";
import type { Binding } from "./metadata";
import { INTERNAL_PREFIX } from "./schema";
import type { ApprovalStore } from "./store";

type Data = Record<string, unknown>;

interface WriteOptions {
  transaction?: Transaction;
  model?: { name: string; findAll: (o: Data) => Promise<Model[]> };
  where?: Data;
  attributes?: Data;
}

interface ParentRef {
  parent: string;
  foreignKey: string;
  sourceKey: string;
}

type Listener = Parameters<Database["on"]>[1];

/** How often bindings are re-read, so that every node of a cluster picks up process changes. */
const REFRESH_MS = 15_000;

/**
 * Blocks writes, through NocoBase, to records and items that are locked by an
 * approval request. Direct SQL and writes with hooks disabled are out of scope.
 */
export class LockGuards {
  private records = new Set<string>();
  private items = new Map<string, ParentRef[]>();
  private loadedAt = 0;
  private active = false;
  private readonly listeners: Array<[string, Listener]>;

  constructor(
    private readonly db: Database,
    private readonly store: ApprovalStore,
    private readonly loadBindings: () => Promise<Binding[]>,
  ) {
    this.listeners = [
      [
        "beforeSave",
        (instance: Model, options: WriteOptions) => this.checkInstance(instance, options),
      ],
      [
        "beforeDestroy",
        (instance: Model, options: WriteOptions) => this.checkInstance(instance, options),
      ],
      [
        "beforeBulkCreate",
        (instances: Model[], options: WriteOptions) => this.checkMany(instances, options),
      ],
      ["beforeBulkUpdate", (options: WriteOptions) => this.checkBulk(options)],
      ["beforeBulkDestroy", (options: WriteOptions) => this.checkBulk(options)],
    ] as Array<[string, Listener]>;
  }

  async start(): Promise<void> {
    await this.refresh();
    if (this.active) return;
    for (const [event, listener] of this.listeners) this.db.on(event, listener);
    this.active = true;
  }

  stop(): void {
    if (!this.active) return;
    for (const [event, listener] of this.listeners) this.db.off(event, listener);
    this.active = false;
  }

  async refresh(): Promise<void> {
    const bindings = await this.loadBindings();
    const records = new Set<string>();
    const items = new Map<string, ParentRef[]>();
    for (const binding of bindings) {
      records.add(binding.collectionName);
      if (binding.items) {
        const refs = items.get(binding.items.collectionName) ?? [];
        refs.push({
          parent: binding.collectionName,
          foreignKey: binding.items.foreignKey,
          sourceKey: binding.items.sourceKey,
        });
        items.set(binding.items.collectionName, refs);
      }
    }
    this.records = records;
    this.items = items;
    this.loadedAt = Date.now();
  }

  private async watched(name: string): Promise<boolean> {
    if (name.startsWith(INTERNAL_PREFIX)) return false;
    if (Date.now() - this.loadedAt > REFRESH_MS) await this.refresh();
    return this.records.has(name) || this.items.has(name);
  }

  private nameOf(instance: Model): string {
    const model = instance.constructor as { collection?: { name: string }; name: string };
    return model.collection?.name ?? model.name;
  }

  private async checkInstance(instance: Model, options: WriteOptions): Promise<void> {
    const name = this.nameOf(instance);
    if (!(await this.watched(name))) return;
    await this.check(name, [instance], options.transaction);
  }

  private async checkMany(instances: Model[], options: WriteOptions): Promise<void> {
    const first = instances[0];
    if (!first) return;
    const name = this.nameOf(first);
    if (!(await this.watched(name))) return;
    await this.check(name, instances, options.transaction);
  }

  private async checkBulk(options: WriteOptions): Promise<void> {
    const name = options.model?.name;
    if (!name || !options.model || !(await this.watched(name))) return;
    const rows = await options.model.findAll({
      where: options.where,
      ...(options.transaction ? { transaction: options.transaction } : {}),
    });
    await this.check(name, rows, options.transaction);
    // An update can also move items to another (possibly locked) parent.
    if (options.attributes) {
      for (const row of rows) row.set(options.attributes);
      await this.check(name, rows, options.transaction);
    }
  }

  private async check(name: string, instances: Model[], transaction?: Transaction): Promise<void> {
    const pk = this.db.getCollection(name)?.model.primaryKeyAttribute;
    if (!pk) return;

    // The record itself (existing rows only: a new row cannot be locked yet).
    const keys = new Set<string>();
    for (const instance of instances) {
      if (instance.isNewRecord) continue;
      for (const value of [instance.get(pk), instance.previous(pk)]) {
        if (value !== undefined && value !== null) keys.add(String(value));
      }
    }
    if (keys.size > 0) {
      if (transaction) await this.rowLock(name, pk, [...keys], transaction);
      const locked = await this.store.lockedKeys(name, [...keys], transaction);
      if (locked.size > 0) throw lockedError(locked);
    }

    // Items: adding, editing, removing or re-parenting an item of a locked parent.
    for (const ref of this.items.get(name) ?? []) {
      const parentValues = new Set<string>();
      for (const instance of instances) {
        for (const value of [instance.get(ref.foreignKey), instance.previous(ref.foreignKey)]) {
          if (value !== undefined && value !== null) parentValues.add(String(value));
        }
      }
      if (parentValues.size === 0) continue;
      const parent = this.db.getCollection(ref.parent);
      const parentPk = parent.model.primaryKeyAttribute;
      const parents = await parent.model.findAll({
        where: { [ref.sourceKey]: [...parentValues] },
        attributes: [parentPk],
        ...(transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {}),
      });
      const locked = await this.store.lockedKeys(
        ref.parent,
        parents.map((p) => String(p.get(parentPk))),
        transaction,
      );
      if (locked.size > 0) throw lockedError(locked);
    }
  }

  /** Waits for a concurrent submission of the same record to finish before checking. */
  private async rowLock(name: string, pk: string, keys: string[], transaction: Transaction) {
    await this.db.getCollection(name).model.findAll({
      where: { [pk]: keys },
      attributes: [pk],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }
}

function lockedError(locked: Map<string, number>): ApprovalError {
  const requestId = [...locked.values()][0];
  return new ApprovalError(
    "RECORD_LOCKED",
    `This record is locked by approval request #${requestId}. It cannot be changed while the request is in review or after it is approved.`,
    { requestId },
  );
}
