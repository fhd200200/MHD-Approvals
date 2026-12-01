import type { Transaction } from "@nocobase/database";
import { APPROVAL_EVENTS, type ApprovalEventType } from "./effects";
import { ApprovalError } from "./engine";
import type { DeliveryResult, OutboxHandler } from "./outbox";
import type { ApprovalService } from "./service";

type Data = Record<string, unknown>;

/** Workflow trigger type: "Approval event". */
export const TRIGGER_TYPE = "mhd-approval-event";
/** Workflow node type: "Submit for approval". */
export const INSTRUCTION_TYPE = "mhd-approval-submit";

/** Job statuses of the workflow engine (see @nocobase/plugin-workflow JOB_STATUS). */
const JOB_RESOLVED = 1;
const JOB_FAILED = -1;

/** The parts of a workflow row this integration reads. */
interface WorkflowRow {
  id: number;
  type: string;
  enabled?: boolean;
  config?: { processIds?: Array<string | number>; events?: string[] } | null;
}

/** The parts of @nocobase/plugin-workflow this integration uses (it is optional). */
export interface WorkflowPlugin {
  enabledCache: Map<number, WorkflowRow>;
  registerTrigger(type: string, trigger: object): void;
  registerInstruction(type: string, instruction: object): void;
  trigger(workflow: WorkflowRow, context: object, options?: Data): unknown;
  useDataSourceTransaction(name: string, transaction?: Transaction | null): Transaction | undefined;
  db: { getRepository(name: string): { count(options: Data): Promise<number> } };
}

interface Processor {
  transaction?: Transaction;
  getParsedValue(value: unknown, nodeId: number): unknown;
}

/** Workflow ids listening to an event of a process. */
export function workflowTargets(
  plugin: () => WorkflowPlugin | null,
): (processId: number, event: ApprovalEventType) => number[] {
  return (processId, event) => {
    const workflows = plugin()?.enabledCache;
    if (!workflows) return [];
    const ids: number[] = [];
    for (const workflow of workflows.values()) {
      if (workflow.type !== TRIGGER_TYPE) continue;
      const { processIds = [], events = [] } = workflow.config ?? {};
      if (processIds.length > 0 && !processIds.map(Number).includes(processId)) continue;
      if (events.length > 0 && !events.includes(event)) continue;
      ids.push(Number(workflow.id));
    }
    return ids;
  };
}

const CONFIRM_WAIT_MS = 5_000;
const CONFIRM_POLL_MS = 100;

/** Event key of an outbox row: the workflow engine stores it on the execution. */
const eventKey = (outboxId: number) => `mhd-approvals:${outboxId}`;

/**
 * Starts the workflow for an outbox row. The workflow engine saves executions in the
 * background; the row is done once an execution with its event key exists. Delivery
 * is at least once: if the execution is not saved in time, a retry triggers it again.
 */
export function workflowHandler(plugin: () => WorkflowPlugin | null): OutboxHandler {
  return async (entry): Promise<DeliveryResult> => {
    const workflows = plugin();
    if (!workflows) {
      return { status: "failed", reason: "The workflow plugin is not enabled." };
    }
    const key = eventKey(entry.id);
    const executions = await workflows.db.getRepository("executions").count({
      filter: { eventKey: key },
    });
    if (executions > 0) return { status: "done" };

    const workflowId = Number(entry.payload.workflowId);
    const workflow = workflows.enabledCache.get(workflowId);
    if (!workflow) {
      // Disabled or deleted since the event: nothing to run.
      return { status: "done" };
    }
    await workflows.trigger(workflow, entry.payload.context as object, { eventKey: key });
    // Asynchronous workflows save the execution in the background: wait for it briefly,
    // so a retry (which could start a second execution) is only needed if it was lost.
    for (let waited = 0; waited <= CONFIRM_WAIT_MS; waited += CONFIRM_POLL_MS) {
      const started = await workflows.db.getRepository("executions").count({
        filter: { eventKey: key },
      });
      if (started > 0) return { status: "done" };
      await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS));
    }
    return { status: "retry", reason: "The workflow execution was not saved." };
  };
}

/** "Approval event" trigger: workflows run after approval events are committed. */
export class ApprovalEventTrigger {
  constructor(readonly workflow: WorkflowPlugin) {}
  // Events are pushed by the outbox; there is nothing to subscribe to per workflow.
  on(): void {}
  off(): void {}
  validateEvent(): boolean {
    return true;
  }
  validateConfig(config: Data): Record<string, string> | null {
    const errors: Record<string, string> = {};
    const { processIds, events } = config ?? {};
    if (processIds !== undefined && !Array.isArray(processIds)) {
      errors.processIds = "processIds must be a list";
    }
    if (
      events !== undefined &&
      (!Array.isArray(events) ||
        events.some((e) => !(APPROVAL_EVENTS as readonly string[]).includes(e as string)))
    ) {
      errors.events = `events must be a list of: ${APPROVAL_EVENTS.join(", ")}`;
    }
    return Object.keys(errors).length ? errors : null;
  }
}

/**
 * "Submit for approval" node. Config (variables allowed): `processId`, `sourceKey`,
 * `initiatorId`, `comment`. The result is `{ id, status, version }`; on an approval
 * error the job fails with `{ code, message }` as its result.
 */
export class SubmitForApprovalInstruction {
  constructor(
    readonly workflow: WorkflowPlugin,
    private readonly service: () => ApprovalService,
  ) {}

  /**
   * Called when the node is saved, including when it is first added (with an empty
   * config): only a value that is present is checked. Missing values fail the job at run time.
   */
  validateConfig(config: Data): Record<string, string> | null {
    const errors: Record<string, string> = {};
    const processId = config?.processId;
    if (
      processId !== undefined &&
      processId !== null &&
      processId !== "" &&
      !(typeof processId === "string" && processId.includes("{{")) &&
      !(Number.isSafeInteger(Number(processId)) && Number(processId) > 0)
    ) {
      errors.processId = "processId must be a process id";
    }
    return Object.keys(errors).length ? errors : null;
  }

  async run(node: { id: number; config: Data }, _input: unknown, processor: Processor) {
    const values = processor.getParsedValue(node.config, node.id) as Data;
    const processId = Number(values.processId);
    const sourceKey = values.sourceKey;
    const initiatorId = values.initiatorId;
    const comment = values.comment;
    try {
      if (!Number.isSafeInteger(processId) || processId <= 0) {
        throw new ApprovalError("INVALID_INPUT", "processId must be a process id.");
      }
      if (typeof sourceKey !== "string" && typeof sourceKey !== "number") {
        throw new ApprovalError("INVALID_INPUT", "sourceKey must be a record key.");
      }
      if (typeof initiatorId !== "string" && typeof initiatorId !== "number") {
        throw new ApprovalError("INVALID_INPUT", "initiatorId must be a user id.");
      }
      if (comment !== undefined && comment !== null && typeof comment !== "string") {
        throw new ApprovalError("INVALID_INPUT", "comment must be text.");
      }
      const transaction = this.workflow.useDataSourceTransaction("main", processor.transaction);
      const result = await this.service().submitAsSystem(
        String(initiatorId),
        { processId, sourceKey, ...(comment ? { comment: comment.slice(0, 2000) } : {}) },
        transaction,
      );
      return { status: JOB_RESOLVED, result };
    } catch (error) {
      if (error instanceof ApprovalError) {
        return { status: JOB_FAILED, result: { code: error.code, message: error.message } };
      }
      throw error;
    }
  }
}
