import type { SnapshotField } from "../shared/fields";

/** The parts of NocoBase's APIClient this plugin uses (same in the main and v2 clients). */
export interface RequestClient {
  request(config: {
    url: string;
    method?: string;
    data?: unknown;
    skipNotify?: boolean;
  }): Promise<{ data?: { data?: unknown; meta?: unknown } }>;
}

export interface ApiError {
  status: number;
  code?: string;
  message: string;
  details?: unknown;
}

export interface ProcessRow {
  id: number;
  title: string;
  description?: string | null;
  collectionName: string;
  mode: "record" | "items";
  itemsField?: string | null;
  titleField: string;
  initiators: { userIds: Array<string | number>; roleNames: string[] };
  steps: StepRow[];
  lockAfterApproval: boolean;
  notificationChannel?: string | null;
  customPage: boolean;
  numberFormat?: string | null;
  matrix?: ProcessMatrix | null;
  /** A text or select field of the record that the plugin keeps set to the latest status. */
  statusField?: string | null;
  /** Line items mode: a text or select field of the items, kept set to each item's status. */
  itemStatusField?: string | null;
  /** Cancelling an approved request is refused while records of this collection point to it. */
  cancelGuard?: CancelGuard | null;
  /** Approved records may be amended and sent for approval again (record mode). */
  amendment?: AmendmentSetting | null;
  /** Record mode: the record's has-many field whose rows are locked (and amended) with it. */
  linesField?: string | null;
  /** Fields still writable on a locked record and on its lines (or items). */
  lockExceptions?: LockExceptions | null;
  /** Fields of the record set to a value when a request is approved or cancelled. */
  resultFields?: ResultField[] | null;
  enabled: boolean;
  revision: number;
}

/**
 * Amending approved records: the revision number field, the fields that cannot change, and
 * whether the approved lines stay (they cannot be deleted unless `keepApprovedLines` is
 * false). `linesField` is read from processes saved before it moved to the process.
 */
export interface AmendmentSetting {
  linesField?: string;
  revisionField?: string;
  fixedFields?: string[];
  keepApprovedLines?: boolean;
}

/** A field still writable while locked, to any value or only to the listed ones. */
export interface WritableField {
  field: string;
  values?: Array<string | number>;
}

export interface LockExceptions {
  record: WritableField[];
  lines: WritableField[];
}

/** A field of the record set to a value when a request ends this way. */
export interface ResultField {
  when: "approved" | "cancelled";
  field: string;
  value: string | number | boolean;
}

/** A many-to-one field of another collection that points to the process's records. */
export interface CancelGuard {
  collectionName: string;
  field: string;
}

/** Where a process finds its reviewers: a collection listing who reviews what. */
export interface ProcessMatrix {
  collectionName: string;
  userField: string;
  /** Rows of this document type only (e.g. Approval Type = "LPO"). */
  typeField?: string;
  typeValue?: string | number;
  /** Matrix field = record field (e.g. Project = the request's Project). */
  matches: Array<{ matrixField: string; recordField: string }>;
  activeField?: string;
  orderField?: string;
  /** Rows whose participation field equals `initiatorValue` list who may submit. */
  participationField?: string;
  initiatorValue?: string | number;
}

/** How a step's reviewers decide: everyone, one of them, or everyone in turn. */
export type Agreement = "all" | "any" | "sequence";

export interface StepRow {
  id: string;
  title: string;
  agreement: Agreement;
  reviewerIds?: Array<string | number>;
  reviewerField?: string;
  conditions?: Array<{ field: string; operator: string; value?: unknown }>;
  /** Reviewers from the approval matrix: its approver rows for the record. */
  fromMatrix?: boolean;
  whenEmpty?: "fail" | "skip";
}

export type ProcessInput = Omit<
  ProcessRow,
  | "id"
  | "revision"
  | "description"
  | "itemsField"
  | "notificationChannel"
  | "numberFormat"
  | "matrix"
  | "statusField"
  | "itemStatusField"
  | "cancelGuard"
  | "amendment"
  | "linesField"
  | "lockExceptions"
  | "resultFields"
