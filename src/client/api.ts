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
  enabled: boolean;
  revision: number;
}

export interface StepRow {
  id: string;
  title: string;
  agreement: "all" | "any";
  reviewerIds?: Array<string | number>;
  reviewerField?: string;
  conditions?: Array<{ field: string; operator: string; value?: unknown }>;
}

export type ProcessInput = Omit<
  ProcessRow,
  "id" | "revision" | "description" | "itemsField" | "notificationChannel"
> & {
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
  | "withdrawn";

export interface Eligibility {
  latest: { id: number; status: RequestStatus } | null;
  processes: Array<{ id: number; title: string; canSubmit: boolean; reason: string | null }>;
}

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

  eligibility = (collectionName: string, sourceKey: string | number) =>
    this.call<Eligibility>("eligibility", { collectionName, sourceKey });
  submit = (processId: number, sourceKey: string | number, comment?: string) =>
    this.call<{ id: number; status: RequestStatus; version: number }>(
      "submit",
      comment ? { processId, sourceKey, comment } : { processId, sourceKey },
    );
}
