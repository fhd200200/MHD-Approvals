import { createUserProvider, parseJsonTemplate } from "@nocobase/acl";
import type { Context } from "@nocobase/actions";
import type { Database, Filter, Model, Transaction } from "@nocobase/database";
import { ApprovalError, type UserId } from "./engine";
import { RESOURCE } from "./schema";

type Data = Record<string, unknown>;

/** The signed-in user performing an action, with the request context used for ACL checks. */
export interface Actor {
  userId: UserId;
  roleNames: string[];
  ctx: Context;
}

export function actorOf(ctx: Context): Actor {
  const user = ctx.state.currentUser as { id?: unknown } | undefined;
  if (!user || (typeof user.id !== "number" && typeof user.id !== "string")) {
    throw new ApprovalError("FORBIDDEN", "Sign in to use approvals.");
  }
  const roles = (ctx.state.currentRoles as string[] | undefined) ?? [];
  return { userId: String(user.id), roleNames: roles, ctx };
}

function can(actor: Actor, resource: string, action: string) {
  return actor.ctx.can({ roles: actor.roleNames, resource, action }) as
    { params?: { filter?: Data; fields?: string[] } } | null | undefined;
}

/**
 * The plugin's capabilities, each granted by a snippet: configure, listAll, cancelApproved
 * (cancel approved requests) and amendApproved (reopen approved records for changes). They
 * are actions no role is given otherwise.
 */
export type Capability = "configure" | "listAll" | "cancelApproved" | "amendApproved";

/** True when the actor's roles grant one of the plugin's snippets. */
export function hasCapability(actor: Actor, capability: Capability): boolean {
  return !!can(actor, RESOURCE, capability);
}

export function requireCapability(actor: Actor, capability: Capability): void {
  if (!hasCapability(actor, capability)) {
    throw new ApprovalError("FORBIDDEN", "You do not have permission to do this.");
  }
}

/**
 * Fields of a collection the actor may read: `"all"` when unrestricted, `null` when
 * the actor cannot view the collection at all.
 */
export function readableFields(actor: Actor, collectionName: string): Set<string> | "all" | null {
  const access = can(actor, collectionName, "view");
  if (!access) return null;
  const fields = access.params?.fields;
  return Array.isArray(fields) && fields.length > 0 ? new Set(fields) : "all";
}

/**
 * The actor's data-scope filter for viewing a collection, or throws when the
 * actor cannot view it at all. `undefined` means "no restriction".
 */
export async function viewScope(
  actor: Actor,
  db: Database,
  collectionName: string,
): Promise<Data | undefined> {
  const access = can(actor, collectionName, "view");
  if (!access) {
    throw new ApprovalError("SOURCE_FORBIDDEN", "You do not have permission to view this record.");
  }
  const filter = access.params?.filter;
  if (!filter || Object.keys(filter).length === 0) return undefined;
  const missing = missingFilterField(db, collectionName, filter);
  if (missing) {
    // Fail closed: a scope we cannot apply grants nothing (e.g. "own records" on a
    // collection without Created By).
    throw new ApprovalError(
      "SOURCE_FORBIDDEN",
      `Your role's data scope uses "${missing}", which "${collectionName}" does not have.`,
    );
  }
  return (await parseJsonTemplate(filter, {
    state: actor.ctx.state,
    userProvider: createUserProvider({ db, currentUser: actor.ctx.state.currentUser }),
  })) as Data;
}

/** The first field named in a filter that the collection does not have, if any. */
function missingFilterField(db: Database, collectionName: string, filter: unknown): string | null {
  if (Array.isArray(filter)) {
    for (const entry of filter) {
      const found = missingFilterField(db, collectionName, entry);
      if (found) return found;
    }
    return null;
  }
  if (!filter || typeof filter !== "object") return null;
  const collection = db.getCollection(collectionName);
  for (const [key, value] of Object.entries(filter)) {
    if (key.startsWith("$")) {
      const found = missingFilterField(db, collectionName, value);
      if (found) return found;
      continue;
    }
    const name = key.split(".")[0] as string;
    if (!collection.getField(name) && !collection.model.rawAttributes[name]) return name;
  }
  return null;
}

/** Throws unless the actor can view this exact record under their data scope. */
export async function requireVisibleRecord(
  actor: Actor,
  db: Database,
  collectionName: string,
  key: string | number,
  transaction?: Transaction,
): Promise<void> {
  const filter = await viewScope(actor, db, collectionName);
  const found = await db.getRepository(collectionName).findOne({
    filterByTk: key,
    ...(filter ? { filter: filter as Filter } : {}),
    fields: [db.getCollection(collectionName).model.primaryKeyAttribute],
    ...(transaction ? { transaction } : {}),
  });
  if (!found) {
    throw new ApprovalError(
      "SOURCE_FORBIDDEN",
      "The record does not exist or is outside your data scope.",
    );
  }
}

/** The subset of keys the actor can view, in one scoped query. */
export async function visibleKeys(
  actor: Actor,
  db: Database,
  collectionName: string,
  keys: Array<string | number>,
): Promise<Set<string>> {
  let filter: Data | undefined;
  try {
    filter = await viewScope(actor, db, collectionName);
  } catch (error) {
    if (error instanceof ApprovalError) return new Set();
    throw error;
  }
  const pk = db.getCollection(collectionName).model.primaryKeyAttribute;
  const visible = new Set<string>();
  const unique = [...new Set(keys.map(String))];
  for (let start = 0; start < unique.length; start += 500) {
    const rows = await db.getRepository(collectionName).find({
      fields: [pk],
      filter: {
        $and: [filter ?? {}, { [pk]: { $in: unique.slice(start, start + 500) } }],
      } as Filter,
    });
    for (const row of rows as Model[]) visible.add(String(row.get(pk)));
  }
  return visible;
}

/** Whether the actor may read one field of a collection. */
export function canReadField(actor: Actor, collectionName: string, field: string): boolean {
  const fields = readableFields(actor, collectionName);
  return fields === "all" || (fields !== null && fields.has(field));
}
