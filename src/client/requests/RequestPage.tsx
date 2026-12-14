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
import { Link, useNavigate, useParams } from "react-router-dom";
import type { AmendmentRow, ApprovalsApi } from "../api";
import { AmendmentDiff } from "../review/AmendmentDiff";
import { NS } from "../locale";
import { shownAmendment, STATUS_COLOR } from "../review/logic";
import { RequestTimeline } from "../review/RequestTimeline";
import { ReviewActions } from "../review/ReviewActions";
import { useRequest } from "../review/useRecordRequest";
import { STATUS_TEXT } from "../submit/options";
import { DesignedPage } from "./DesignedPage";
import { compileText, formatValue, visibleFields, type FormatOptions } from "./format";
import { parseRequestId, requestPath } from "./paths";
import { requestLabel } from "../../shared/numbering";

type SnapshotItem = { key: string; values: Record<string, unknown> };

const AMENDMENT_STATUS: Record<AmendmentRow["status"], { color: string; text: string }> = {
  open: { color: "gold", text: "Open" },
  applied: { color: "success", text: "Approved" },
  restored: { color: "default", text: "Set back" },
};

const CLOSED_HOW: Record<string, string> = {
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  discarded: "Discarded",
};

const ITEM_STATUS: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

/** `/admin/mhd-approvals/requests/:id`: one request with its values, actions and history. */
export function RequestPage({ api }: { api: ApprovalsApi }) {
  const { t, i18n } = useTranslation(NS);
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
      <Typography.Text type="secondary" style={{ fontSize: "inherit", fontWeight: "normal" }}>
        {requestLabel(detail)}
      </Typography.Text>{" "}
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
            itemsField: detail.itemsField ?? null,
          }}
        />
      </div>
    );
  }

  // Field titles and choice labels are translated the way NocoBase translates collections.
  const translateField = (text: string) =>
    i18n.t(text, { ns: ["lm-collections", "client", NS], nsMode: "fallback" }) as string;
  const format: FormatOptions = {
    t: translateField,
    locale: i18n.language,
    yes: t("Yes"),
    no: t("No"),
  };
  const { snapshot } = detail;
  const recordFields = visibleFields(snapshot.fields?.record, [snapshot.record]).filter(
    (f) => f.name in snapshot.record,
  );
  const itemFields = visibleFields(
    snapshot.fields?.items,
    snapshot.items.map((i) => i.values),
  );
  const itemStatus = new Map(detail.items.map((i) => [String(i.key), i.status]));
  const amendment = shownAmendment(detail);
  const amendments = detail.amendments ?? [];
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" });

  return (
    <div style={{ padding: 24 }} data-testid="mhd-request-page">
      {back}
      {title}
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Card size="small">
          <ReviewActions api={api} requestId={detail.id} changesButton={false} />
        </Card>
        {recordFields.length > 0 && (
          <Card size="small" title={t("Submitted values")}>
            <Descriptions size="small" column={{ xs: 1, md: 2 }}>
              {recordFields.map((f) => (
                <Descriptions.Item key={f.name} label={compileText(f.title, translateField)}>
                  <span style={{ whiteSpace: "pre-line" }}>
                    {formatValue(snapshot.record[f.name], f, format)}
                  </span>
                </Descriptions.Item>
              ))}
            </Descriptions>
          </Card>
        )}
        {detail.mode === "items" && snapshot.items.length > 0 && (
          <Card size="small" title={t("Line items")}>
            <Table<SnapshotItem>
              size="small"
              rowKey="key"
              pagination={false}
              scroll={{ x: "max-content" }}
              dataSource={snapshot.items}
              columns={[
                ...itemFields.map((f) => ({
                  key: f.name,
                  title: compileText(f.title, translateField),
                  render: (_: unknown, row: SnapshotItem) =>
                    formatValue(row.values[f.name], f, format),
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
        {amendment && (
          <Card
            size="small"
            title={t("Changes in amendment R{{revision}}", { revision: amendment.revision })}
            data-testid="mhd-amendment-changes"
          >
            <AmendmentDiff api={api} requestId={detail.id} />
          </Card>
        )}
        {amendments.length > 0 && (
          <Card size="small" title={t("Amendments")}>
            <Table<AmendmentRow>
              size="small"
              rowKey="id"
              pagination={false}
              data-testid="mhd-amendments"
              dataSource={amendments}
              columns={[
                { title: t("Revision"), render: (_, a) => `R${a.revision}` },
                {
                  title: t("Status"),
                  render: (_, a) => (
                    <Tag color={AMENDMENT_STATUS[a.status].color}>
                      {t(AMENDMENT_STATUS[a.status].text)}
                      {a.status === "restored" && a.closedHow
                        ? ` (${t(CLOSED_HOW[a.closedHow] ?? a.closedHow)})`
                        : ""}
                    </Tag>
                  ),
                },
                { title: t("Reason"), render: (_, a) => <bdi>{a.reason}</bdi> },
                { title: t("Requested by"), render: (_, a) => a.actor?.name ?? "" },
                { title: t("Date"), render: (_, a) => dates.format(new Date(a.createdAt)) },
                {
                  title: t("Request"),
                  render: (_, a) =>
                    a.requestId === null ? (
                      "—"
                    ) : a.requestId === detail.id ? (
                      t("This request")
                    ) : (
                      <Link to={requestPath(a.requestId)}>{t("Open")}</Link>
                    ),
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
