import type { Database, Model, Transaction } from "@nocobase/database";
import { Op } from "@nocobase/database";
import { sameStored } from "./amendments";
import { ApprovalError } from "./engine";
import { isSourceCollection } from "./metadata";
import { STATUS_WRITE } from "./status-field";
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
  /** The plugin's own write of this status field (see `StatusWriter`). */
  [STATUS_WRITE]?: string;
}

const NO_FIELDS: ReadonlySet<string> = new Set();

/** A foreign-key column on a collection and the parent collection it points to. */
interface ParentRef {
  foreignKey: string;
  parent: string;
  parentKey: string;
}

type Listener = Parameters<Database["on"]>[1];

/** Values a writable field may take (`null`: any). */
export type WritableColumns = Map<string, ReadonlySet<string> | null>;

/** What a process lets through its locks, by column (a many-to-one field's foreign key). */
export interface LockRules {
  collectionName: string;
  /** The lines (mode "record") or items (mode "items") locked with the record. */
  linesCollection: string | null;
  record: WritableColumns;
  lines: WritableColumns;
  /** Columns of the record an amendment may not change. */
  fixed: ReadonlySet<string>;
}

/** Field types whose columns NocoBase writes on every save, or computes: never "a change". */
const AUTOMATIC_TYPES = new Set(["formula", "createdAt", "updatedAt", "createdBy", "updatedBy"]);
const AUTOMATIC_NAMES = ["createdAt", "updatedAt", "createdById", "updatedById"];

/** How long a node trusts its list of collections bound to a process (also invalidated by sync messages). */
const BOUND_TTL_MS = 10_000;

/** Lock-table key that marks "items of this parent are locked": `@<foreignKey>=<parentValue>`. */
export function parentMarker(foreignKey: string, parentValue: unknown): string {
  return `@${foreignKey}=${String(parentValue)}`;
}

/**
 * Lock-table key that marks "this record has an open amendment": it may be edited (that is
 * what the amendment is for) but not deleted, so that it can still be submitted or set back.
 */
