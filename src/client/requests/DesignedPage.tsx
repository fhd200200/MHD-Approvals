import { FlowPage } from "@nocobase/client-v2";
import { observer, useFlowEngine, type FlowModel } from "@nocobase/flow-engine";
import React, { useEffect, useRef } from "react";

/** Flow model under which a process's request page is stored (one per process). */
export const pageHostUid = (processId: number) => `mhd-approvals-process-${processId}-page`;

export interface PageRecord {
  processId: number;
  requestId: number;
  dataSourceKey?: string;
  collectionName: string;
  sourceKey: string | number;
}

type Viewer = {
  embed(options: Record<string, unknown>): { destroy?: (result?: unknown) => void } | undefined;
};

/** Saves the (empty) host model once, if it is not saved yet. */
async function ensureHost(engine: ReturnType<typeof useFlowEngine>, uid: string) {
  await engine.loadOrCreateModel({ uid, use: "FlowModel" });
}

/**
 * A NocoBase page designed by the user for one process, shown for the request's record.
 *
 * It is opened the way NocoBase opens a record's popup (`openView`): an embedded view
 * whose `inputArgs` name the record, so "Current record" blocks (Details, sub-tables…)
 * and the approval blocks work in it, and the UI editor can add, move and configure
 * blocks. The page is a `ChildPageModel` saved under `pageHostUid(processId)`.
 *
 * The view is reopened when the UI editor is turned on or off: NocoBase saves a page
 * and its tabs only when they are loaded with the editor on, so blocks added after
 * turning it on would otherwise be saved without the page that holds them. The view's
 * back arrow goes back.
 */
export const DesignedPage = observer(function DesignedPage({
  record,
  onBack,
}: {
  record: PageRecord;
  onBack: () => void;
}) {
  const engine = useFlowEngine();
  const target = useRef<HTMLDivElement>(null);
  const backRef = useRef(onBack);
  backRef.current = onBack;
  const { processId, requestId, dataSourceKey = "main", collectionName, sourceKey } = record;
  const designing = !!(engine.context as { flowSettingsEnabled?: boolean }).flowSettingsEnabled;

  useEffect(() => {
    const element = target.current;
    const ctx = engine.context as unknown as {
      viewer: Viewer;
      themeToken?: { colorBgLayout?: string };
    };
    if (!element || !ctx.viewer) return;
    let unmounting = false;
    let view: { destroy?: (result?: unknown) => void } | undefined;
    const openView = () => {
      if (unmounting) return;
      view = ctx.viewer.embed({
        target: element,
        // The back arrow closes the view: go back, unless this component is unmounting.
        onClose: () => {
          if (!unmounting) backRef.current();
        },
        inheritContext: false,
        inputArgs: {
          dataSourceKey,
          collectionName,
          filterByTk: sourceKey,
          mhdRequestId: requestId,
        },
        content: (currentView: unknown) => (
          <FlowPage
            parentId={pageHostUid(processId)}
            pageModelClass="ChildPageModel"
            onModelLoaded={(_uid: string, model: FlowModel) => {
              model.context.defineProperty("currentView", { get: () => currentView });
              model.context.defineProperty("view", { get: () => currentView });
              model.context.defineProperty("closable", { get: () => false });
              model.context.defineProperty("flowSettingsEnabled", {
                get: () => engine.context.flowSettingsEnabled,
                cache: false,
              });
              model.invalidateFlowCache("beforeRender", true);
            }}
          />
        ),
        styles: {
          content: { padding: 0, backgroundColor: ctx.themeToken?.colorBgLayout },
          body: { padding: 0 },
        },
      });
    };
    // NocoBase finds the saved page through its parent, so the parent (the host) must be
    // saved too. Only the UI editor saves models: create it then, before the page.
    if (designing) {
      ensureHost(engine, pageHostUid(processId)).then(openView, (error) => {
        console.error("MHD Approvals: could not save the request page.", error);
        openView();
      });
    } else {
      openView();
    }
    return () => {
      unmounting = true;
      view?.destroy?.();
    };
  }, [engine, designing, processId, requestId, dataSourceKey, collectionName, sourceKey]);

  return <div ref={target} data-testid="mhd-designed-page" style={{ position: "relative" }} />;
});
