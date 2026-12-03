import type { Database, Model, Transaction } from "@nocobase/database";
import { Op } from "@nocobase/database";
import { ApprovalError } from "./engine";
import { isSourceCollection } from "./metadata";
import type { ApprovalStore } from "./store";

type Data = Record<string, unknown>;

interface WriteOptions {
  transaction?: Transaction;
  model?: {
    name: string;
    findAll: (o: Data) => Promise<Model[]>;
    primaryKeyAttribute?: string;
    uniqueKeys?: Record<string, { fields: string[] }>;
  };
  where?: Data;
  attributes?: Data;
  updateOnDuplicate?: string[];
  /** Upsert only: the instance Sequelize built from the values. */
  instance?: Model;
  conflictFields?: string[];
}

/** A foreign-key column on a collection and the parent collection it points to. */
interface ParentRef {
  foreignKey: string;
  parent: string;
  parentKey: string;
}

type Listener = Parameters<Database["on"]>[1];

/** How long a node trusts its list of collections bound to a process (also invalidated by sync messages). */
const BOUND_TTL_MS = 10_000;

/** Lock-table key that marks "items of this parent are locked": `@<foreignKey>=<parentValue>`. */
export function parentMarker(foreignKey: string, parentValue: unknown): string {
  return `@${foreignKey}=${String(parentValue)}`;
}

/**
 * Blocks writes, through NocoBase, to records and items locked by an approval request.
 *
 * Only collections used by a process (as records or items) can hold locks, so writes to
 * any other collection are let through without a query. That list is cached for up to
 * `BOUND_TTL_MS`, and dropped on every node when a process changes. For a collection in
 * the list, the lock check always reads the lock table, so every node of a cluster
 * enforces locks committed by any other node. Direct SQL and writes with hooks disabled
 * are outside this boundary.
 */
export class LockGuards {
  private bound: { names: Set<string>; at: number } | null = null;
  private loading: Promise<Set<string>> | null = null;
  /** Bumped by `invalidate`: a load started before it does not set the list. */
  private generation = 0;
  /** Collections marked by submissions, with the time (see `markBound`). */
  private readonly marked = new Map<string, number>();
  private active = false;
  private readonly listeners: Array<[string, Listener]>;

