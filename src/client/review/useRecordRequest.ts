import { useCallback, useEffect, useState } from "react";
import type { ApiError, ApprovalsApi, RequestDetail } from "../api";

/** Fired after any approval action, so every block showing the request reloads. */
export const CHANGED_EVENT = "mhd-approvals:changed";

export function notifyChanged(requestId: number) {
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { requestId } }));
}

export interface RecordRequestState {
  /** undefined while loading; null when the record has no request (or none the reader may see). */
  detail: RequestDetail | null | undefined;
  error: ApiError | null;
  reload: () => Promise<void>;
}

/** The latest approval request of a record, reloaded whenever an approval action happens. */
export function useRecordRequest(
  api: ApprovalsApi,
  collectionName: string | undefined,
  sourceKey: string | number | undefined,
): RecordRequestState {
  const [detail, setDetail] = useState<RequestDetail | null | undefined>(undefined);
  const [error, setError] = useState<ApiError | null>(null);

  const reload = useCallback(async () => {
    if (!collectionName || sourceKey === undefined || sourceKey === null) {
      setDetail(null);
      return;
    }
    try {
      const { latest } = await api.eligibility(collectionName, sourceKey);
      setDetail(latest ? await api.get(latest.id) : null);
      setError(null);
    } catch (e) {
      const err = e as ApiError;
      // A reader who is not a participant gets NOT_FOUND: there is nothing to show them.
      if (err.code === "NOT_FOUND") {
        setDetail(null);
        setError(null);
      } else setError(err);
    }
  }, [api, collectionName, sourceKey]);

  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CHANGED_EVENT, onChange);
  }, [reload]);

  return { detail, error, reload };
}
