import {
  ActionModel,
  ActionSceneEnum,
  BlockModel,
  TableCustomColumnModel,
} from "@nocobase/client-v2";
import { FlowsFloatContextMenu, tExpr, type MultiRecordResource } from "@nocobase/flow-engine";
import React from "react";
import { ApprovalsApi, type RequestClient } from "./api";
import { Direction } from "./Direction";
import { NS } from "./locale";
import { RequestsList } from "./requests/RequestsList";
import {
  DEFAULT_LIST_SETTINGS,
  LIST_COLUMNS,
  LIST_VIEWS,
  normalizeSettings,
  type ListSettings,
} from "./requests/listSettings";
import { AmendDialog } from "./review/AmendDialog";
import { BulkDecision } from "./review/BulkDecision";
import { RequestTimeline } from "./review/RequestTimeline";
import { CHANGED_EVENT, notifyChanged } from "./review/useRecordRequest";
import { StatusBatcher } from "./status/batcher";
import { StatusCell } from "./status/StatusCell";
import { ItemStatusCell } from "./status/ItemStatusCell";
import { RequestCache } from "./status/itemStatus";
import { ReviewActions } from "./review/ReviewActions";
import { SubmitDialog } from "./submit/SubmitDialog";

/**
 * The record a block in a record's popup belongs to (`ctx.view.inputArgs`). On the
 * request page, the view also names the request (`mhdRequestId`), so blocks show that
 * request rather than the record's latest one.
 */
function popupRecord(model: { context: BlockModel["context"] }) {
  const args = (model.context.view?.inputArgs ?? {}) as {
    collectionName?: string;
    filterByTk?: string | number;
    mhdRequestId?: number;
  };
  return {
    collectionName: args.collectionName,
    sourceKey: args.filterByTk,
    ...(typeof args.mhdRequestId === "number" ? { requestId: args.mhdRequestId } : {}),
  };
}

/** Block for a record's popup: the request's state and Approve / Reject / Return / Withdraw. */
export class ApprovalActionsBlockModel extends BlockModel {
  override renderComponent() {
    const api = new ApprovalsApi(this.context.api as RequestClient);
    return (
      <Direction>
        <ReviewActions api={api} {...popupRecord(this)} />
      </Direction>
    );
  }
}
ApprovalActionsBlockModel.define({ label: tExpr("Approval actions", { ns: NS }) });

/** Block for a record's popup: the history of the record's latest request. */
export class ApprovalTimelineBlockModel extends BlockModel {
  override renderComponent() {
    const api = new ApprovalsApi(this.context.api as RequestClient);
    return (
      <Direction>
        <RequestTimeline api={api} {...popupRecord(this)} />
      </Direction>
    );
  }
}
ApprovalTimelineBlockModel.define({ label: tExpr("Approval timeline", { ns: NS }) });

/** Block: the user's approval requests (waiting for them, submitted, reviewed, all). */
export class ApprovalRequestsBlockModel extends BlockModel {
  override renderComponent() {
    const api = new ApprovalsApi(this.context.api as RequestClient);
    const settings = normalizeSettings(this.props.listSettings as Partial<ListSettings>);
    return (
      <Direction>
        <RequestsList
          // Remount when the tabs change, so the first configured tab opens.
          key={settings.views.join(",")}
          api={api}
          settings={settings}
        />
      </Direction>
    );
  }
}
ApprovalRequestsBlockModel.define({ label: tExpr("Approval requests", { ns: NS }) });

const ordered = (
  title: string,
  description: string,
  options: Array<{ key: string; label: string }>,
) => ({
  type: "array",
  title: tExpr(title, { ns: NS }),
  description: tExpr(description, { ns: NS }),
  "x-decorator": "FormItem",
  "x-component": "Select",
  "x-component-props": { mode: "multiple" },
  enum: options.map((o) => ({ value: o.key, label: tExpr(o.label, { ns: NS }) })),
});

