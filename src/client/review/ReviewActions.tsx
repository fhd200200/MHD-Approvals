import { Alert, App, Button, Descriptions, Empty, Input, Modal, Space, Spin, Tag } from "antd";
import { Link } from "react-router-dom";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AmendmentRow, ApiError, ApprovalsApi, RequestDetail } from "../api";
import { NS } from "../locale";
import { requestLabel } from "../../shared/numbering";
import { requestPath } from "../requests/paths";
import { STATUS_TEXT } from "../submit/options";
import { AmendmentDiff } from "./AmendmentDiff";
import {
  amendmentOf,
  availableActions,
  commentRequired,
  openAmendmentOn,
  shownAmendment,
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
  amend: "Request amendment",
  discardAmendment: "Discard amendment",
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
    case "amend":
      return api.requestAmendment(request.id, request.version, text ?? "");
    case "discardAmendment":
      return api.discardAmendment(request.id, request.version);
  }
}

/**
 * The approved request an amendment is discarded on: this request, or, on a returned
 * amendment's request, the approved request it amends (loaded for its current version).
 */
async function discardTarget(api: ApprovalsApi, detail: RequestDetail) {
  const amendment = amendmentOf(detail);
  if (!amendment) return detail;
  return api.get(amendment.baseRequestId);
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
        danger: action === "reject" || action === "cancel" || action === "discardAmendment",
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
        {action === "amend" && (
          <Alert
            type="warning"
            showIcon
            data-testid="mhd-amend-warning"
            message={t(
              "The record opens for changes, and the changes must be approved again. Until then the approved version stays in effect. Enter the reason.",
            )}
          />
        )}
        {action === "discardAmendment" && (
          <Alert
            type="warning"
            showIcon
            data-testid="mhd-discard-warning"
            message={t(
              "The record and its lines go back to the approved version. The changes made since are lost.",
            )}
          />
        )}
        {count !== undefined && <span>{t("Items: {{count}}", { count })}</span>}
        {action !== "discardAmendment" && (
          <Input.TextArea
            rows={3}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={required ? t("Comment (required)") : t("Comment (optional)")}
            data-testid="mhd-action-comment"
          />
        )}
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
  changesButton = true,
}: {
  api: ApprovalsApi;
  collectionName?: string;
  sourceKey?: string | number;
  /** Shows this request instead of the record's latest one. */
  requestId?: number;
  /** Offers "View changes" for an amendment (off where the page shows them already). */
  changesButton?: boolean;
}) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const { detail, error } = useRequest(api, { requestId, collectionName, sourceKey });
  const [action, setAction] = useState<ReviewAction | null>(null);
  const [showDiff, setShowDiff] = useState(false);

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
  const amendment = shownAmendment(detail);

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
      {amendment && <AmendmentBanner detail={detail} amendment={amendment} />}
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
      {amendment && changesButton && (
        <div style={{ marginTop: 8 }}>
          <Button size="small" onClick={() => setShowDiff(true)} data-testid="mhd-view-changes">
            {t("View changes")}
          </Button>
          <Modal
            open={showDiff}
            width={960}
            title={t("Changes in amendment R{{revision}}", { revision: amendment.revision })}
            footer={null}
            onCancel={() => setShowDiff(false)}
            destroyOnClose
          >
            <AmendmentDiff api={api} requestId={detail.id} />
          </Modal>
        </div>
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
          const target = action === "discardAmendment" ? await discardTarget(api, detail) : detail;
          await runAction(api, action, target, comment, itemKeys);
          setAction(null);
          message.success(t("Done."));
          notifyChanged(detail.id);
        }}
      />
    </div>
  );
}

/**
 * What the amendment means for this request: on the approved request, that the record is
 * being amended (with a link to the amendment's request once submitted); on the amendment's
 * request, which approval it amends. The reason is shown in both.
 */
export function AmendmentBanner({
  detail,
  amendment,
}: {
  detail: RequestDetail;
  amendment: AmendmentRow;
}) {
  const { t } = useTranslation(NS);
  const onBase = openAmendmentOn(detail) === amendment;
  const revision = { revision: amendment.revision };
  return (
    <Alert
      type={onBase ? "warning" : "info"}
      showIcon
      style={{ marginTop: 8 }}
      data-testid="mhd-amendment-banner"
      message={
        onBase
          ? t("Under amendment (R{{revision}})", revision)
          : amendment.status === "applied"
            ? t("Amendment R{{revision}}: approved", revision)
            : amendment.status === "restored"
              ? t("Amendment R{{revision}}: ended, the record was set back", revision)
              : t("Amendment R{{revision}} of an approved record", revision)
      }
      description={
        <Space direction="vertical" size={2}>
          <span>
            {t("Reason")}: <bdi>{amendment.reason}</bdi>
            {amendment.actor ? ` — ${amendment.actor.name}` : ""}
          </span>
          {onBase ? (
            amendment.requestId !== null ? (
              <Link to={requestPath(amendment.requestId)} data-testid="mhd-amendment-link">
                {t("Open the amendment's request")}
              </Link>
            ) : (
              <span>
                {t(
                  "Edit the record, then submit it for approval. The approved version stays in effect until then.",
                )}
              </span>
            )
          ) : (
            <Link to={requestPath(amendment.baseRequestId)} data-testid="mhd-amendment-base-link">
              {t("Open the approved request")}
            </Link>
          )}
        </Space>
      }
    />
  );
}
