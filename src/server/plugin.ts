import type { Context, Next } from "@nocobase/actions";
import { Plugin } from "@nocobase/server";
import { actorOf, type Actor } from "./access";
import { ApprovalError } from "./engine";
import { LockGuards } from "./guards";
import { COLLECTIONS, INTERNAL_PREFIX, RESOURCE } from "./schema";
import { ApprovalService } from "./service";
import {
  decideInput,
  eligibilityInput,
  getInput,
  idInput,
  listInput,
  parse,
  saveProcessInput,
  setEnabledInput,
  statusesInput,
  submitInput,
  transitionInput,
} from "./validation";

/** Actions any signed-in user may call; each one checks its own rules. */
const PARTICIPANT_ACTIONS = [
  "submit",
  "decide",
  "return",
  "withdraw",
  "get",
  "list",
  "eligibility",
  "statuses",
];

/** Process administration, granted through the `pm.mhd-approvals.configure` snippet. */
const CONFIGURE_ACTIONS = [
  "listProcesses",
  "getProcess",
  "saveProcess",
  "setProcessEnabled",
  "deleteProcess",
  "metadata",
];

export default class MhdApprovalsServer extends Plugin {
  service!: ApprovalService;
  guards!: LockGuards;

  override async beforeLoad() {
    for (const options of COLLECTIONS) this.db.collection(options);
  }

  override async load() {
    this.service = new ApprovalService(this.db);
    this.guards = new LockGuards(this.db, this.service.store, () =>
      this.service.boundCollections(),
    );
    this.service.onProcessesChanged = async () => {
      this.guards.invalidate();
      // Other nodes of a cluster drop their cached list too.
      await this.sendSyncMessage({ type: "processesChanged" });
    };

    // Internal storage is never reachable through generic collection resources.
    const blockInternal = async (ctx: Context, next: Next) => {
      const name = ctx.action?.resourceName ?? "";
      if (name.startsWith(INTERNAL_PREFIX) && name !== RESOURCE) {
        ctx.throw(403, "Approval data is only available through the approval actions.");
      }
      await next();
    };
    this.app.resourceManager.use(blockInternal as never, {
      tag: "mhd-approvals-guard",
      before: "acl",
    });

    const run =
      (fn: (actor: Actor, values: unknown) => Promise<unknown>) =>
      async (ctx: Context, next: Next) => {
        try {
          ctx.body = await fn(actorOf(ctx), ctx.action.params.values ?? {});
        } catch (error) {
          if (error instanceof ApprovalError) {
            ctx.throw(error.status, error.message, { code: error.code, details: error.details });
          }
          throw error;
        }
        await next();
      };
    const s = this.service;

    this.app.resourceManager.define({
      name: RESOURCE,
      actions: {
        submit: run((a, v) => s.submit(a, parse(submitInput, v))),
        decide: run((a, v) => s.decide(a, parse(decideInput, v))),
        return: run((a, v) => s.returnToInitiator(a, parse(transitionInput, v))),
        withdraw: run((a, v) => s.withdraw(a, parse(transitionInput, v))),
        get: run((a, v) => s.get(a, parse(getInput, v).requestId)),
        list: run((a, v) => s.list(a, parse(listInput, v))),
        eligibility: run((a, v) => s.eligibility(a, parse(eligibilityInput, v))),
        statuses: run((a, v) => s.statuses(a, parse(statusesInput, v))),
        listProcesses: run((a) => s.listProcesses(a)),
        getProcess: run((a, v) => s.getProcess(a, parse(idInput, v).id)),
        saveProcess: run((a, v) => {
          const input = parse(saveProcessInput, v);
          return s.saveProcess(a, input.id, input.values);
        }),
        setProcessEnabled: run((a, v) => {
          const input = parse(setEnabledInput, v);
          return s.setProcessEnabled(a, input.id, input.enabled);
        }),
        deleteProcess: run((a, v) => s.deleteProcess(a, parse(idInput, v).id)),
        metadata: run((a) => s.metadata(a)),
      },
    });

    this.app.acl.allow(RESOURCE, PARTICIPANT_ACTIONS, "loggedIn");
    this.app.acl.registerSnippet({
      name: "pm.mhd-approvals.configure",
      actions: [...CONFIGURE_ACTIONS, "configure"].map((a) => `${RESOURCE}:${a}`),
    });
    this.app.acl.registerSnippet({
      name: "pm.mhd-approvals.listAll",
      actions: [`${RESOURCE}:listAll`],
    });

    this.app.on("afterStart", () => this.guards.start());
    this.app.on("beforeStop", () => this.guards.stop());
  }

  override async handleSyncMessage(message: { type?: string }) {
    if (message?.type === "processesChanged") this.guards?.invalidate();
  }

  override async afterEnable() {
    if (this.app.started) await this.guards.start();
  }

  override async afterDisable() {
    this.guards.stop();
  }
}