> & {
  amendment?: AmendmentSetting;
  linesField?: string;
  lockExceptions?: LockExceptions;
  resultFields?: ResultField[];
  numberFormat?: string;
  statusField?: string;
  itemStatusField?: string;
  cancelGuard?: CancelGuard;
  matrix?: ProcessMatrix;
  description?: string;
  itemsField?: string;
  notificationChannel?: string;
};

export interface MetadataField {
  name: string;
  type: string;
  interface: string | null;
  title: string;
  target: string | null;
  /** Choices of select-like fields. */
  enum?: Array<{ value: string | number; label: string }>;
}

export interface Metadata {
  collections: Array<{ name: string; title: string; fields: MetadataField[] }>;
  users: Array<{ id: string; name: string }>;
  roles: Array<{ name: string; title: string }>;
  notificationChannels: Array<{ name: string; title: string; type: string }>;
}

export type RequestStatus =
  | "in_review"
  | "approved"
  | "partially_approved"
  | "rejected"
  | "returned"
  | "withdrawn"
  | "cancelled";

/** A record's approval state: its latest request's status, or "in_amendment". */
export type RecordStatus = RequestStatus | "in_amendment";

export interface Eligibility {
  latest: { id: number; status: RecordStatus } | null;
  processes: Array<{ id: number; title: string; canSubmit: boolean; reason: string | null }>;
}

export interface UserRef {
  id: string;
  name: string;
}

export interface RequestEvent {
  type:
    | "submitted"
    | "resubmitted"
    | "decided"
    | "advanced"
    | "returned"
    | "withdrawn"
    | "completed"
    | "cancelled"
    | "amendment_started"
    | "amendment_applied"
    | "amendment_restored";
  actor: UserRef | null;
  stepIndex: number | null;
  comment: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
}

/** `get`: a request as the reader may see it. */
export interface RequestDetail {
  id: number;
  /** The request number from the process's format, or null (shown as "#<id>"). */
  number?: string | null;
  processId: number;
  processTitle: string;
  /** The process shows the request page designed in the UI editor. */
  customPage: boolean;
  mode: "record" | "items";
  /** The process's line items association (mode "items"). */
  itemsField?: string | null;
  /** The collection of the line items (mode "items"). */
  itemsCollection?: string | null;
  sourceCollection: string;
  sourceKey: string;
  title: string;
  status: RequestStatus;
  version: number;
  currentStep: number;
  initiator: UserRef | null;
  createdAt: string;
  completedAt: string | null;
  steps: Array<{
    id: string;
    title: string;
    agreement: Agreement;
    /**
     * `task`: pending (can act now), waiting (a later turn of a "sequence" step), done,
     * cancelled, or null. `tier`: the reviewer's turn in a "sequence" step (from 0).
     */
    reviewers: Array<UserRef & { task: string | null; tier?: number }>;
  }>;
  items: Array<{ key: string; status: string }>;
  events: RequestEvent[];
  /** Values captured at submission, limited to what the reader may view now. */
  snapshot: {
    record: Record<string, unknown>;
    items: Array<{ key: string; values: Record<string, unknown> }>;
    /** The values worth showing (no system fields), with titles and choices. */
    fields?: { record: SnapshotField[]; items: SnapshotField[] };
  };
  permissions: {
    decidableItemKeys: string[];
    canReturn: boolean;
    canWithdraw: boolean;
    /** The reader may cancel this approved request (the cancel permission). */
    canCancel: boolean;
    canResubmit: boolean;
    /** The reader may request an amendment of this approved request. */
    canAmend?: boolean;
    /** The reader may discard the open amendment of this approved request. */
    canDiscardAmendment?: boolean;
  };
  /** The amendment this request submits (an amendment's request), or null. */
  amendmentId?: number | null;
  /** Every amendment of the record, oldest first. */
  amendments?: AmendmentRow[];
}

export type AmendmentStatus = "open" | "applied" | "restored";

export interface AmendmentRow {
  id: number;
  revision: number;
  status: AmendmentStatus;
  reason: string;
  actor: UserRef | null;
  /** The approved request being amended. */
  baseRequestId: number;
  /** The amendment's request, once submitted. */
  requestId: number | null;
  closedHow: "approved" | "rejected" | "withdrawn" | "discarded" | null;
  closedAt: string | null;
  createdAt: string;
}