export function amendmentMarker(recordKey: string): string {
  return `~${recordKey}`;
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
  /**
   * Collections that a submission on this node or another has locked records of. They
   * stay guarded whatever a reload returns: a load may read an older snapshot (for
   * example a MySQL REPEATABLE READ transaction that started before the process).
   */
  private readonly marked = new Set<string>();
  private active = false;
  private readonly listeners: Array<[string, Listener]>;
  /** Status fields per collection: only the plugin writes them. Cached like `bound`. */
  private fields: { map: Map<string, Set<string>>; at: number } | null = null;
  private fieldsLoading: Promise<Map<string, Set<string>>> | null = null;
  /** Lock rules per process id. Cached like `bound`. */
  private rules: { map: Map<number, LockRules>; at: number } | null = null;
  private rulesLoading: Promise<Map<number, LockRules>> | null = null;

  constructor(
    private readonly db: Database,
    private readonly store: ApprovalStore,
    private readonly loadBound: (transaction?: Transaction) => Promise<Set<string>>,
    private readonly loadStatusFields: (
      transaction?: Transaction,
    ) => Promise<Map<string, Set<string>>> = async () => new Map(),
    private readonly loadLockRules: (
      transaction?: Transaction,
    ) => Promise<Map<number, LockRules>> = async () => new Map(),
  ) {
    this.listeners = [
      [
        "beforeSave",
        (instance: Model, options: WriteOptions) => this.checkInstance(instance, options),
      ],
      [
        "beforeDestroy",
        (instance: Model, options: WriteOptions) => this.checkInstance(instance, options, true),
      ],
      [
        "beforeBulkCreate",
        (instances: Model[], options: WriteOptions) => this.checkMany(instances, options),
      ],
      ["beforeBulkUpdate", (options: WriteOptions) => this.checkBulk(options)],
      ["beforeUpsert", (values: Data, options: WriteOptions) => this.checkUpsert(values, options)],
      ["beforeBulkDestroy", (options: WriteOptions) => this.checkBulk(options, true)],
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
    for (const name of names) this.marked.add(name);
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
    this.fields = null;
    this.fieldsLoading = null;
    this.rules = null;
    this.rulesLoading = null;
  }

  /** The lock rules of each process; one load serves concurrent writers (as `reload`). */
  private async lockRules(transaction?: Transaction): Promise<Map<number, LockRules>> {
    if (this.rules && Date.now() - this.rules.at <= BOUND_TTL_MS) return this.rules.map;
    if (!this.rulesLoading) {
      const generation = this.generation;
      const loading = this.loadLockRules(transaction)
        .then((map) => {
          if (generation === this.generation) this.rules = { map, at: Date.now() };
          return map;
        })
        .finally(() => {
          if (this.rulesLoading === loading) this.rulesLoading = null;
        });
      this.rulesLoading = loading;
    }
    return this.rulesLoading;
  }

  /** The rules of the processes that hold these locks, by request id. */
  private async rulesOf(
    requestIds: Iterable<number>,
    transaction?: Transaction,
  ): Promise<Map<number, LockRules>> {
    const processes = await this.store.processesOf([...new Set(requestIds)], transaction);
    const rules = await this.lockRules(transaction);
    const byRequest = new Map<number, LockRules>();
    for (const [requestId, processId] of processes) {
      const rule = rules.get(processId);
      if (rule) byRequest.set(requestId, rule);
    }
    return byRequest;
  }

  /** Columns NocoBase sets on every save or computes (timestamps, authors, formulas). */
  private automaticColumns(name: string): Set<string> {
    const columns = new Set(AUTOMATIC_NAMES);
    const fields = this.db.getCollection(name)?.fields;
    for (const [fieldName, field] of fields ?? []) {
      if (!AUTOMATIC_TYPES.has(field.type)) continue;
      columns.add(fieldName);
      const fk = field.options.foreignKey as string | undefined;
      if (fk) columns.add(fk);
    }
    return columns;
  }

  /** The columns a save really changes ("10.00" written as 10 is no change). */
  private realChanges(name: string, instance: Model): string[] {
    const changed = instance.changed();
    if (!changed) return [];
    const automatic = this.automaticColumns(name);
    return changed.filter(
      (column) =>
        !automatic.has(column) && !sameStored(instance.previous(column), instance.get(column)),
    );
  }

  /** The status fields of a collection; one load serves concurrent writers (as `reload`). */
  private async statusFieldsOf(
    name: string,
    transaction?: Transaction,
  ): Promise<ReadonlySet<string>> {
    if (this.fields && Date.now() - this.fields.at <= BOUND_TTL_MS) {
      return this.fields.map.get(name) ?? NO_FIELDS;
    }
    if (!this.fieldsLoading) {
      const generation = this.generation;
      const loading = this.loadStatusFields(transaction)
        .then((map) => {
          if (generation === this.generation) this.fields = { map, at: Date.now() };
          return map;
        })
        .finally(() => {
          if (this.fieldsLoading === loading) this.fieldsLoading = null;
        });
      this.fieldsLoading = loading;
    }
    return (await this.fieldsLoading).get(name) ?? NO_FIELDS;
  }

  /**
   * Status fields: the plugin's own write (marked with `STATUS_WRITE`) may change its field
   * and nothing else, and passes the lock (true: the write is fully checked). Any other write
   * may not change a status field; a new record's value is dropped, so that copying a record
   * or importing one does not fail.
   */
  private async checkStatusFields(
    name: string,
    instances: Model[],
    options: WriteOptions,
    /** Fields an `updateOnDuplicate` writes: checked by `checkDuplicateStatus`, kept as sent. */
    keep: readonly string[] = [],
  ): Promise<boolean> {
    const own = options[STATUS_WRITE];
    if (own) {
      // NocoBase recomputes formula fields on every save, so they show as changed (a stored
      // "10.00" becomes 10) though they only follow the record's other values.
      const computed = this.computedFieldsOf(name);
      const ok = instances.every((instance) => {
        const changed = instance.changed();
        // `false`: nothing changed.
        return (
          !instance.isNewRecord &&
          (changed === false || changed.every((f) => f === own || computed.has(f)))
        );
      });
      if (!ok) throw protectedError();
      return true;
    }
    const fields = await this.statusFieldsOf(name, options.transaction);
    if (fields.size === 0) return false;
    for (const instance of instances) {
      for (const field of fields) {
        if (keep.includes(field)) continue;
        if (instance.isNewRecord) {
          const value = instance.get(field);
          if (value !== undefined && value !== null) instance.set(field, null);
        } else if (instance.changed(field)) {
          throw protectedError(field);
        }
      }
    }
    return false;
  }

  /** Fields of a collection whose value NocoBase computes on save (formula fields). */
  private computedFieldsOf(name: string): Set<string> {
    const names = new Set<string>();
    const fields = this.db.getCollection(name)?.fields;
    if (!fields) return names;
    for (const [fieldName, field] of fields) {
      if (field.type === "formula") names.add(fieldName);
    }
    return names;
  }

  /** The status fields of a collection among these field names. */
  private async statusFieldsIn(
    name: string,
    fieldNames: string[],
    options: WriteOptions,
  ): Promise<string[]> {
    if (fieldNames.length === 0) return [];
    const fields = await this.statusFieldsOf(name, options.transaction);
    return fieldNames.filter((f) => fields.has(f));
  }

  /**
   * `bulkCreate` with `updateOnDuplicate` that writes a status field: a row that overwrites
   * a record (same primary key) must send its stored value, and one that inserts may not set
   * a status. With other unique keys a row could overwrite a record they match, so it must
   * leave the status out.
   */
  private async checkDuplicateStatus(
    name: string,
    instances: Model[],
    fields: string[],
    options: WriteOptions,
  ): Promise<void> {
    const model = this.db.getCollection(name).model;
    const pk = model.primaryKeyAttribute;
    const keys = instances.map((i) => i.get(pk)).filter((v) => v !== undefined && v !== null);
    const rows =
      keys.length === 0
        ? []
        : await model.findAll({
            where: { [pk]: { [Op.in]: keys } },
            ...(options.transaction
              ? { transaction: options.transaction, lock: options.transaction.LOCK.UPDATE }
              : {}),
          });
    const byKey = new Map(rows.map((row) => [String(row.get(pk)), row]));
    const uniqueKeys = (model as unknown as { uniqueKeys?: Record<string, { fields: string[] }> })
      .uniqueKeys;
    const otherUnique = Object.values(uniqueKeys ?? {}).some(
      (u) => !(u.fields.length === 1 && u.fields[0] === pk),
    );
    for (const instance of instances) {
      const key = instance.get(pk);
      const row = key === undefined || key === null ? undefined : byKey.get(String(key));
      for (const field of fields) {
        const value = instance.get(field);
        if (value === undefined) continue;
        const changes = row ? !sameValue(row.get(field), value) : value !== null || otherUnique;
        if (changes) throw protectedError(field);
      }
    }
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
      const generation = this.generation;
      const loading: Promise<Set<string>> = this.loadBound(transaction)
        .then((names) => {
          for (const name of this.marked) names.add(name);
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

  private async checkInstance(
    instance: Model,
    options: WriteOptions,
    destroying = false,
  ): Promise<void> {
    const name = this.nameOf(instance);
    if (await this.watched(name, options.transaction)) {
      if (!destroying && (await this.checkStatusFields(name, [instance], options))) return;
      await this.check(name, [instance], options.transaction, { destroying });
    }
  }

  private async checkMany(instances: Model[], options: WriteOptions): Promise<void> {
    const first = instances[0];
    if (!first) return;
    const name = this.nameOf(first);
    if (!(await this.watched(name, options.transaction))) return;
    const duplicate = await this.statusFieldsIn(name, options.updateOnDuplicate ?? [], options);
    if (duplicate.length > 0) {
      await this.requireTransaction(name, options.transaction);
      await this.checkDuplicateStatus(name, instances, duplicate, options);
    }
    if (await this.checkStatusFields(name, instances, options, duplicate)) return;
    // With updateOnDuplicate, "new" instances may overwrite existing rows: check their keys too.
    await this.check(name, instances, options.transaction, {
      mayExist: !!options.updateOnDuplicate?.length,
      strict: true,
    });
  }

  private async checkBulk(options: WriteOptions, destroying = false): Promise<void> {
    const name = options.model?.name;
    if (!name || !options.model || !(await this.watched(name, options.transaction))) return;
    const attributes = options.attributes ?? {};
    const statusFields = await this.statusFieldsIn(name, Object.keys(attributes), options);
    await this.requireTransaction(name, options.transaction);
    // Current read with row locks: exactly the rows the bulk write is about to change.
    const rows = await options.model.findAll({
      where: options.where,
      ...(options.transaction
        ? { transaction: options.transaction, lock: options.transaction.LOCK.UPDATE }
        : {}),
    });
    // A status field may be sent, but only with the value each row already has.
    for (const field of statusFields) {
      if (rows.some((row) => !sameValue(row.get(field), attributes[field]))) {
        throw protectedError(field);
      }
    }
    await this.check(name, rows, options.transaction, { destroying });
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
    await this.checkUpsertStatus(name, values, existing, options);
    const instances = options.instance ? [...existing, options.instance] : existing;
    // An upsert writes its values over the rows it matches: any lock refuses it.
    await this.check(name, instances, options.transaction, { strict: true });
  }

  /**
   * An upsert may not change a status field: compared with each row it may overwrite (an
   * unchanged value passes, `null` included). Without such a row it inserts, and a new
   * record cannot start with a status.
   */
  private async checkUpsertStatus(
    name: string,
    values: Data,
    existing: Model[],
    options: WriteOptions,
  ): Promise<void> {
    const fields = await this.statusFieldsOf(name, options.transaction);
    for (const field of fields) {
      if (values[field] === undefined) continue;
      const value = values[field];
      const changes =
        existing.length === 0
          ? value !== null
          : existing.some((row) => !sameValue(row.get(field), value));
      if (changes) throw protectedError(field);
    }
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

  /**
   * Refuses writes to locked rows and to the lines of locked records. A save of a locked row
   * may change only the columns the process lets through (with their allowed values);
   * one that changes nothing passes. Deleting, adding or moving lines is refused. While a
   * record is amended, its fixed columns may not change and its approved lines may not be
   * deleted. `strict`: any lock refuses the write (upserts, bulk creates).
   */
  private async check(
    name: string,
    instances: Model[],
    transaction?: Transaction,
    { mayExist = false, destroying = false, strict = false } = {},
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

    const amendments = [...keys].map(amendmentMarker);
    const found = await this.store.lockedKeys(
      name,
      [...keys, ...markers, ...amendments],
      transaction,
    );
    if (found.size === 0) return;
    const locked = new Map([...found].filter(([key]) => !key.startsWith("~")));
    const amended = new Map([...found].filter(([key]) => key.startsWith("~")));
    const rules = await this.rulesOf(found.values(), transaction);

    if (destroying) {
      if (amended.size > 0) {
        const [requestId] = amended.values();
        throw rules.get(requestId as number)?.collectionName === name
          ? new ApprovalError(
              "AMENDMENT_OPEN",
              "This record has an open amendment and cannot be deleted. Submit or discard the amendment first.",
            )
          : new ApprovalError(
              "APPROVED_LINE",
              "This line is part of the approved version and cannot be removed in an amendment. Change it instead.",
            );
      }
      if (locked.size > 0) throw lockedError(locked);
      return;
    }
    if (locked.size > 0 && strict) throw lockedError(locked);

    const refs = this.parentRefs(name);
    for (const instance of instances) {
      const own = [instance.get(pk), instance.previous(pk)]
        .filter((v) => v !== undefined && v !== null)
        .map(String);
      const lockedBy =
        own.map((k) => locked.get(k)).find((id) => id !== undefined) ??
        refs
          .flatMap((ref) =>
            [instance.get(ref.foreignKey), instance.previous(ref.foreignKey)]
              .filter((v) => v !== undefined && v !== null)
              .map((v) => parentMarker(ref.foreignKey, v)),
          )
          .map((m) => locked.get(m))
          .find((id) => id !== undefined);
      if (lockedBy !== undefined) {
        // A new line of a locked record, or a line moved to or from one.
        if (instance.isNewRecord) throw lockedError(new Map([["", lockedBy]]));
        const moved = [pk, ...refs.map((ref) => ref.foreignKey)].some(
          (column) =>
            instance.changed(column) &&
            !sameStored(instance.previous(column), instance.get(column)),
        );
        if (moved) throw lockedError(new Map([["", lockedBy]]));
        const rule = rules.get(lockedBy);
        const writable =
          rule?.collectionName === name
            ? rule.record
            : rule?.linesCollection === name
              ? rule.lines
              : undefined;
        for (const column of this.realChanges(name, instance)) {
          const allowed = writable?.get(column);
          if (allowed === undefined) throw this.fieldLocked(name, column, lockedBy);
          if (allowed && !allowed.has(String(instance.get(column)))) {
            throw this.valueLocked(name, column, allowed, lockedBy);
          }
        }
      }
      const amendedBy = own.map((k) => amended.get(amendmentMarker(k))).find((v) => v);
      const rule = amendedBy === undefined ? undefined : rules.get(amendedBy);
      if (rule?.collectionName === name && rule.fixed.size > 0) {
        const fixed = this.realChanges(name, instance).find((c) => rule.fixed.has(c));
        if (fixed) {
          throw new ApprovalError(
            "FIXED_IN_AMENDMENT",
            `"${this.titleOf(name, fixed)}" cannot change in an amendment.`,
            { field: fixed },
          );
        }
      }
    }
  }

  /** A column's field title, for messages (a foreign key shows its association's title). */
  private titleOf(name: string, column: string): string {
    const collection = this.db.getCollection(name);
    for (const field of collection?.fields.values() ?? []) {
      if (
        field.name === column ||
        (field.type === "belongsTo" && field.options.foreignKey === column)
      ) {
        const title = (field.options.uiSchema as { title?: unknown } | undefined)?.title;
        return typeof title === "string" && title && !title.includes("{{") ? title : field.name;
      }
    }
    return column;
  }

  private fieldLocked(name: string, column: string, requestId: number): ApprovalError {
    return new ApprovalError(
      "RECORD_LOCKED",
      `This record is locked by approval request #${requestId}: "${this.titleOf(name, column)}" cannot be changed while the request is in review or after it is approved.`,
      { requestId, field: column },
    );
  }

  private valueLocked(
    name: string,
    column: string,
    allowed: ReadonlySet<string>,
    requestId: number,
  ): ApprovalError {
    return new ApprovalError(
      "RECORD_LOCKED",
      `This record is locked by approval request #${requestId}: "${this.titleOf(name, column)}" can only be set to ${[...allowed].join(", ")}.`,
      { requestId, field: column, values: [...allowed] },
    );
  }
}

/** Whether two stored values are equal (`null` and `undefined` are both "empty"). */
function sameValue(a: unknown, b: unknown): boolean {
  const empty = (v: unknown) => v === null || v === undefined;
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  return String(a) === String(b);
}

function protectedError(field?: string): ApprovalError {
  return new ApprovalError(
    "STATUS_FIELD_PROTECTED",
    field
      ? `"${field}" is the approval status field: only the approval process can change it.`
      : "The approval status write may only change the status field.",
    field ? { field } : undefined,
  );
}

function lockedError(locked: Map<string, number>): ApprovalError {
  const requestId = [...locked.values()][0];
  return new ApprovalError(
    "RECORD_LOCKED",
    `This record is locked by approval request #${requestId}. It cannot be changed while the request is in review or after it is approved.`,
    { requestId },
  );
}
