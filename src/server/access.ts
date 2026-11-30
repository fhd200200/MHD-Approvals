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
    | { params?: { filter?: Data; fields?: string[] } }
    | null
    | undefined;
}

/** True when the actor's roles grant one of the plugin's snippets (configure / listAll). */
export function hasCapability(actor: Actor, capability: "configure" | "listAll"): boolean {
  return !!can(actor, RESOURCE, capability);
}

export function requireCapability(actor: Actor, capability: "configure" | "listAll"): void {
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
  return (await parseJsonTemplate(filter, {
    state: actor.ctx.state,
    userProvider: createUserProvider({ db, currentUser: actor.ctx.state.currentUser }),
  })) as Data;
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
  const rows = await db.getRepository(collectionName).find({
    fields: [pk],
    filter: { $and: [filter ?? {}, { [pk]: { $in: keys } }] } as Filter,
  });
  return new Set(rows.map((row: Model) => String(row.get(pk))));
}
