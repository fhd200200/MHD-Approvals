import { Plugin } from "@nocobase/client";
import React from "react";
import { ApprovalsApi } from "./api";
import { Direction } from "./Direction";
import { NS, registerLocale } from "./locale";
import {
  ApprovalActionsBlockModel,
  ApprovalRequestsBlockModel,
  ApprovalTimelineBlockModel,
  ApprovalStatusColumnModel,
  ItemStatusColumnModel,
  ApproveSelectedActionModel,
  RejectSelectedActionModel,
  RequestAmendmentActionModel,
  SubmitForApprovalActionModel,
} from "./models";
import { REQUEST_ROUTE } from "./requests/paths";
import { RequestPage } from "./requests/RequestPage";
import { ProcessesPage } from "./settings/ProcessesPage";
import { registerWorkflow } from "./workflow";

/** Plugin for NocoBase's main application, which hosts the flow-engine pages. */
export default class MhdApprovalsClient extends Plugin {
  override async load() {
    registerLocale(this.app.i18n);
    const api = new ApprovalsApi(this.app.apiClient);
    this.app.flowEngine.registerModels({
      ApprovalActionsBlockModel,
      ApprovalRequestsBlockModel,
      ApprovalTimelineBlockModel,
      ApprovalStatusColumnModel,
      ItemStatusColumnModel,
      ApproveSelectedActionModel,
      RejectSelectedActionModel,
      SubmitForApprovalActionModel,
      RequestAmendmentActionModel,
    });
    // "Approval event" trigger and "Submit for approval" node, when Workflow is enabled.
    registerWorkflow(this.app as never, api);
    // Request page; server notifications link here.
    this.app.router.add("admin.mhd-approvals-request", {
      path: REQUEST_ROUTE,
      Component: () => (
        <Direction>
          <RequestPage api={api} />
        </Direction>
      ),
    });
    this.app.pluginSettingsManager.add("mhd-approvals", {
      title: this.app.i18n.t("MHD Approvals", { ns: NS }),
      icon: "AuditOutlined",
      aclSnippet: "pm.mhd-approvals.configure",
      Component: () => (
        <Direction>
          <ProcessesPage api={api} />
        </Direction>
      ),
    });
  }
}