/** Settings of the list (UI editor): tabs and columns (shown, in order), page size, search, bulk. */
ApprovalRequestsBlockModel.registerFlow({
  key: "mhdRequestsSettings",
  title: tExpr("Approval requests", { ns: NS }),
  steps: {
    views: {
      title: tExpr("Tabs", { ns: NS }),
      uiSchema: {
        views: ordered("Tabs", "The tabs to show, in this order. The first one opens.", LIST_VIEWS),
      },
      defaultParams: { views: DEFAULT_LIST_SETTINGS.views },
      handler(ctx, params) {
        ctx.model.setProps("listSettings", {
          ...(ctx.model.props.listSettings as object),
          views: params.views,
        });
      },
    },
    columns: {
      title: tExpr("Columns", { ns: NS }),
      uiSchema: {
        columns: ordered("Columns", "The columns to show, in this order.", LIST_COLUMNS),
      },
      defaultParams: { columns: DEFAULT_LIST_SETTINGS.columns },
      handler(ctx, params) {
        ctx.model.setProps("listSettings", {
          ...(ctx.model.props.listSettings as object),
          columns: params.columns,
        });
      },
    },
    pageSize: {
      title: tExpr("Page size", { ns: NS }),
      uiMode: {
        type: "select",
        key: "pageSize",
        props: { options: [10, 20, 50, 100].map((n) => ({ label: String(n), value: n })) },
      },
      defaultParams: { pageSize: DEFAULT_LIST_SETTINGS.pageSize },
      handler(ctx, params) {
        ctx.model.setProps("listSettings", {
          ...(ctx.model.props.listSettings as object),
          pageSize: params.pageSize,
        });
      },
    },
    search: {
      title: tExpr("Search and filters", { ns: NS }),
      uiMode: { type: "switch", key: "search" },
      defaultParams: { search: DEFAULT_LIST_SETTINGS.search },
      handler(ctx, params) {
        ctx.model.setProps("listSettings", {
          ...(ctx.model.props.listSettings as object),
          search: params.search,
        });
      },
    },
    bulk: {
      title: tExpr("Approve or reject several at once", { ns: NS }),
      uiMode: { type: "switch", key: "bulk" },
      defaultParams: { bulk: DEFAULT_LIST_SETTINGS.bulk },
      handler(ctx, params) {
        ctx.model.setProps("listSettings", {
          ...(ctx.model.props.listSettings as object),
          bulk: params.bulk,
        });
      },
    },
  },
});

/** Record action: opens a dialog to submit the record with one of the eligible processes. */
export class SubmitForApprovalActionModel extends ActionModel {
  static scene = ActionSceneEnum.record;
  override defaultProps = {
    type: "link" as const,
    title: tExpr("Submit for approval", { ns: NS }),
    icon: "AuditOutlined",
  };
}
SubmitForApprovalActionModel.define({ label: tExpr("Submit for approval", { ns: NS }) });
SubmitForApprovalActionModel.registerFlow({
  key: "mhdSubmit",
  on: "click",
  steps: {
    open: {
      async handler(ctx) {
        const block = ctx.blockModel;
        const collection = block?.collection;
        const record = ctx.record as Record<string, unknown> | undefined;
        if (!collection || !record) {
          ctx.message.error(ctx.t("No record", { ns: NS }));
          return;
        }
        if (collection.dataSourceKey && collection.dataSourceKey !== "main") {
          ctx.message.error(ctx.t("Approvals work only with the main data source.", { ns: NS }));
          return;
        }
        const sourceKey = collection.getFilterByTK(record) as string | number;
        const api = new ApprovalsApi(ctx.api as RequestClient);
        ctx.viewer.dialog({
          title: ctx.t("Submit for approval", { ns: NS }),
          width: 520,
          content: (view: { close: () => unknown }) => (
            <Direction>
              <SubmitDialog
                api={api}
                collectionName={collection.name}
                sourceKey={sourceKey}
                onCancel={() => void view.close()}
                onSubmitted={(requestId) => {
                  notifyChanged(requestId);
                  ctx.message.success(ctx.t("Submitted for approval.", { ns: NS }));
                  void view.close();
                  void block?.resource?.refresh?.();
                }}
              />
            </Direction>
          ),
        });
      },
    },
  },
});

/** Record action: opens an approved record for changes, to be approved again. */
export class RequestAmendmentActionModel extends ActionModel {
  static scene = ActionSceneEnum.record;
  override defaultProps = {
    type: "link" as const,
    title: tExpr("Request amendment", { ns: NS }),
    icon: "EditOutlined",
  };
}
RequestAmendmentActionModel.define({ label: tExpr("Request amendment", { ns: NS }) });
RequestAmendmentActionModel.registerFlow({
  key: "mhdAmend",
  on: "click",
  steps: {
    open: {
      async handler(ctx) {
        const block = ctx.blockModel;
        const collection = block?.collection;
        const record = ctx.record as Record<string, unknown> | undefined;
        if (!collection || !record) {
          ctx.message.error(ctx.t("No record", { ns: NS }));
          return;
        }
        if (collection.dataSourceKey && collection.dataSourceKey !== "main") {
          ctx.message.error(ctx.t("Approvals work only with the main data source.", { ns: NS }));
          return;
        }
        const sourceKey = collection.getFilterByTK(record) as string | number;
        const api = new ApprovalsApi(ctx.api as RequestClient);
        ctx.viewer.dialog({
          title: ctx.t("Request amendment", { ns: NS }),
          width: 520,
          content: (view: { close: () => unknown }) => (
            <Direction>
              <AmendDialog
                api={api}
                collectionName={collection.name}
                sourceKey={sourceKey}
                onCancel={() => void view.close()}
                onDone={(requestId) => {
                  notifyChanged(requestId);
                  ctx.message.success(
                    ctx.t("The record is open for changes. Submit it for approval when done.", {
                      ns: NS,
                    }),
                  );
                  void view.close();
                  void block?.resource?.refresh?.();
                }}
              />
            </Direction>
          ),
        });
      },
    },
  },
});

let batcher: StatusBatcher | null = null;
/** One status cache for every table; cleared before cells reload after an action. */
function statusBatcher(client: RequestClient) {
  if (!batcher) {
    const api = new ApprovalsApi(client);
    const created = new StatusBatcher((name, keys) => api.statuses(name, keys));
    window.addEventListener(CHANGED_EVENT, () => created.clear());
    batcher = created;
  }
  return batcher;
}

