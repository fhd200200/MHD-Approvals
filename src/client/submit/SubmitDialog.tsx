import { Alert, Button, Input, Radio, Space, Spin, Tag, Typography } from "antd";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, ApprovalsApi, Eligibility } from "../api";
import { NS } from "../locale";
import { RECORD_STATUS_TEXT, submitChoices } from "./options";

export interface SubmitDialogProps {
  api: ApprovalsApi;
  collectionName: string;
  sourceKey: string | number;
  onSubmitted: (requestId: number) => void;
  onCancel: () => void;
}

/** Content of the "Submit for approval" dialog: choose a process, add a comment, submit. */
export function SubmitDialog({
  api,
  collectionName,
  sourceKey,
  onSubmitted,
  onCancel,
}: SubmitDialogProps) {
  const { t } = useTranslation(NS);
  const [eligibility, setEligibility] = useState<Eligibility | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [processId, setProcessId] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let live = true;
    api.eligibility(collectionName, sourceKey).then(
      (e) => {
        if (!live) return;
        setEligibility(e);
        setProcessId(submitChoices(e).defaultId);
      },
      (e: ApiError) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [api, collectionName, sourceKey]);

  const submit = async () => {
    if (processId === null) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await api.submit(processId, sourceKey, comment.trim() || undefined);
      onSubmitted(result.id);
    } catch (e) {
      setError(e as ApiError);
      setSubmitting(false);
    }
  };

  if (!eligibility) {
    return error ? (
      <Alert type="error" showIcon message={error.message} data-testid="mhd-submit-error" />
    ) : (
      <Spin />
    );
  }

  const choices = submitChoices(eligibility);
  const latest = eligibility.latest;

  return (
    <Space direction="vertical" style={{ width: "100%" }} data-testid="mhd-submit-dialog">
      {latest && (
        <Typography.Text>
          {t("Current status")}: <Tag>{t(RECORD_STATUS_TEXT[latest.status])}</Tag>
        </Typography.Text>
      )}
      {choices.blocked ? (
        <Alert type="info" showIcon message={t(choices.blocked)} data-testid="mhd-submit-blocked" />
      ) : (
        <>
          <Typography.Text strong>{t("Approval process")}</Typography.Text>
          <Radio.Group value={processId} onChange={(e) => setProcessId(e.target.value as number)}>
            <Space direction="vertical">
              {choices.available.map((p) => (
                <Radio key={p.id} value={p.id}>
                  {p.title}
                </Radio>
              ))}
              {choices.unavailable.map((p) => (
                <Radio key={p.id} value={p.id} disabled>
                  {p.title} <Typography.Text type="secondary">— {t(p.reason)}</Typography.Text>
                </Radio>
              ))}
            </Space>
          </Radio.Group>
          <Typography.Text strong>{t("Comment")}</Typography.Text>
          <Input.TextArea
            rows={3}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={t("Optional")}
            data-testid="mhd-submit-comment"
          />
        </>
      )}
      {error && (
        <Alert type="error" showIcon message={error.message} data-testid="mhd-submit-error" />
      )}
      <Space style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button onClick={onCancel}>{t(choices.blocked ? "Close" : "Cancel")}</Button>
        {!choices.blocked && (
          <Button
            type="primary"
            disabled={processId === null}
            loading={submitting}
            onClick={() => void submit()}
            data-testid="mhd-submit-confirm"
          >
            {t("Submit")}
          </Button>
        )}
      </Space>
    </Space>
  );
}
