import type { Model, Transaction } from "@nocobase/database";
import type { EngineEvent, UserId } from "./engine";
import type { Outbox, OutboxEntry } from "./outbox";
import type { TaskChanges } from "./store";

type Data = Record<string, unknown>;

/** Events a workflow can listen to. */
export const APPROVAL_EVENTS = [
  "submitted",
  "resubmitted",
  "decided",
  "advanced",
  "returned",
  "withdrawn",
  "completed",
  "cancelled",
  "amendment_started",
  "amendment_restored",
] as const;
export type ApprovalEventType = (typeof APPROVAL_EVENTS)[number];

export interface ApprovalEvent {
  type: ApprovalEventType;
  data?: Data;
}

/** Request fields given to workflows. The record itself is not copied: workflows query it. */
export interface RequestInfo {
  id: number;
  /** The request number, when the process gives numbers. */
  number: string | null;
  processId: number;
  processTitle: string;
  mode: string;
  sourceCollection: string;
  sourceKey: string;
  title: string;
  initiatorId: string;
  status: string;
  currentStep: number;
  version: number;
  previousRequestId: number | null;
  notificationChannel: string | null;
}

export function requestInfo(request: Model): RequestInfo {
  const previous = request.get("previousRequestId");
  return {
    id: Number(request.get("id")),
    number: (request.get("number") as string | null) ?? null,
    processId: Number(request.get("processId")),
    processTitle: request.get("processTitle") as string,
    mode: request.get("mode") as string,
    sourceCollection: request.get("sourceCollection") as string,
    sourceKey: request.get("sourceKey") as string,
    title: request.get("title") as string,
    initiatorId: request.get("initiatorId") as string,
    status: request.get("status") as string,
    currentStep: request.get("currentStep") as number,
    version: request.get("version") as number,
    previousRequestId: previous === null || previous === undefined ? null : Number(previous),
    notificationChannel: (request.get("notificationChannel") as string | null) ?? null,
  };
}

/** Engine events as approval events (the shape workflows receive). */
export function fromEngine(events: EngineEvent[]): ApprovalEvent[] {
  return events.map((event): ApprovalEvent => {
    switch (event.type) {
      case "decided":
        return {
          type: "decided",
          data: {
            stepIndex: event.stepIndex,
            decision: event.decision,
            itemKeys: event.itemIds,
          },
        };
      case "advanced":
        return { type: "advanced", data: { fromStep: event.fromStep, toStep: event.toStep } };
      case "completed":
        return { type: "completed", data: { status: event.status } };
      case "returned":
        return { type: "returned", data: { stepIndex: event.stepIndex } };
      case "withdrawn":
        return { type: "withdrawn" };
      case "cancelled":
        return { type: "cancelled", data: { previousStatus: event.previousStatus } };
    }
  });
}

/** Notification kinds; the message text is built at delivery time. */
export type NoticeType = "task_assigned" | "completed" | "returned" | "withdrawn" | "cancelled";

export interface NoticePayload extends Data {
  channel: string;
  userIds: string[];
  notice: NoticeType;
  requestId: number;
  /** The request number, when the process gives numbers. */
  number?: string | null;
  processTitle: string;
  status?: string;
  comment?: string | null;
  /** A rejected amendment: the record was set back to its approved version. */
  restored?: boolean;
}

export interface EmitInput {
  request: Model;
  events: ApprovalEvent[];
  actorId: UserId;
  comment?: string | null;
  changes: TaskChanges;
  /** Reviewers who decided on the request (told when an approved request is cancelled). */
  deciders?: string[];
}

/** Enabled workflows listening to an event of a process (empty without the workflow plugin). */
export type WorkflowTargets = (processId: number, event: ApprovalEventType) => number[];

/**
 * Turns a committed-to-be state change into outbox rows, in the same transaction:
 * notifications to the people who must act or who are affected, and one row per
 * listening workflow and event.
 */
export class Effects {
  workflowTargets: WorkflowTargets = () => [];

  constructor(private readonly outbox: Outbox) {}

  async emit(input: EmitInput, transaction: Transaction): Promise<void> {
    const info = requestInfo(input.request);
    const entries: OutboxEntry[] = [
      ...this.notices(info, input),
      ...this.workflowEvents(info, input),
    ];
    await this.outbox.add(entries, transaction);
  }

  private notices(info: RequestInfo, input: EmitInput): OutboxEntry[] {
    const channel = info.notificationChannel;
    if (!channel) return [];
    const others = (ids: string[]) => [...new Set(ids)].filter((id) => id !== input.actorId);
    const notice = (
      notice: NoticeType,
      userIds: string[],
      extra: Partial<NoticePayload> = {},
      options: { includeActor?: boolean } = {},
    ) => {
      const recipients = options.includeActor ? [...new Set(userIds)] : others(userIds);
      if (recipients.length === 0) return [];
      const payload: NoticePayload = {
        channel,
        userIds: recipients,
        notice,
        requestId: info.id,
        number: info.number,
        processTitle: info.processTitle,
        ...extra,
      };
      return [{ requestId: info.id, kind: "notify" as const, event: notice, payload }];
    };

    const entries: OutboxEntry[] = [];
    // A new task is always announced, also to a reviewer who caused it (an initiator who
    // reviews their own request, or a reviewer of the next step too): it waits for them.
    entries.push(...notice("task_assigned", input.changes.assigned, {}, { includeActor: true }));
    for (const event of input.events) {
      if (event.type === "completed") {
        entries.push(
          ...notice("completed", [info.initiatorId], {
            status: String(event.data?.status),
            comment: input.comment ?? null,
            ...(event.data?.restored === true ? { restored: true } : {}),
          }),
        );
      } else if (event.type === "returned") {
        entries.push(...notice("returned", [info.initiatorId], { comment: input.comment ?? null }));
      } else if (event.type === "withdrawn") {
        entries.push(...notice("withdrawn", input.changes.cancelled));
      } else if (event.type === "cancelled") {
        entries.push(
          ...notice("cancelled", [info.initiatorId, ...(input.deciders ?? [])], {
            comment: input.comment ?? null,
          }),
        );
      }
    }
    return entries;
  }

  private workflowEvents(info: RequestInfo, input: EmitInput): OutboxEntry[] {
    const entries: OutboxEntry[] = [];
    for (const event of input.events) {
      for (const workflowId of this.workflowTargets(info.processId, event.type)) {
        entries.push({
          requestId: info.id,
          kind: "workflow",
          event: event.type,
          payload: {
            workflowId,
            context: {
              event: event.type,
              data: event.data ?? {},
              actorId: input.actorId,
              comment: input.comment ?? null,
              request: info,
            },
          },
        });
      }
    }
    return entries;
  }
}
