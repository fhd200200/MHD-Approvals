import { Plugin } from "@nocobase/client-v2";
import { SettingsPage, SpikeBlockModel, SpikeSelectedActionModel } from "../client/models";

/** Plugin for the standalone client-v2 application. */
export default class MhdApprovalsClientV2 extends Plugin {
  override async load() {
    this.flowEngine.registerModels({ SpikeBlockModel, SpikeSelectedActionModel });
    this.pluginSettingsManager.addMenuItem({
      key: "mhd-approvals",
      title: "MHD Approvals",
      icon: "AuditOutlined",
      aclSnippet: "pm.mhd-approvals.configure",
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: "mhd-approvals",
      key: "index",
      title: "Processes",
      aclSnippet: "pm.mhd-approvals.configure",
      Component: SettingsPage,
    });
  }
}