/** One field's change: values as in the snapshot (a related record is `{ key, title }`). */
export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface DiffLine {
  key: string;
  values: Record<string, unknown>;
}

/** `amendmentDiff`: what an amendment changed, limited to what the reader may view. */
export interface AmendmentDiff {
  amendment: {
    id: number;
    revision: number;
    baseRequestId: number;
    reason: string;
    status: AmendmentStatus;
  };
  record: FieldChange[];
  lines: {
    added: DiffLine[];
    removed: DiffLine[];
    changed: Array<DiffLine & { changes: FieldChange[] }>;
  } | null;
  fields: { record: SnapshotField[]; lines: SnapshotField[] };
}

export type ListView = "pending" | "mine" | "involved" | "all";

/** `list`: a view of the reader's requests, searched and filtered. */
export interface ListQuery {
  view: ListView;
  page: number;
  pageSize: number;
  status?: RequestStatus[];
  processId?: number;
  /** Request number, title or initiator name. */
  search?: string;
  /** ISO date-times bounding the submission time. */
  submittedFrom?: string;
  submittedTo?: string;
}

export interface RequestRow {
  id: number;
  /** The request number from the process's format, or null (shown as "#<id>"). */
  number: string | null;
  processTitle: string;
  mode: "record" | "items";
  sourceCollection: string;
  sourceKey: string;
  title: string;
  status: RequestStatus;
  currentStepTitle: string | null;
  initiator: UserRef;
  createdAt: string;
  completedAt: string | null;
}

export type ActionResult = { id: number; status: RequestStatus; version: number };

/** Turns a failed request into `{ status, code, message }`; rethrows anything else. */
export function toApiError(error: unknown): ApiError {
  const response = (error as { response?: { status?: number; data?: { errors?: ApiError[] } } })
    ?.response;
  if (!response) throw error;
  const first = response.data?.errors?.[0];
  return {
    status: response.status ?? 0,
    code: first?.code,
    message: first?.message ?? "Request failed",
    details: first?.details,
  };
}

/**
 * Calls to the `mhdApprovals` resource. Errors are not shown by NocoBase's global
 * notifier (`skipNotify`): callers show them where they happened.
 */
export class ApprovalsApi {
  constructor(private readonly client: RequestClient) {}

  /** A list action: rows and the total count. */
  async callList<T>(action: string, values: unknown): Promise<{ rows: T[]; count: number }> {
    try {
      const res = await this.client.request({
        url: `mhdApprovals:${action}`,
        method: "post",
        data: values,
        skipNotify: true,
      });
      const meta = (res.data?.meta ?? {}) as { count?: number };
      return { rows: (res.data?.data ?? []) as T[], count: meta.count ?? 0 };
    } catch (error) {
      throw toApiError(error);
    }
  }

  async call<T>(action: string, values: unknown = {}): Promise<T> {
    try {
      const res = await this.client.request({
        url: `mhdApprovals:${action}`,
        method: "post",
        data: values,
        skipNotify: true,
      });
      return res.data?.data as T;
    } catch (error) {
      throw toApiError(error);
    }
  }

  listProcesses = () => this.call<ProcessRow[]>("listProcesses");
  getProcess = (id: number) => this.call<ProcessRow>("getProcess", { id });
  saveProcess = (id: number | undefined, values: ProcessInput) =>
    this.call<ProcessRow>("saveProcess", id === undefined ? { values } : { id, values });
  setProcessEnabled = (id: number, enabled: boolean) =>
    this.call<ProcessRow>("setProcessEnabled", { id, enabled });
  deleteProcess = (id: number) => this.call<{ id: number }>("deleteProcess", { id });
  metadata = () => this.call<Metadata>("metadata");
  backfillStatus = (id: number) =>
    this.call<{ updated: number; records: number; items: number }>("backfillStatus", { id });
  lockApproved = (id: number) =>
    this.call<{ locked: number; skipped: number }>("lockApproved", { id });

