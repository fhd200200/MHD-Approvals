import type { FlowModel } from "@nocobase/flow-engine";
import { isBusinessField } from "../../shared/fields";

/** The parts of a client collection field the default page reads. */
export interface ClientField {
  name: string;
  type?: string;
  interface?: string | null;
  target?: string;
  title?: string;
  resourceName?: string;
  sourceKey?: string;
  options?: { primaryKey?: boolean; isForeignKey?: boolean; hidden?: boolean };
}

export interface ClientCollection {
  name: string;
  title?: string;
  dataSourceKey?: string;
  filterTargetKey?: string | string[];
  getFields(): ClientField[];
  getField(name: string): ClientField | undefined;
}

const TO_MANY = new Set(["hasMany", "belongsToMany", "belongsToArray"]);

const shape = (f: ClientField) => ({
  name: f.name,
  type: f.type,
  interface: f.interface,
  primaryKey: f.options?.primaryKey === true,
  isForeignKey: f.options?.isForeignKey === true,
  hidden: f.options?.hidden === true,
});

/** Fields for the record's Details block: business fields, no lists of related records. */
export function detailsFieldNames(collection: ClientCollection): string[] {
  return collection
    .getFields()
    .filter((f) => isBusinessField(shape(f)) && !TO_MANY.has(f.type ?? ""))
    .map((f) => f.name);
}

/** Columns for the line items: business fields, without the link back to the record. */
export function itemColumnNames(items: ClientCollection, parentCollection: string): string[] {
  return items
    .getFields()
    .filter(
      (f) =>
        isBusinessField(shape(f)) &&
        !TO_MANY.has(f.type ?? "") &&
        !(f.type === "belongsTo" && f.target === parentCollection),
    )
    .map((f) => f.name);
}

/** Where the default page is built and for which record. */
export interface DefaultPageTarget {
  /** The page's first tab's block grid (a `BlockGridModel`). */
  grid: FlowModel;
  dataSourceKey: string;
  collectionName: string;
  /** The line items association (process mode "items"), or null. */
  itemsField: string | null;
}

type MenuItem = { key?: string; createModelOptions?: unknown };
type ModelOptions = Record<string, unknown>;
type DefineChildren = (ctx: unknown) => MenuItem[] | Promise<MenuItem[]>;

/** NocoBase's own "add field" menu for a block's fields, to create them as the UI editor does. */
async function fieldOptions(
  model: FlowModel,
  itemClass: string,
  names: string[],
): Promise<ModelOptions[]> {
  const Item = model.flowEngine.getModelClass(itemClass) as unknown as
    | { defineChildren?: DefineChildren }
    | undefined;
  if (!Item?.defineChildren) return [];
  const menu = await Item.defineChildren(model.context);
  const byKey = new Map(menu.map((m) => [m.key, m]));
  const options: ModelOptions[] = [];
  for (const name of names) {
    const create = byKey.get(name)?.createModelOptions;
    const value = typeof create === "function" ? await (create as () => unknown)() : create;
    if (value && typeof value === "object") options.push(value as ModelOptions);
  }
  return options;
}

/** Creates a model as a child of `parent` (in memory; saved with its parent). */
async function child(parent: FlowModel, subKey: string, options: ModelOptions) {
  const model = await parent.flowEngine.createModelAsync({
    ...options,
    parentId: parent.uid,
    subKey,
    subType: "array",
  } as never);
  parent.addSubModel(subKey, model);
  return model;
}

/** Adds a block to the page's grid and saves it with its children, as "Add block" does. */
async function addBlock(
  grid: FlowModel,
  build: (block: FlowModel) => Promise<void>,
  options: ModelOptions,
) {
  const block = await grid.flowEngine.createModelAsync({
    ...options,
    parentId: grid.uid,
    subKey: "items",
    subType: "array",
  } as never);
  await build(block);
  block.isNew = true;
  grid.addSubModel("items", block);
  await block.afterAddAsSubModel();
  await block.save();
  block.isNew = false;
  return block;
}

const titleStep = (title: string | undefined) =>
  title ? { cardSettings: { titleDescription: { title } } } : {};

/**
 * Fills an empty request page with a starting layout the admin can then change in the
 * UI editor: the approval actions, the record's details ("Current record"), its line
 * items (with Approve / Reject selected and their approval status) and the timeline.
 */
export async function createDefaultPage(target: DefaultPageTarget): Promise<void> {
  const { grid, dataSourceKey, collectionName, itemsField } = target;
  const dsm = grid.context.dataSourceManager as {
    getCollection(ds: string, name: string): ClientCollection | undefined;
  };
  const collection = dsm.getCollection(dataSourceKey, collectionName);
  if (!collection) throw new Error(`Collection "${collectionName}" was not found.`);

  await addBlock(grid, async () => {}, { use: "ApprovalActionsBlockModel" });

  await addBlock(
    grid,
    async (block) => {
      const fields = block.subModels?.grid as FlowModel;
      for (const options of await fieldOptions(
        fields,
        "DetailsItemModel",
        detailsFieldNames(collection),
      )) {
        await child(fields, "items", options);
      }
    },
    {
      use: "DetailsBlockModel",
      stepParams: {
        resourceSettings: {
          init: { dataSourceKey, collectionName, filterByTk: "{{ctx.view.inputArgs.filterByTk}}" },
        },
        ...titleStep(collection.title),
      },
      subModels: { grid: { use: "DetailsGridModel" } },
    },
  );

  const association = itemsField ? collection.getField(itemsField) : undefined;
  const items = association?.target
    ? dsm.getCollection(dataSourceKey, association.target)
    : undefined;
  if (association && items) {
    const parentKey = Array.isArray(collection.filterTargetKey)
      ? collection.filterTargetKey[0]
      : collection.filterTargetKey;
    // As NocoBase's "Associated records": the record's key comes from the view when it is
    // the association's source key, otherwise from the record.
    const sourceId =
      !association.sourceKey || association.sourceKey === parentKey
        ? "{{ctx.view.inputArgs.filterByTk}}"
        : `{{ctx.popup.record.${association.sourceKey}}}`;
    await addBlock(
      grid,
      async (table) => {
        for (const options of await fieldOptions(
          table,
          "TableColumnModel",
          itemColumnNames(items, collectionName),
        )) {
          await child(table, "columns", options);
        }
        await child(table, "columns", { use: "ApprovalStatusColumnModel" });
        await child(table, "actions", { use: "ApproveSelectedActionModel" });
        await child(table, "actions", { use: "RejectSelectedActionModel" });
      },
      {
        use: "TableBlockModel",
        stepParams: {
          resourceSettings: {
            init: {
              dataSourceKey,
              collectionName: items.name,
              associationName: association.resourceName ?? `${collectionName}.${association.name}`,
              sourceId,
            },
          },
          ...titleStep(association.title),
        },
      },
    );
  }

  await addBlock(grid, async () => {}, { use: "ApprovalTimelineBlockModel" });
  await grid.saveStepParams();
}

/** The block grid of a page's first tab, once NocoBase has loaded it. */
export function firstTabGrid(page: FlowModel): FlowModel | undefined {
  const tabs = page.subModels?.tabs as FlowModel[] | undefined;
  const tab = tabs?.[0];
  if (!tab) return undefined;
  const mounted = tab.subModels?.grid as FlowModel | undefined;
  if (mounted) return mounted;
  let found: FlowModel | undefined;
  tab.flowEngine.forEachModel((m: FlowModel) => {
    if (!found && m.parentId === tab.uid && m.subKey === "grid") found = m;
  });
  return found;
}
