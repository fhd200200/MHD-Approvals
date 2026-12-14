import { AuditOutlined } from "@ant-design/icons";
import { Alert, Form, Input, Select } from "antd";
import React, { useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import type { ApprovalsApi, ProcessRow } from "./api";
import { NS } from "./locale";

/**
 * The Workflow plugin's side of the approval integration: the "Approval event" trigger
 * and the "Submit for approval" node (server: src/server/workflow.ts). Both use the
 * workflow canvas's modern form (`FieldsetLoader`): plain antd `Form.Item`s named
 * `["config", key]`. Nothing is imported from the Workflow plugin, so this plugin still
 * loads when Workflow is disabled.
 */

/** Must match src/server/workflow.ts. */
export const TRIGGER_TYPE = "mhd-approval-event";
export const INSTRUCTION_TYPE = "mhd-approval-submit";

/** Must match APPROVAL_EVENTS in src/server/effects.ts. */
export const EVENT_LABELS: Record<string, string> = {
  submitted: "Submitted",
  resubmitted: "Resubmitted",
  decided: "Decision made",
  advanced: "Moved to the next step",
  returned: "Returned for changes",
  withdrawn: "Withdrawn",
  completed: "Completed (approved or rejected)",
  cancelled: "Approval cancelled",
  amendment_started: "Amendment requested",
  amendment_restored: "Amendment ended, record set back",
};

interface WorkflowClient {
  registerTrigger(type: string, trigger: object): void;
  registerInstruction(type: string, instruction: object): void;
}

interface PluginManager {
  get(name: string): unknown;
}

interface RequireJsHost {
  requirejs?: {
    requirejs?: (deps: string[], ok: (mod: unknown) => void, fail: (e: unknown) => void) => void;
  };
}

type VariableInputProps = {
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  variableOptions?: object;
};

/**
 * The Workflow plugin's variable picker, loaded from its module at run time (it is
 * already loaded when the canvas is open). Falls back to a text box that accepts
 * `{{…}}` variables typed by hand.
 */
function loadVariableInput(app: RequireJsHost): Promise<ComponentType<VariableInputProps>> {
  const fallback = (props: VariableInputProps) => (
    <Input
      value={props.value}
      placeholder={props.placeholder}
      onChange={(e) => props.onChange?.(e.target.value)}
    />
  );
  const load = app.requirejs?.requirejs;
  if (!load) return Promise.resolve(fallback);
  return new Promise((resolve) => {
    load(
      ["@nocobase/plugin-workflow/client"],
      (mod) => {
        const input = (mod as { WorkflowVariableInput?: ComponentType<VariableInputProps> })
          ?.WorkflowVariableInput;
        resolve(input ?? fallback);
      },
      () => resolve(fallback),
    );
  });
}

function useProcesses(api: ApprovalsApi) {
  const [state, setState] = useState<{ rows?: ProcessRow[]; error?: string }>({});
  useEffect(() => {
    let live = true;
    api.listProcesses().then(
      (rows) => live && setState({ rows }),
      (error: { message?: string }) => live && setState({ error: error?.message ?? "Error" }),
    );
    return () => {
      live = false;
    };
  }, [api]);
  return state;
}

function processOptions(rows: ProcessRow[] | undefined) {
  return (rows ?? []).map((p) => ({ value: p.id, label: p.title }));
}

function TriggerFieldset({ api }: { api: ApprovalsApi }) {
  const { t } = useTranslation(NS);
  const { rows, error } = useProcesses(api);
  return (
    <>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
      <Form.Item
        name={["config", "processIds"]}
        label={t("Approval processes")}
        extra={t("Leave empty to run for every process.")}
      >
        <Select
          mode="multiple"
          allowClear
          loading={!rows && !error}
          options={processOptions(rows)}
          placeholder={t("All processes")}
        />
      </Form.Item>
      <Form.Item
        name={["config", "events"]}
        label={t("Events")}
        extra={t("Leave empty to run on every event.")}
      >
        <Select
          mode="multiple"
          allowClear
          options={Object.entries(EVENT_LABELS).map(([value, label]) => ({
            value,
            label: t(label),
          }))}
          placeholder={t("All events")}
        />
      </Form.Item>
    </>
  );
}

function InstructionFieldset({
  api,
  VariableInput,
}: {
  api: ApprovalsApi;
  VariableInput: ComponentType<VariableInputProps>;
}) {
  const { t } = useTranslation(NS);
  const { rows, error } = useProcesses(api);
  return (
    <>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
      <Form.Item
        name={["config", "processId"]}
        label={t("Approval process")}
        rules={[{ required: true }]}
      >
        <Select
          showSearch
          optionFilterProp="label"
          loading={!rows && !error}
          options={processOptions(rows)}
        />
      </Form.Item>
      <Form.Item
        name={["config", "sourceKey"]}
        label={t("Record ID")}
        extra={t("The primary key of the record to submit, in the process's collection.")}
        rules={[{ required: true }]}
      >
        <VariableInput variableOptions={{ types: ["string", "number"] }} />
      </Form.Item>
      <Form.Item
        name={["config", "initiatorId"]}
        label={t("Submitted by (user ID)")}
        extra={t("Must be allowed to submit in this process.")}
        rules={[{ required: true }]}
      >
        <VariableInput variableOptions={{ types: ["string", "number"] }} />
      </Form.Item>
      <Form.Item
        name={["config", "comment"]}
        label={t("Comment")}
        extra={t("Text; variables can be inserted as {{…}}.")}
      >
        <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
      </Form.Item>
    </>
  );
}

/** Variables of the trigger context: `{{$context.<key>}}`. */
function triggerVariables(t: (s: string) => string) {
  const leaf = (key: string, label: string) => ({ key, value: key, label: t(label) });
  return [
    leaf("event", "Event"),
    leaf("actorId", "Actor ID"),
    leaf("comment", "Comment"),
    {
      key: "data",
      value: "data",
      label: t("Event data"),
      children: [
        leaf("status", "Final status"),
        leaf("stepIndex", "Step"),
        leaf("decision", "Decision"),
        leaf("fromStep", "From step"),
        leaf("toStep", "To step"),
        leaf("previousRequestId", "Previous request ID"),
        leaf("previousStatus", "Status before cancelling"),
      ],
    },
    {
      key: "request",
      value: "request",
      label: t("Request"),
      children: [
        leaf("id", "Request ID"),
        leaf("number", "Request number"),
        leaf("title", "Title"),
        leaf("status", "Status"),
        leaf("processId", "Process ID"),
        leaf("processTitle", "Approval process"),
        leaf("sourceCollection", "Collection"),
        leaf("sourceKey", "Record ID"),
        leaf("initiatorId", "Submitted by (user ID)"),
        leaf("currentStep", "Current step"),
        leaf("version", "Version"),
      ],
    },
  ];
}

/** Registers the trigger and the node, if the Workflow plugin is enabled. */
export function registerWorkflow(
  app: { pm: PluginManager; i18n: { t: (s: string, o?: object) => string } } & RequireJsHost,
  api: ApprovalsApi,
) {
  const workflow = app.pm.get("workflow") as WorkflowClient | undefined;
  if (!workflow?.registerTrigger || !workflow.registerInstruction) return;
  const t = (s: string) => app.i18n.t(s, { ns: NS });

  // The Workflow plugin instantiates what it is given (and only accepts a class for a
  // node): register classes.
  class ApprovalEventTrigger {
    title = t("Approval event");
    description = t(
      "Runs after an approval is submitted, decided, returned, withdrawn, completed or cancelled, or when an approved record is amended.",
    );
    sync = false;
    // An empty legacy fieldset makes the canvas use FieldsetLoader.
    fieldset = {};
    FieldsetLoader = async () => ({ default: () => <TriggerFieldset api={api} /> });
    createDefaultConfig() {
      return { processIds: [], events: [] };
    }
    validate() {
      return true;
    }
    useVariables() {
      return triggerVariables(t);
    }
  }

  class SubmitForApprovalInstruction {
    title = t("Submit for approval");
    type = INSTRUCTION_TYPE;
    group = "extended";
    description = t("Submits a record to an approval process.");
    icon = (<AuditOutlined />);
    fieldset = {};
    FieldsetLoader = async () => {
      const VariableInput = await loadVariableInput(app);
      return { default: () => <InstructionFieldset api={api} VariableInput={VariableInput} /> };
    };
    useVariables(node: { key: string; title?: string }) {
      return {
        key: node.key,
        value: node.key,
        label: node.title ?? t("Submit for approval"),
        children: [
          { key: "id", value: "id", label: t("Request ID") },
          { key: "status", value: "status", label: t("Status") },
          { key: "version", value: "version", label: t("Version") },
        ],
      };
    }
  }

  // A failure here must not stop the application from loading.
  try {
    workflow.registerTrigger(TRIGGER_TYPE, ApprovalEventTrigger);
    workflow.registerInstruction(INSTRUCTION_TYPE, SubmitForApprovalInstruction);
  } catch (error) {
    console.error("MHD Approvals: could not register the workflow trigger and node.", error);
  }
}