  constructor(
    private readonly db: Database,
    private readonly store: ApprovalStore,
    private readonly loadBound: (transaction?: Transaction) => Promise<Set<string>>,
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
      ["beforeUpsert", (values: Data, options: WriteOptions) => this.checkUpsert(values, options)],
      ["beforeBulkDestroy", (options: WriteOptions) => this.checkBulk(options)],
    ] as Array<[string, Listener]>;
  }

  start(): void {
    if (this.active) return;
    for (const [event, listener] of this.listeners) this.db.on(event, listener);
    this.active = true;
  }

  stop(): void {
    if (!this.active) return;
    for (const [event, listener] of this.listeners) this.db.off(event, listener);
    this.active = false;
  }

  /**
   * Adds collections that now hold locks (a submission), at once: a write to them is
   * checked even before the cached list is reloaded. True unless all were listed already.
   */
  markBound(names: string[]): boolean {
    const now = Date.now();
    for (const name of names) this.marked.set(name, now);
    if (!this.bound) return true;
    const added = names.filter((name) => !this.bound?.names.has(name));
    for (const name of added) this.bound.names.add(name);
    return added.length > 0;
  }

  /** Forget the cached list of bound collections (after a process change, on any node). */
  invalidate(): void {
    this.generation++;
    this.bound = null;
    this.loading = null;
  }

  /**
   * Whether a process uses this collection. An expired list still answers while it is
   * reloaded in the background; without a list, the caller waits for the one load in
   * flight, which runs in the caller's transaction: a write holding a connection never
   * waits for a second one (30 concurrent writes could otherwise exhaust the pool).
   */
  private async isBound(name: string, transaction?: Transaction): Promise<boolean> {
    if (this.bound && Date.now() - this.bound.at <= BOUND_TTL_MS) return this.bound.names.has(name);
    if (this.bound) {
      void this.reload().catch(() => undefined); // Keeps the expired list on failure.
      return this.bound.names.has(name);
    }
    return (await this.reload(transaction)).has(name);
  }

  private reload(transaction?: Transaction): Promise<Set<string>> {
    if (!this.loading) {
      const started = Date.now();
      const generation = this.generation;
      const loading: Promise<Set<string>> = this.loadBound(transaction)
        .then((names) => {
          // Collections marked by a submission during the load stay guarded.
          for (const [name, at] of this.marked) {
            if (at >= started) names.add(name);
            else this.marked.delete(name);
          }
          if (generation === this.generation) this.bound = { names, at: Date.now() };
          return names;
        })
        .finally(() => {
          if (this.loading === loading) this.loading = null;
        });
      this.loading = loading;
    }
    return this.loading;
  }

  private nameOf(instance: Model): string {
    const model = instance.constructor as { collection?: { name: string }; name: string };
    return model.collection?.name ?? model.name;
  }

  /** A business collection used by a process: the only ones that can hold locks. */
  private async watched(name: string, transaction?: Transaction): Promise<boolean> {
    return (
      isSourceCollection(this.db.getCollection(name)) && (await this.isBound(name, transaction))
    );
  }

  private async checkInstance(instance: Model, options: WriteOptions): Promise<void> {
    const name = this.nameOf(instance);
    if (await this.watched(name, options.transaction)) {
      await this.check(name, [instance], options.transaction);
    }
  }

  private async checkMany(instances: Model[], options: WriteOptions): Promise<void> {
    const first = instances[0];
    if (!first) return;
    const name = this.nameOf(first);
    if (!(await this.watched(name, options.transaction))) return;
    // With updateOnDuplicate, "new" instances may overwrite existing rows: check their keys too.
    await this.check(name, instances, options.transaction, !!options.updateOnDuplicate?.length);
  }

  private async checkBulk(options: WriteOptions): Promise<void> {
    const name = options.model?.name;
    if (!name || !options.model || !(await this.watched(name, options.transaction))) return;
    await this.requireTransaction(name, options.transaction);
    // Current read with row locks: exactly the rows the bulk write is about to change.
    const rows = await options.model.findAll({
      where: options.where,
      ...(options.transaction
        ? { transaction: options.transaction, lock: options.transaction.LOCK.UPDATE }
        : {}),
    });
    await this.check(name, rows, options.transaction);
    // An update can also move items to another (possibly locked) parent.
    if (options.attributes) {
      for (const row of rows) row.set(options.attributes);
      await this.check(name, rows, options.transaction);
    }
  }

  /**
   * `Model.upsert` runs neither the save nor the bulk hooks. It may overwrite the row
   * matching the primary key or any unique key present in the values, so those rows are
   * read (with row locks) and checked, together with the parent the values point to.
   */
  private async checkUpsert(values: Data, options: WriteOptions): Promise<void> {
    const model = options.model;
    const name = model?.name;
    if (!name || !model || !(await this.watched(name, options.transaction))) return;
    await this.requireTransaction(name, options.transaction);

    const keySets: string[][] = [];
    const pk = model.primaryKeyAttribute ?? this.db.getCollection(name).model.primaryKeyAttribute;
    keySets.push([pk]);
    if (options.conflictFields?.length) keySets.push(options.conflictFields);
    for (const unique of Object.values(model.uniqueKeys ?? {})) {
      if (unique.fields.length > 0) keySets.push(unique.fields);
    }
    const or = keySets
      .filter((fields) => fields.every((f) => values[f] !== undefined && values[f] !== null))
      .map((fields) => Object.fromEntries(fields.map((f) => [f, values[f]])));

    const existing =
      or.length === 0
        ? []
        : await model.findAll({
            where: { [Op.or]: or },
            ...(options.transaction
              ? { transaction: options.transaction, lock: options.transaction.LOCK.UPDATE }
              : {}),
          });
    const instances = options.instance ? [...existing, options.instance] : existing;
    await this.check(name, instances, options.transaction);
  }

  /**
   * Without a transaction the guard cannot hold a row lock until the write runs, so a
   * submission could commit in between. NocoBase's own repository writes always use one.
   */
  private async requireTransaction(name: string, transaction?: Transaction): Promise<void> {
    if (!transaction && (await this.isBound(name))) {
      throw new ApprovalError(
        "TRANSACTION_REQUIRED",
        `Writes to "${name}" must run in a database transaction because it is used by an approval process.`,
      );
    }
  }

  /** Foreign keys of this collection: its belongsTo fields and other collections' hasMany into it. */
  private parentRefs(name: string): ParentRef[] {
    const refs = new Map<string, ParentRef>();
    const add = (ref: ParentRef) => refs.set(`${ref.parent}:${ref.foreignKey}`, ref);
    const collection = this.db.getCollection(name);
    for (const field of collection.fields.values()) {
      if (field.type === "belongsTo" && field.target && field.options.foreignKey) {
        const parent = this.db.getCollection(field.target as string);
        if (!isSourceCollection(parent)) continue;
        add({
          foreignKey: field.options.foreignKey as string,
          parent: parent.name,
          parentKey: (field.options.targetKey as string) ?? parent.model.primaryKeyAttribute,
        });
      }
    }
    for (const other of this.db.collections.values()) {
      if (!isSourceCollection(other)) continue;
      for (const field of other.fields.values()) {
        if (field.type === "hasMany" && field.target === name && field.options.foreignKey) {
          add({
            foreignKey: field.options.foreignKey as string,
            parent: other.name,
            parentKey: (field.options.sourceKey as string) ?? other.model.primaryKeyAttribute,
          });
        }
      }
    }
    return [...refs.values()];
  }

  private async check(
    name: string,
    instances: Model[],
    transaction?: Transaction,
    mayExist = false,
  ): Promise<void> {
    await this.requireTransaction(name, transaction);
    const pk = this.db.getCollection(name).model.primaryKeyAttribute;

    // Own keys (existing rows only: a new row cannot be locked yet).
    const keys = new Set<string>();
    for (const instance of instances) {
      if (instance.isNewRecord && !mayExist) continue;
      for (const value of [instance.get(pk), instance.previous(pk)]) {
        if (value !== undefined && value !== null) keys.add(String(value));
      }
    }

    // Parent markers: adding, editing, removing or re-parenting an item of a locked parent.
    const markers = new Set<string>();
    const parents: Array<{ ref: ParentRef; values: Set<string> }> = [];
    for (const ref of this.parentRefs(name)) {
      const values = new Set<string>();
      for (const instance of instances) {
        for (const value of [instance.get(ref.foreignKey), instance.previous(ref.foreignKey)]) {
          if (value !== undefined && value !== null) values.add(String(value));
        }
      }
      for (const value of values) markers.add(parentMarker(ref.foreignKey, value));
      if (values.size > 0) parents.push({ ref, values });
    }
    if (keys.size === 0 && markers.size === 0) return;

    if (transaction) {
      // Serialise with a concurrent submission, which holds FOR UPDATE on the source row.
      if (keys.size > 0) {
        await this.db.getCollection(name).model.findAll({
          where: { [pk]: [...keys] },
          attributes: [pk],
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
      }
      for (const { ref, values } of parents) {
        await this.db.getCollection(ref.parent).model.findAll({
          where: { [ref.parentKey]: [...values] },
          attributes: [ref.parentKey],
          transaction,
          lock: transaction.LOCK.SHARE,
        });
      }
    }

    const locked = await this.store.lockedKeys(name, [...keys, ...markers], transaction);
    if (locked.size > 0) throw lockedError(locked);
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
