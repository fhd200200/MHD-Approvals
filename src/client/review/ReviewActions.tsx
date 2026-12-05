import { Alert, App, Button, Descriptions, Empty, Input, Modal, Space, Spin, Tag } from "antd";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, ApprovalsApi } from "../api";
import { NS } from "../locale";
import { requestLabel } from "../../shared/numbering";
import { STATUS_TEXT } from "../submit/options";
import {
  availableActions,
  commentRequired,
  decisionItemKeys,
  STATUS_COLOR,
  stepTurns,
  type ReviewAction,
} from "./logic";
import { hasTarget, notifyChanged, useRequest } from "./useRecordRequest";

const TURN_COLOR = { done: "green", now: "blue", later: "default" } as const;

const ACTION_TEXT: Record<ReviewAction, string> = {
  approve: "Approve",
  reject: "Reject",
  return: "Return for changes",
  withdraw: "Withdraw",
  cancel: "Cancel approval",
};

/** Runs one approval action on a request, with the comment, and reports the outcome. */
export async function runAction(
  api: ApprovalsApi,
  action: ReviewAction,
  request: { id: number; version: number },
  comment: string,
  itemKeys?: string[],
) {
  const text = comment.trim() || undefined;
  switch (action) {
    case "approve":
    case "reject":
      return api.decide(request.id, request.version, action, itemKeys, text);
    case "return":
      return api.returnToInitiator(request.id, request.version, text ?? "");
    case "withdraw":
      return api.withdraw(request.id, request.version, text);
    case "cancel":
      return api.cancel(request.id, request.version, text ?? "");
  }
}

/** Dialog asking for the comment of an action; resolves when done or cancelled. */
export function ActionDialog({
  action,
  count,
  onCancel,
  onConfirm,
  onStale,
}: {
  action: ReviewAction | null;
  count?: number;
  onCancel: () => void;
  onConfirm: (comment: string) => Promise<void>;
  /** Called when the request changed since it was loaded; the dialog then closes. */
  onStale?: () => void;
}) {
  const { t } = useTranslation(NS);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const required = action ? commentRequired(action) : false;
  const close = () => {
    setComment("");
    setError(null);
    onCancel();
  };
  return (
    <Modal
      open={action !== null}
      title={action ? t(ACTION_TEXT[action]) : ""}
      okText={action ? t(ACTION_TEXT[action]) : ""}
      cancelText={t("Cancel")}
      okButtonProps={{
        danger: action === "reject" || action === "cancel",
        disabled: required && comment.trim() === "",
        loading: busy,
        "data-testid": "mhd-action-confirm",
      }}
      onCancel={close}
      onOk={async () => {
        setBusy(true);
        setError(null);
        try {
          await onConfirm(comment);
          setComment("");
        } catch (e) {
          const err = e as ApiError;
          if (err.code === "STALE_REQUEST") {
            // Someone else acted first: show the current request, not the old version.
            onStale?.();
            close();
            return;
          }
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
      destroyOnClose
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        {action === "cancel" && (
          <Alert
            type="warning"
            showIcon
            message={t(
              "Cancelling is final: the record cannot be submitted for approval again. Enter the reason.",
            )}
          />
        )}
        {count !== undefined && <span>{t("Items: {{count}}", { count })}</span>}
        <Input.TextArea
          rows={3}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={required ? t("Comment (required)") : t("Comment (optional)")}
          data-testid="mhd-action-comment"
        />
        {error && <Alert type="error" showIcon message={error.message} />}
      </Space>
    </Modal>
  );
}

/** Block body: the record's request, its current step, and the actions the reader may take. */
export function ReviewActions({
  api,
  collectionName,
  sourceKey,
  requestId,
}: {
  api: ApprovalsApi;
  collectionName?: string;
  sourceKey?: string | number;
  /** Shows this request instead of the record's latest one. */
  requestId?: number;
}) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const { detail, error } = useRequest(api, { requestId, collectionName, sourceKey });
  const [action, setAction] = useState<ReviewAction | null>(null);

  if (!hasTarget({ requestId, collectionName, sourceKey })) {
    return <Alert type="info" message={t("Add this block inside a record's popup.")} />;
  }
  if (error) return <Alert type="error" showIcon message={error.message} />;
  if (detail === undefined) return <Spin />;
  if (detail === null) {
    return <Empty description={t("This record has not been submitted for approval.")} />;
  }

  const actions = availableActions(detail);
  const step = detail.status === "in_review" ? detail.steps[detail.currentStep] : undefined;
  const itemKeys = decisionItemKeys(detail);

  return (
    <div data-testid="mhd-review-actions">
      <Descriptions size="small" column={1}>
        <Descriptions.Item label={t("Request no.")}>
          <span data-testid="mhd-request-number">{requestLabel(detail)}</span>
        </Descriptions.Item>
        <Descriptions.Item label={t("Approval process")}>{detail.processTitle}</Descriptions.Item>
        <Descriptions.Item label={t("Status")}>
          <Tag color={STATUS_COLOR[detail.status]} data-testid="mhd-review-status">
            {t(STATUS_TEXT[detail.status])}
          </Tag>
        </Descriptions.Item>
        {step && (
          <Descriptions.Item label={t("Current step")}>
            {step.title} —{" "}
            {step.agreement === "sequence" ? (
              <span data-testid="mhd-step-turns">
                {stepTurns(step).map((turn, i) => (
                  // One tag per turn keeps names and numbers in order in either direction.
                  <Tag
                    key={i}
                    color={TURN_COLOR[turn.state]}
                    data-testid={`mhd-turn-${i + 1}`}
                    data-state={turn.state}
                  >
                    {`${i + 1} · `}
                    <bdi>{turn.names.join("، ")}</bdi>
                    {turn.state === "done" ? " ✓" : ""}
                    {turn.state === "now" ? ` (${t("now")})` : ""}
                  </Tag>
                ))}
              </span>
            ) : (
              step.reviewers
                .map((r) => (r.task === "pending" ? r.name : null))
                .filter(Boolean)
                .join("، ") || t("No pending reviewers")
            )}
          </Descriptions.Item>
        )}
        {detail.initiator && (
          <Descriptions.Item label={t("Submitted by")}>{detail.initiator.name}</Descriptions.Item>
        )}
      </Descriptions>
      {actions.length > 0 && (
        <Space wrap style={{ marginTop: 8 }}>
          {actions.map((a) => (
            <Button
              key={a}
              type={a === "approve" ? "primary" : "default"}
              danger={a === "reject" || a === "cancel"}
              onClick={() => setAction(a)}
              data-testid={`mhd-action-${a}`}
            >
              {t(ACTION_TEXT[a])}
            </Button>
          ))}
        </Space>
      )}
      <ActionDialog
        action={action}
        count={
          detail.mode === "items" && (action === "approve" || action === "reject")
            ? itemKeys?.length
            : undefined
        }
        onCancel={() => setAction(null)}
        onStale={() => {
          message.warning(t("This request changed. It has been reloaded."));
          notifyChanged(detail.id);
        }}
        onConfirm={async (comment) => {
          if (!action) return;
          await runAction(api, action, detail, comment, itemKeys);
          setAction(null);
          message.success(t("Done."));
          notifyChanged(detail.id);
        }}
      />
    </div>
  );
}
