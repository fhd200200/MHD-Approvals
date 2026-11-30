import { Alert, Button, Input, Space, Spin, Typography } from "antd";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, ApprovalsApi } from "../api";
import { NS } from "../locale";
import { decisionItemKeys } from "./logic";
import { notifyChanged, useRecordRequest } from "./useRecordRequest";

/** Dialog content: approve or reject the selected line items of the record's request. */
export function BulkDecision({
  api,
  decision,
  collectionName,
  sourceKey,
  selectedKeys,
  onDone,
  onCancel,
}: {
  api: ApprovalsApi;
  decision: "approve" | "reject";
  collectionName?: string;
  sourceKey?: string | number;
  selectedKeys: string[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(NS);
  const { detail, error: loadError } = useRecordRequest(api, collectionName, sourceKey);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const footer = (ok?: React.ReactNode) => (
    <Space style={{ display: "flex", justifyContent: "flex-end" }}>
      <Button onClick={onCancel}>{t(ok ? "Cancel" : "Close")}</Button>
      {ok}
    </Space>
  );

  if (!collectionName || sourceKey === undefined) {
    return (
      <Space direction="vertical" style={{ width: "100%" }}>
        <Alert
          type="info"
          message={t("Use this action in a record's popup, on its items table.")}
        />
        {footer()}
      </Space>
    );
  }
  if (loadError) return <Alert type="error" showIcon message={loadError.message} />;
  if (detail === undefined) return <Spin />;

  let blocked: string | null = null;
  const keys = detail ? (decisionItemKeys(detail, selectedKeys) ?? []) : [];
  if (!detail || detail.status !== "in_review") blocked = "This record has no request in review.";
  else if (detail.mode !== "items") blocked = "This request is decided on the whole record.";
  else if (keys.length === 0) blocked = "None of the selected items is waiting for your decision.";

  if (blocked) {
    return (
      <Space direction="vertical" style={{ width: "100%" }} data-testid="mhd-bulk-blocked">
        <Alert type="info" showIcon message={t(blocked)} />
        {footer()}
      </Space>
    );
  }
  const skipped = selectedKeys.length - keys.length;
  const required = decision === "reject";

  return (
    <Space direction="vertical" style={{ width: "100%" }} data-testid="mhd-bulk-dialog">
      <Typography.Text>{t("Items: {{count}}", { count: keys.length })}</Typography.Text>
      {skipped > 0 && (
        <Alert
          type="warning"
          showIcon
          message={t("Skipped, not waiting for your decision: {{count}}", {
            count: skipped,
          })}
        />
      )}
      <Input.TextArea
        rows={3}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder={required ? t("Comment (required)") : t("Comment (optional)")}
        data-testid="mhd-bulk-comment"
      />
      {error && <Alert type="error" showIcon message={error.message} />}
      {footer(
        <Button
          type="primary"
          danger={decision === "reject"}
          disabled={required && comment.trim() === ""}
          loading={busy}
          data-testid="mhd-bulk-confirm"
          onClick={async () => {
            if (!detail) return;
            setBusy(true);
            setError(null);
            try {
              await api.decide(
                detail.id,
                detail.version,
                decision,
                keys,
                comment.trim() || undefined,
              );
              notifyChanged(detail.id);
              onDone();
            } catch (e) {
              const err = e as ApiError;
              setBusy(false);
              if (err.code === "STALE_REQUEST") {
                // Reloads the request (and this dialog) with the current version.
                setError({ ...err, message: t("This request changed. It has been reloaded.") });
                notifyChanged(detail.id);
                return;
              }
              setError(err);
            }
          }}
        >
          {t(decision === "approve" ? "Approve" : "Reject")}
        </Button>,
      )}
    </Space>
  );
}
