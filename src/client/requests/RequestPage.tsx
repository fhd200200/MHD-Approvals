import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import React from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import type { ApprovalsApi } from "../api";
import { NS } from "../locale";
import { STATUS_COLOR } from "../review/logic";
import { RequestTimeline } from "../review/RequestTimeline";
import { ReviewActions } from "../review/ReviewActions";
import { useRequest } from "../review/useRecordRequest";
import { STATUS_TEXT } from "../submit/options";
import { DesignedPage } from "./DesignedPage";
import { displayValue, parseRequestId } from "./paths";

type SnapshotItem = { key: string; values: Record<string, unknown> };

const ITEM_STATUS: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

/** `/admin/mhd-approvals/requests/:id`: one request with its values, actions and history. */
export function RequestPage({ api }: { api: ApprovalsApi }) {
  const { t } = useTranslation(NS);
  const navigate = useNavigate();
  const requestId = parseRequestId(useParams().id) ?? undefined;
  const { detail, error } = useRequest(api, { requestId });

  const back = (
    <Button type="link" onClick={() => navigate(-1)} style={{ paddingInline: 0 }}>
      {t("Back")}
    </Button>
  );
  if (requestId === undefined || detail === null) {
    return (
      <div style={{ padding: 24 }}>
        {back}
        <Empty description={t("This request does not exist, or you cannot view it.")} />
      </div>
    );
  }
  if (error) return <Alert type="error" showIcon message={error.message} style={{ margin: 24 }} />;
  if (detail === undefined) return <Spin style={{ margin: 24 }} />;

  const title = (
    <Typography.Title level={3} style={{ marginTop: 0 }}>
      {detail.title}{" "}
      <Tag color={STATUS_COLOR[detail.status]} style={{ verticalAlign: "middle" }}>
        {t(STATUS_TEXT[detail.status])}
      </Tag>
    </Typography.Title>
  );

  // The page designed for this process in the UI editor (its back arrow goes back).
  if (detail.customPage) {
    return (
      <div style={{ padding: 24 }} data-testid="mhd-request-page">
        {title}
        <DesignedPage
          onBack={() => navigate(-1)}
          record={{
            processId: detail.processId,
            requestId: detail.id,
            collectionName: detail.sourceCollection,
            sourceKey: detail.sourceKey,
          }}
        />
      </div>
    );
  }

  const record = Object.entries(detail.snapshot.record);
  const itemStatus = new Map(detail.items.map((i) => [String(i.key), i.status]));
  const itemFields = [
    ...new Set(detail.snapshot.items.flatMap((i) => Object.keys(i.values))),
  ].slice(0, 6);

  return (
    <div style={{ padding: 24 }} data-testid="mhd-request-page">
      {back}
      {title}
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Card size="small">
          <ReviewActions api={api} requestId={detail.id} />
        </Card>
        {record.length > 0 && (
          <Card size="small" title={t("Submitted values")}>
            <Descriptions size="small" column={{ xs: 1, md: 2 }}>
              {record.map(([k, v]) => (
                <Descriptions.Item key={k} label={k}>
                  {displayValue(v)}
                </Descriptions.Item>
              ))}
            </Descriptions>
          </Card>
        )}
        {detail.mode === "items" && detail.snapshot.items.length > 0 && (
          <Card size="small" title={t("Line items")}>
            <Table<SnapshotItem>
              size="small"
              rowKey="key"
              pagination={false}
              dataSource={detail.snapshot.items}
              columns={[
                ...itemFields.map((f) => ({
                  title: f,
                  render: (_: unknown, row: SnapshotItem) => displayValue(row.values[f]),
                })),
                {
                  title: t("Status"),
                  render: (_: unknown, row: SnapshotItem) => {
                    const s = itemStatus.get(String(row.key)) ?? "pending";
                    return (
                      <Tag
                        color={
                          s === "approved" ? "success" : s === "rejected" ? "error" : "processing"
                        }
                      >
                        {t(ITEM_STATUS[s] ?? s)}
                      </Tag>
                    );
                  },
                },
              ]}
            />
          </Card>
        )}
        <Card size="small" title={t("Approval timeline")}>
          <RequestTimeline api={api} requestId={detail.id} />
        </Card>
      </Space>
    </div>
  );
}
