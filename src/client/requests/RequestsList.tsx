import { Alert, Table, Tabs, Tag } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { ApiError, ApprovalsApi, ListView, RequestRow } from "../api";
import { NS } from "../locale";
import { STATUS_COLOR } from "../review/logic";
import { CHANGED_EVENT } from "../review/useRecordRequest";
import { STATUS_TEXT } from "../submit/options";
import { requestPath } from "./paths";

const VIEWS: Array<{ key: ListView; label: string }> = [
  { key: "pending", label: "Waiting for me" },
  { key: "mine", label: "Submitted by me" },
  { key: "involved", label: "Involving me" },
  { key: "all", label: "All" },
];
const PAGE_SIZE = 20;

/** Approval requests by view (waiting for me, mine, reviewed, all), linking to each request. */
export function RequestsList({ api }: { api: ApprovalsApi }) {
  const { t, i18n } = useTranslation(NS);
  const navigate = useNavigate();
  const [view, setView] = useState<ListView>("pending");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ rows: RequestRow[]; count: number } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  // "All" needs the listAll permission; the tab is hidden once the server refuses it.
  const [canListAll, setCanListAll] = useState(true);

  const load = useCallback(async () => {
    try {
      setData(await api.list(view, page, PAGE_SIZE));
      setError(null);
    } catch (e) {
      const err = e as ApiError;
      if (view === "all" && err.code === "FORBIDDEN") {
        setCanListAll(false);
        setView("pending");
        return;
      }
      setError(err);
    }
  }, [api, view, page]);

  useEffect(() => {
    void load();
    const onChange = () => void load();
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CHANGED_EVENT, onChange);
  }, [load]);

  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div data-testid="mhd-requests-list">
      <Tabs
        activeKey={view}
        onChange={(key) => {
          setView(key as ListView);
          setPage(1);
          setData(null);
        }}
        items={VIEWS.filter((v) => v.key !== "all" || canListAll).map((v) => ({
          key: v.key,
          label: t(v.label),
        }))}
      />
      {error && (
        <Alert type="error" showIcon message={error.message} style={{ marginBottom: 12 }} />
      )}
      <Table<RequestRow>
        rowKey="id"
        size="middle"
        loading={data === null && !error}
        dataSource={data?.rows ?? []}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: data?.count ?? 0,
          showSizeChanger: false,
          onChange: setPage,
        }}
        onRow={(row) => ({
          onClick: () => navigate(requestPath(row.id)),
          style: { cursor: "pointer" },
        })}
        locale={{ emptyText: t("No requests.") }}
        columns={[
          {
            title: t("Request no."),
            dataIndex: "id",
            width: 110,
            render: (id: number) => `#${id}`,
          },
          { title: t("Title"), dataIndex: "title" },
          { title: t("Approval process"), dataIndex: "processTitle" },
          {
            title: t("Status"),
            dataIndex: "status",
            render: (_: unknown, row) => (
              <Tag color={STATUS_COLOR[row.status]}>{t(STATUS_TEXT[row.status])}</Tag>
            ),
          },
          {
            title: t("Current step"),
            dataIndex: "currentStepTitle",
            render: (v: string | null) => v ?? "—",
          },
          { title: t("Submitted by"), render: (_: unknown, row) => row.initiator.name },
          {
            title: t("Submitted at"),
            dataIndex: "createdAt",
            render: (v: string) => date.format(new Date(v)),
          },
        ]}
      />
    </div>
  );
}
