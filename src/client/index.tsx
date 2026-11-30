import { Plugin } from "@nocobase/client";
import React from "react";
import { ApprovalsApi } from "./api";
import { Direction } from "./Direction";
import { NS, registerLocale } from "./locale";
import {
  ApprovalActionsBlockModel,
  ApprovalTimelineBlockModel,
  ApprovalStatusColumnModel,
  ApproveSelectedActionModel,
  RejectSelectedActionModel,
  SubmitForApprovalActionModel,
} from "./models";
import { ProcessesPage } from "./settings/ProcessesPage";

/** Plugin for NocoBase's main application, which hosts the flow-engine pages. */
export default class MhdApprovalsClient extends Plugin {
  override async load() {
    registerLocale(this.app.i18n);
    const api = new ApprovalsApi(this.app.apiClient);
    this.app.flowEngine.registerModels({
      ApprovalActionsBlockModel,
      ApprovalTimelineBlockModel,
      ApprovalStatusColumnModel,
      ApproveSelectedActionModel,
      RejectSelectedActionModel,
      SubmitForApprovalActionModel,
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
