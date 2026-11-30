import { Alert, Empty, Spin, Timeline, Typography } from "antd";
import React from "react";
import { useTranslation } from "react-i18next";
import type { ApprovalsApi } from "../api";
import { NS } from "../locale";
import { timeline } from "./logic";
import { hasTarget, useRequest } from "./useRecordRequest";

/** Block body: what happened to the record's latest request, oldest first. */
export function RequestTimeline({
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
  const { t, i18n } = useTranslation(NS);
  const { detail, error } = useRequest(api, { requestId, collectionName, sourceKey });

  if (!hasTarget({ requestId, collectionName, sourceKey })) {
    return <Alert type="info" message={t("Add this block inside a record's popup.")} />;
  }
  if (error) return <Alert type="error" showIcon message={error.message} />;
  if (detail === undefined) return <Spin />;
  if (detail === null) {
    return <Empty description={t("This record has not been submitted for approval.")} />;
  }
  const format = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <Timeline
      data-testid="mhd-timeline"
      items={timeline(detail).map((e) => ({
        key: e.key,
        color: e.color,
        children: (
          <div>
            <Typography.Text strong>{t(e.text, e.params)}</Typography.Text>
            {e.actor && <Typography.Text> — {e.actor}</Typography.Text>}
            <div>
              <Typography.Text type="secondary">
                {format.format(new Date(e.createdAt))}
              </Typography.Text>
            </div>
            {e.comment && (
              <Typography.Paragraph style={{ marginBottom: 0 }}>{e.comment}</Typography.Paragraph>
            )}
          </div>
        ),
      }))}
    />
  );
}
