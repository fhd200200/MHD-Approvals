import { Plugin } from "@nocobase/client-v2";
import React from "react";
import { ApprovalsApi } from "../client/api";
import { Direction } from "../client/Direction";
import { NS, registerLocale } from "../client/locale";
import {
  ApprovalActionsBlockModel,
  ApprovalTimelineBlockModel,
  ApprovalStatusColumnModel,
  ApproveSelectedActionModel,
  RejectSelectedActionModel,
  SubmitForApprovalActionModel,
} from "../client/models";
import { ProcessesPage } from "../client/settings/ProcessesPage";

/** Plugin for the standalone client-v2 application. */
export default class MhdApprovalsClientV2 extends Plugin {
  override async load() {
    registerLocale(this.app.i18n);
    const api = new ApprovalsApi(this.app.apiClient);
    this.flowEngine.registerModels({
      ApprovalActionsBlockModel,
      ApprovalTimelineBlockModel,
      ApprovalStatusColumnModel,
      ApproveSelectedActionModel,
      RejectSelectedActionModel,
      SubmitForApprovalActionModel,
    });
    this.pluginSettingsManager.addMenuItem({
      key: "mhd-approvals",
      title: this.app.i18n.t("MHD Approvals", { ns: NS }),
      icon: "AuditOutlined",
      aclSnippet: "pm.mhd-approvals.configure",
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: "mhd-approvals",
      key: "index",
      title: this.app.i18n.t("Approval processes", { ns: NS }),
      aclSnippet: "pm.mhd-approvals.configure",
      Component: () => (
        <Direction>
          <ProcessesPage api={api} />
        </Direction>
      ),
    });
  }
}
