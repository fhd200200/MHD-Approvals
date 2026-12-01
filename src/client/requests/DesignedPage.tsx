import { FlowPage } from "@nocobase/client-v2";
import { observer, useFlowEngine, type FlowModel } from "@nocobase/flow-engine";
import { Alert, Button, message } from "antd";
import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NS } from "../locale";
import { createDefaultPage, firstTabGrid } from "./defaultPage";

/** Flow model under which a process's request page is stored (one per process). */
export const pageHostUid = (processId: number) => `mhd-approvals-process-${processId}-page`;

export interface PageRecord {
  processId: number;
  requestId: number;
  dataSourceKey?: string;
  collectionName: string;
  sourceKey: string | number;
  /** The line items association (process mode "items"), for the default page. */
  itemsField?: string | null;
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
  const [page, setPage] = useState<FlowModel | null>(null);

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
              setPage(model);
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
      setPage(null);
      view?.destroy?.();
    };
  }, [engine, designing, processId, requestId, dataSourceKey, collectionName, sourceKey]);

  return (
    <>
      {designing && page && (
        <DefaultPageOffer
          page={page}
          dataSourceKey={dataSourceKey}
          collectionName={collectionName}
          itemsField={record.itemsField ?? null}
        />
      )}
      <div ref={target} data-testid="mhd-designed-page" style={{ position: "relative" }} />
    </>
  );
});

/** Waits for NocoBase to load the page's first tab grid (it is loaded after the page). */
function useFirstTabGrid(page: FlowModel): FlowModel | undefined {
  const [grid, setGrid] = useState(() => firstTabGrid(page));
  useEffect(() => {
    if (grid) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      const found = firstTabGrid(page);
      if (found || ++tries > 60) {
        window.clearInterval(timer);
        if (found) setGrid(found);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [page, grid]);
  return grid;
}

/**
 * In the UI editor, on a page without blocks: offers to create the default page
 * (approval actions, the record's details, its line items, the timeline).
 */
const DefaultPageOffer = observer(function DefaultPageOffer({
  page,
  dataSourceKey,
  collectionName,
  itemsField,
}: {
  page: FlowModel;
  dataSourceKey: string;
  collectionName: string;
  itemsField: string | null;
}) {
  const { t } = useTranslation(NS);
  const grid = useFirstTabGrid(page);
  const [busy, setBusy] = useState(false);
  const blocks = (grid?.subModels?.items as FlowModel[] | undefined)?.length ?? 0;
  if (!grid || blocks > 0) return null;
  const create = async () => {
    setBusy(true);
    try {
      await createDefaultPage({ grid, dataSourceKey, collectionName, itemsField });
      void message.success(t("The default page was created. Change it as you like."));
    } catch (error) {
      console.error("MHD Approvals: could not create the default page.", error);
      void message.error(t("The default page could not be created."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Alert
      type="info"
      showIcon
      style={{ marginBottom: 16 }}
      data-testid="mhd-default-page-offer"
      message={t("This page has no blocks yet.")}
      description={t(
        "Start from the default page: the approval actions, the record's details, its line items and the timeline. You can then change it in the UI editor.",
      )}
      action={
        <Button type="primary" loading={busy} onClick={() => void create()}>
          {t("Create the default page")}
        </Button>
      }
    />
  );
});
