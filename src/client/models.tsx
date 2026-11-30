import { ActionModel, ActionSceneEnum, BlockModel } from "@nocobase/client-v2";
import { tExpr } from "@nocobase/flow-engine";
import React from "react";
import { ApprovalsApi, type RequestClient } from "./api";
import { Direction } from "./Direction";
import { NS } from "./locale";
import { RequestTimeline } from "./review/RequestTimeline";
import { ReviewActions } from "./review/ReviewActions";
import { SubmitDialog } from "./submit/SubmitDialog";

/** The record a block in a record's popup belongs to (`ctx.view.inputArgs`). */
function popupRecord(model: BlockModel) {
  const args = (model.context.view?.inputArgs ?? {}) as {
    collectionName?: string;
    filterByTk?: string | number;
  };
  return { collectionName: args.collectionName, sourceKey: args.filterByTk };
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
                onSubmitted={() => {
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
