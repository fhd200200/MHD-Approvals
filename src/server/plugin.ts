import type { Context, Next } from "@nocobase/actions";
import { Plugin } from "@nocobase/server";
import { actorOf, type Actor } from "./access";
import { ApprovalError } from "./engine";
import { Effects } from "./effects";
import { LockGuards } from "./guards";
import { notificationHandler, type NotificationSender } from "./notifications";
import { Outbox } from "./outbox";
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
  cancelInput,
  amendInput,
  discardAmendmentInput,
  amendmentDiffInput,
} from "./validation";
import {
  ApprovalEventTrigger,
  INSTRUCTION_TYPE,
  SubmitForApprovalInstruction,
  TRIGGER_TYPE,
  workflowHandler,
  workflowTargets,
  type WorkflowPlugin,
} from "./workflow";

/** Actions any signed-in user may call; each one checks its own rules. */
const PARTICIPANT_ACTIONS = [
  "submit",
  "decide",
  "return",
  "withdraw",
  "cancel",
  "requestAmendment",
  "discardAmendment",
  "amendmentDiff",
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
  "backfillStatus",
  "lockApproved",
  "metadata",
];

export default class MhdApprovalsServer extends Plugin {
  service!: ApprovalService;
  guards!: LockGuards;
  outbox!: Outbox;

  override async beforeLoad() {
    for (const options of COLLECTIONS) this.db.collection(options);
  }

  override async load() {
    this.service = new ApprovalService(this.db);
    this.service.store.status.logger = this.log;
    this.guards = new LockGuards(
      this.db,
      this.service.store,
      (transaction) => this.service.boundCollections(transaction),
      (transaction) => this.service.statusFields(transaction),
      (transaction) => this.service.lockRules(transaction),
    );

    // Side effects: written with each state change, delivered after commit.
    this.outbox = new Outbox(this.db, this.log);
    const effects = new Effects(this.outbox);
    effects.workflowTargets = workflowTargets(() => this.workflowPlugin());
    this.service.effects = effects;
    this.outbox.handle(
      "notify",
      notificationHandler(
        () => this.optionalPlugin<NotificationSender>("notification-manager"),
        () => this.app.i18n?.language,
      ),
    );
    this.outbox.handle(
      "workflow",
      workflowHandler(() => this.workflowPlugin()),
    );
    const workflow = this.workflowPlugin();
    if (workflow) {
      workflow.registerTrigger(TRIGGER_TYPE, new ApprovalEventTrigger(workflow));
      workflow.registerInstruction(
        INSTRUCTION_TYPE,
        new SubmitForApprovalInstruction(workflow, () => this.service),
      );
    }

    // A submission's collections are guarded at once, on every node (a process created
    // on another node may not have reached this node's cached list yet).
    this.service.onLocking = async (collections) => {
      if (this.guards.markBound(collections)) {
        await this.sendSyncMessage({ type: "locking", collections });
      }
    };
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
        cancel: run((a, v) => s.cancel(a, parse(cancelInput, v))),
        requestAmendment: run((a, v) => s.requestAmendment(a, parse(amendInput, v))),
        discardAmendment: run((a, v) => s.discardAmendment(a, parse(discardAmendmentInput, v))),
        amendmentDiff: run((a, v) => s.amendmentDiff(a, parse(amendmentDiffInput, v).requestId)),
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
        backfillStatus: run((a, v) => s.backfillStatus(a, parse(idInput, v).id)),
        lockApproved: run((a, v) => s.lockApproved(a, parse(idInput, v).id)),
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
    this.app.acl.registerSnippet({
      name: "pm.mhd-approvals.cancel",
      actions: [`${RESOURCE}:cancelApproved`],
    });
    this.app.acl.registerSnippet({
      name: "pm.mhd-approvals.amend",
      actions: [`${RESOURCE}:amendApproved`],
    });

    this.app.on("afterStart", () => {
      this.guards.start();
      this.outbox.start();
    });
    this.app.on("beforeStop", async () => {
      this.guards.stop();
      await this.outbox.stop();
    });
  }

  /** An installed and enabled plugin, or null. */
  private optionalPlugin<T>(name: string): T | null {
    try {
      const plugin = this.app.pm.get(name) as unknown as { enabled?: boolean } | undefined;
      return plugin && plugin.enabled !== false ? (plugin as T) : null;
    } catch {
      return null;
    }
  }

  private workflowPlugin(): WorkflowPlugin | null {
    return this.optionalPlugin<WorkflowPlugin>("workflow");
  }

  override async handleSyncMessage(message: { type?: string; collections?: unknown }) {
    if (message?.type === "processesChanged") this.guards?.invalidate();
    if (message?.type === "locking" && Array.isArray(message.collections)) {
      this.guards?.markBound(message.collections.filter((c): c is string => typeof c === "string"));
    }
  }

  override async afterEnable() {
    if (this.app.started) {
      this.guards.start();
      this.outbox.start();
    }
  }

  override async afterDisable() {
    this.guards.stop();
    await this.outbox.stop();
  }
}
