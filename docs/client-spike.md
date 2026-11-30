# Client spike: NocoBase 2.2.53

Checked on a local NocoBase 2.2.53 (`create-nocobase-app`, PostgreSQL 16) with Playwright, before writing the client. Each point below was observed in the browser, not inferred from the source.

## Where the plugin's interface runs

- Users work in the **main application** (`/admin`, package `@nocobase/client`). "Modern page (v2)" menu items are flow-engine pages rendered inside it.
- The standalone modern client (`/v/`) is not built into the 2.2.53 release (`@nocobase/app/dist/client/v` does not exist), so it is not where users are.
- The main application re-exports the flow models from `@nocobase/client-v2` (`BlockModel`, `ActionModel`, `ActionSceneEnum`…), so a plugin for it uses the same classes as a client-v2 plugin.

**Consequence:** the plugin ships `dist/client/index.js`, a `@nocobase/client` plugin that registers its models with `this.app.flowEngine.registerModels(...)`. It also ships `dist/client-v2/index.js` for the standalone client, built from the same models.

## Loading

- The server lists every enabled plugin for the main application with the URL `dist/client/index.js`, whether or not the file exists (`pm:listEnabled`). **A plugin without that file breaks the whole application** ("App error: Script error for …").
- `pm:listEnabledV2` lists `dist/client-v2/index.js` only when the package has `client-v2.js` and the file exists.
- Both are loaded by RequireJS. An anonymous AMD module, `define([deps], factory)`, works. The shared libraries (React, antd, `@nocobase/client`, `@nocobase/client-v2`, `@nocobase/flow-engine`…) are external; `scripts/build.mjs` builds with esbuild and wraps the CommonJS output.

## What works (observed)

| Need                                       | Result                                                                                                                                                                                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings page                              | `app.pluginSettingsManager.add("mhd-approvals", { aclSnippet: "pm.mhd-approvals.configure", Component })` renders at `/admin/settings/mhd-approvals`.                                                                                         |
| A block of our own                         | A `BlockModel` subclass with `define({ label })`, registered with `registerModels`, is listed under **Add block → Other blocks**, renders, and stays after reload (the page saves it).                                                        |
| A table action that uses the selected rows | An `ActionModel` subclass with `static scene = ActionSceneEnum.collection` is listed in the table's **Actions** menu. In its click flow, `ctx.blockModel.resource.getSelectedRows()` returned the two selected rows (`keys: [1, 3]`).         |
| Knowing the record inside a popup          | In a record's **View** popup (URL `…/view/<uid>/filterbytk/1`), our block reads `ctx.view.inputArgs` → `{ collectionName: "orders", filterByTk: 1 }`. The review blocks can therefore find the request from the record, with no extra wiring. |

## Not checked yet

- Record-level actions (`ActionSceneEnum.record`) for "Submit for approval" on a row or a Details block. The Table's row **Actions** column lists the record actions, so this follows the same path as the collection action above.
- Translations (`tExpr`) with Arabic, and right-to-left layout.
