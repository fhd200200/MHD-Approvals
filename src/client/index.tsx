import { Plugin } from "@nocobase/client";
import { SettingsPage, SpikeBlockModel, SpikeSelectedActionModel } from "./models";

/** Plugin for NocoBase's main (v1) application, which hosts the flow-engine pages. */
export default class MhdApprovalsClient extends Plugin {
  override async load() {
    this.app.flowEngine.registerModels({ SpikeBlockModel, SpikeSelectedActionModel });
    this.app.pluginSettingsManager.add("mhd-approvals", {
      title: "MHD Approvals",
      icon: "AuditOutlined",
      aclSnippet: "pm.mhd-approvals.configure",
      Component: SettingsPage,
    });
  }
}
