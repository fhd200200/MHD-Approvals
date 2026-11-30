import { ActionModel, ActionSceneEnum, BlockModel } from "@nocobase/client-v2";
import { tExpr, type MultiRecordResource } from "@nocobase/flow-engine";
import React from "react";

// Spike: checks the client-v2 APIs the plugin relies on. Replaced by the real models.

export class SpikeBlockModel extends BlockModel {
  override renderComponent() {
    const args = (this.context.view?.inputArgs ?? {}) as Record<string, unknown>;
    return (
      <div data-testid="mhd-spike-block">
        spike-block {String(args.collectionName ?? "")}:{String(args.filterByTk ?? "")}
      </div>
    );
  }
}
SpikeBlockModel.define({ label: tExpr("MHD spike block") });

export class SpikeSelectedActionModel extends ActionModel {
  static scene = ActionSceneEnum.collection;
  override defaultProps = { title: "MHD spike selected" };
}
SpikeSelectedActionModel.define({ label: tExpr("MHD spike selected") });
SpikeSelectedActionModel.registerFlow({
  key: "spike",
  on: "click",
  steps: {
    run: {
      async handler(ctx) {
        const resource = ctx.blockModel?.resource as MultiRecordResource | undefined;
        const rows = resource?.getSelectedRows() ?? [];
        (window as unknown as { __mhdSpike?: unknown }).__mhdSpike = {
          collection: ctx.blockModel?.collection?.name,
          keys: rows.map((r: Record<string, unknown>) => r.id),
        };
        ctx.message.info(`selected ${rows.length}`);
      },
    },
  },
});

export const SettingsPage = () => <div data-testid="mhd-spike-settings">spike-settings</div>;