  /**
   * Adds a field to a collection through NocoBase's collection manager, with the user's own
   * permissions (the plugin does not create fields for them).
   */
  async createField(collectionName: string, values: Record<string, unknown>): Promise<void> {
    try {
      await this.client.request({
        url: `collections/${encodeURIComponent(collectionName)}/fields:create`,
        method: "post",
        data: values,
        skipNotify: true,
      });
    } catch (error) {
      throw toApiError(error);
    }
  }

  /**
   * Adds choices to a select field through the collection manager, with the user's own
   * permissions. The field's other settings (title, existing choices) are kept.
   */
  async addFieldChoices(
    collectionName: string,
    fieldName: string,
    choices: Array<{ value: string; label: string }>,
  ): Promise<void> {
    const url = `collections/${encodeURIComponent(collectionName)}/fields`;
    try {
      const res = (await this.client.request({
        url: `${url}:get?filterByTk=${encodeURIComponent(fieldName)}`,
        skipNotify: true,
      })) as { data?: { data?: { uiSchema?: Record<string, unknown> } } };
      const uiSchema = res.data?.data?.uiSchema ?? {};
      const current = Array.isArray(uiSchema.enum)
        ? (uiSchema.enum as Array<{ value: unknown }>)
        : [];
      const have = new Set(current.map((o) => String(o.value)));
      await this.client.request({
        url: `${url}:update?filterByTk=${encodeURIComponent(fieldName)}`,
        method: "post",
        data: {
          uiSchema: {
            ...uiSchema,
            enum: [...current, ...choices.filter((c) => !have.has(c.value))],
          },
        },
        skipNotify: true,
      });
    } catch (error) {
      throw toApiError(error);
    }
  }

  eligibility = (collectionName: string, sourceKey: string | number) =>
    this.call<Eligibility>("eligibility", { collectionName, sourceKey });
  statuses = (collectionName: string, sourceKeys: Array<string | number>) =>
    this.call<Record<string, { requestId: number; status: RecordStatus } | undefined>>("statuses", {
      collectionName,
      sourceKeys,
    });
  list = (query: ListQuery) =>
    this.callList<RequestRow>("list", {
      view: query.view,
      page: query.page,
      pageSize: query.pageSize,
      ...(query.status?.length ? { status: query.status } : {}),
      ...(query.processId ? { processId: query.processId } : {}),
      ...(query.search?.trim() ? { search: query.search.trim() } : {}),
      ...(query.submittedFrom ? { submittedFrom: query.submittedFrom } : {}),
      ...(query.submittedTo ? { submittedTo: query.submittedTo } : {}),
    });
  get = (requestId: number) => this.call<RequestDetail>("get", { requestId });
  decide = (
    requestId: number,
    version: number,
    decision: "approve" | "reject",
    itemKeys?: string[],
    comment?: string,
  ) =>
    this.call<ActionResult>("decide", {
      requestId,
      version,
      decision,
      ...(itemKeys ? { itemKeys } : {}),
      ...(comment ? { comment } : {}),
    });
  returnToInitiator = (requestId: number, version: number, comment: string) =>
    this.call<ActionResult>("return", { requestId, version, comment });
  withdraw = (requestId: number, version: number, comment?: string) =>
    this.call<ActionResult>("withdraw", { requestId, version, ...(comment ? { comment } : {}) });
  cancel = (requestId: number, version: number, reason: string) =>
    this.call<ActionResult>("cancel", { requestId, version, reason });
  requestAmendment = (requestId: number, version: number, reason: string) =>
    this.call<ActionResult>("requestAmendment", { requestId, version, reason });
  discardAmendment = (requestId: number, version: number) =>
    this.call<ActionResult>("discardAmendment", { requestId, version });
  amendmentDiff = (requestId: number) => this.call<AmendmentDiff>("amendmentDiff", { requestId });
  submit = (processId: number, sourceKey: string | number, comment?: string) =>
    this.call<{ id: number; status: RequestStatus; version: number }>(
      "submit",
      comment ? { processId, sourceKey, comment } : { processId, sourceKey },
    );
}
