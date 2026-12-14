import { Plugin } from "@nocobase/client-v2";
import React from "react";
import { ApprovalsApi } from "../client/api";
import { Direction } from "../client/Direction";
import { NS, registerLocale } from "../client/locale";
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
} from "../client/models";
import { REQUEST_ROUTE } from "../client/requests/paths";
import { RequestPage } from "../client/requests/RequestPage";
import { ProcessesPage } from "../client/settings/ProcessesPage";

/** Plugin for the standalone client-v2 application. */
export default class MhdApprovalsClientV2 extends Plugin {
  override async load() {
    registerLocale(this.app.i18n);
    const api = new ApprovalsApi(this.app.apiClient);
    this.flowEngine.registerModels({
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
    // Request page; server notifications link here.
    this.router.add("admin.mhd-approvals-request", {
      path: REQUEST_ROUTE,
      Component: () => (
        <Direction>
          <RequestPage api={api} />
        </Direction>
      ),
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
