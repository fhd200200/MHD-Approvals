import { Alert, Button, Input, Space, Spin } from "antd";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, ApprovalsApi, RequestDetail } from "../api";
import { NS } from "../locale";

/**
 * Content of the "Request amendment" dialog of a record action: finds the record's current
 * approval, says why it cannot be amended, or asks for the reason and opens the amendment.
 */
export function AmendDialog({
  api,
  collectionName,
  sourceKey,
  onDone,
  onCancel,
}: {
  api: ApprovalsApi;
  collectionName: string;
  sourceKey: string | number;
  onDone: (requestId: number) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(NS);
  const [request, setRequest] = useState<RequestDetail | null | undefined>(undefined);
  const [error, setError] = useState<ApiError | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const { latest } = await api.eligibility(collectionName, sourceKey);
      return latest ? api.get(latest.id) : null;
    })().then(
      (r) => live && setRequest(r),
      (e: ApiError) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [api, collectionName, sourceKey]);

  if (request === undefined && !error) return <Spin />;
  const blocked = !request?.permissions.canAmend
    ? request?.amendments?.some((a) => a.status === "open")
      ? "This record already has an open amendment."
      : "This record cannot be amended: it must be approved, and you need the permission to amend it."
    : null;

  const confirm = async () => {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      await api.requestAmendment(request.id, request.version, reason.trim());
      onDone(request.id);
    } catch (e) {
      setError(e as ApiError);
      setBusy(false);
    }
  };

  return (
    <Space direction="vertical" style={{ width: "100%" }} data-testid="mhd-amend-dialog">
      {blocked && !error ? (
        <Alert type="info" showIcon message={t(blocked)} data-testid="mhd-amend-blocked" />
      ) : (
        request && (
          <>
            <Alert
              type="warning"
              showIcon
              message={t(
                "The record opens for changes, and the changes must be approved again. Until then the approved version stays in effect. Enter the reason.",
              )}
            />
            <Input.TextArea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("Comment (required)")}
              data-testid="mhd-amend-reason"
            />
          </>
        )
      )}
      {error && <Alert type="error" showIcon message={error.message} />}
      <Space style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button onClick={onCancel}>{t(blocked ? "Close" : "Cancel")}</Button>
        {!blocked && request && (
          <Button
            type="primary"
            disabled={reason.trim() === ""}
            loading={busy}
            onClick={() => void confirm()}
            data-testid="mhd-amend-confirm"
          >
            {t("Request amendment")}
          </Button>
        )}
      </Space>
    </Space>
  );
}