/** Table column: each row's latest approval status. */
export class ApprovalStatusColumnModel extends TableCustomColumnModel {
  getColumnProps() {
    const collection = this.context.collection as
      { name: string; getFilterByTK: (r: unknown) => unknown } | undefined;
    const statuses = statusBatcher(this.context.api as RequestClient);
    const title =
      (this.props.title as string | undefined) ?? this.context.t("Approval status", { ns: NS });
    return {
      ...this.props,
      title: (
        <FlowsFloatContextMenu model={this} showBorder={false}>
          {title}
        </FlowsFloatContextMenu>
      ),
      render: (_value: unknown, record: Record<string, unknown>) => (
        <StatusCell
          batcher={statuses}
          collectionName={collection?.name}
          sourceKey={collection?.getFilterByTK(record) as string | number | undefined}
        />
      ),
    };
  }
}
ApprovalStatusColumnModel.define({ label: tExpr("Approval status", { ns: NS }) });

let requests: RequestCache | null = null;
/** One request cache for every item status column; cleared before cells reload after an action. */
function requestCache(client: RequestClient) {
  if (!requests) {
    const created = new RequestCache(new ApprovalsApi(client));
    window.addEventListener(CHANGED_EVENT, () => created.clear());
    requests = created;
  }
  return requests;
}

/**
 * Table column for a record's line items (in its popup or on the request page): each
 * item's status in the request, from one `get` call for the whole table.
 */
export class ItemStatusColumnModel extends TableCustomColumnModel {
  getColumnProps() {
    const collection = this.context.collection as
      { name: string; getFilterByTK: (r: unknown) => unknown } | undefined;
    const cache = requestCache(this.context.api as RequestClient);
    const title =
      (this.props.title as string | undefined) ?? this.context.t("Item status", { ns: NS });
    const parent = popupRecord(this);
    return {
      ...this.props,
      title: (
        <FlowsFloatContextMenu model={this} showBorder={false}>
          {title}
        </FlowsFloatContextMenu>
      ),
      render: (_value: unknown, record: Record<string, unknown>) => (
        <ItemStatusCell
          cache={cache}
          target={parent}
          collectionName={collection?.name}
          itemKey={collection?.getFilterByTK(record) as string | number | undefined}
        />
      ),
    };
  }
}
ItemStatusColumnModel.define({ label: tExpr("Item status", { ns: NS }) });

/** Table action on a record's items: approve or reject the selected line items. */
function bulkDecisionFlow(Model: typeof ActionModel, decision: "approve" | "reject") {
  Model.registerFlow({
    key: "mhdBulkDecision",
    on: "click",
    steps: {
      open: {
        async handler(ctx) {
          const block = ctx.blockModel;
          const resource = block?.resource as MultiRecordResource | undefined;
          const rows = (resource?.getSelectedRows?.() ?? []) as Array<Record<string, unknown>>;
          if (rows.length === 0) {
            ctx.message.warning(ctx.t("Select items first.", { ns: NS }));
            return;
          }
          const keys = rows.map((r) => String(block.collection.getFilterByTK(r)));
          const parent = (ctx.view?.inputArgs ?? {}) as {
            collectionName?: string;
            filterByTk?: string | number;
          };
          const api = new ApprovalsApi(ctx.api as RequestClient);
          ctx.viewer.dialog({
            title: ctx.t(decision === "approve" ? "Approve selected" : "Reject selected", {
              ns: NS,
            }),
            width: 520,
            content: (view: { close: () => unknown }) => (
              <Direction>
                <BulkDecision
                  api={api}
                  decision={decision}
                  collectionName={parent.collectionName}
                  sourceKey={parent.filterByTk}
                  selectedKeys={keys}
                  onCancel={() => void view.close()}
                  onDone={() => {
                    ctx.message.success(ctx.t("Done.", { ns: NS }));
                    void view.close();
                    void resource?.refresh?.();
                  }}
                />
              </Direction>
            ),
          });
        },
      },
    },
  });
}

export class ApproveSelectedActionModel extends ActionModel {
  static scene = ActionSceneEnum.collection;
  override defaultProps = {
    type: "primary" as const,
    title: tExpr("Approve selected", { ns: NS }),
    icon: "CheckOutlined",
  };
}
ApproveSelectedActionModel.define({ label: tExpr("Approve selected", { ns: NS }) });
bulkDecisionFlow(ApproveSelectedActionModel as unknown as typeof ActionModel, "approve");

export class RejectSelectedActionModel extends ActionModel {
  static scene = ActionSceneEnum.collection;
  override defaultProps = {
    danger: true,
    title: tExpr("Reject selected", { ns: NS }),
    icon: "CloseOutlined",
  };
}
RejectSelectedActionModel.define({ label: tExpr("Reject selected", { ns: NS }) });
bulkDecisionFlow(RejectSelectedActionModel as unknown as typeof ActionModel, "reject");
