import {
  Alert,
  App,
  Button,
  DatePicker,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { ApiError, ApprovalsApi, ListView, RequestRow, RequestStatus } from "../api";
import { NS } from "../locale";
import { STATUS_COLOR } from "../review/logic";
import { CHANGED_EVENT, notifyChanged } from "../review/useRecordRequest";
import { STATUS_TEXT } from "../submit/options";
import { requestLabel } from "../../shared/numbering";
import {
  dayRange,
  decideMany,
  DEFAULT_LIST_SETTINGS,
  LIST_VIEWS,
  type ListColumn,
  type ListSettings,
} from "./listSettings";
import { requestPath } from "./paths";

const STATUSES = Object.keys(STATUS_TEXT) as RequestStatus[];

interface Filters {
  search: string;
  status: RequestStatus[];
  range: [Date | null, Date | null] | null;
}
const NO_FILTERS: Filters = { search: "", status: [], range: null };

/**
 * The user's approval requests by view (waiting for me, submitted, involving me, all),
 * searchable, linking to each request. Tabs, columns, page size, search and bulk
 * decisions follow the block's settings.
 */
export function RequestsList({
  api,
  settings = DEFAULT_LIST_SETTINGS,
}: {
  api: ApprovalsApi;
  settings?: ListSettings;
}) {
  const { t, i18n } = useTranslation(NS);
  const navigate = useNavigate();
  const { message } = App.useApp();
  // "All" needs the listAll permission; the tab is hidden once the server refuses it.
  const [canListAll, setCanListAll] = useState(true);
  const allowed = settings.views.filter((v) => v !== "all" || canListAll);
  // Only "All" configured, for a reader without listAll: show their pending requests.
  const views: ListView[] = allowed.length ? allowed : ["pending"];
  const [view, setView] = useState<ListView>(views[0] ?? "pending");
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [searchText, setSearchText] = useState("");
  const [data, setData] = useState<{ rows: RequestRow[]; count: number } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [bulk, setBulk] = useState<"approve" | "reject" | null>(null);
  const [comment, setComment] = useState("");
  const [running, setRunning] = useState(false);

  // The open tab must be one of the configured tabs.
  useEffect(() => {
    if (!views.includes(view) && views[0]) setView(views[0]);
  }, [views, view]);

  const load = useCallback(async () => {
    try {
      setData(
        await api.list({
          view,
          page,
          pageSize: settings.pageSize,
          search: filters.search,
          status: filters.status,
          ...dayRange(filters.range?.[0], filters.range?.[1]),
        }),
      );
      setError(null);
    } catch (e) {
      const err = e as ApiError;
      if (view === "all" && err.code === "FORBIDDEN") {
        setCanListAll(false);
        return;
      }
      setError(err);
    }
  }, [api, view, page, settings.pageSize, filters]);

  useEffect(() => {
    void load();
    const onChange = () => void load();
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CHANGED_EVENT, onChange);
  }, [load]);

  const applyFilters = (next: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...next }));
    setPage(1);
    setSelected([]);
  };

  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const columns = useMemo(() => {
    const all: Record<ListColumn, ColumnsType<RequestRow>[number]> = {
      number: {
        key: "number",
        title: t("Request no."),
        width: 150,
        render: (_: unknown, row) => requestLabel(row),
      },
      title: { key: "title", title: t("Title"), dataIndex: "title" },
      process: { key: "process", title: t("Approval process"), dataIndex: "processTitle" },
      status: {
        key: "status",
        title: t("Status"),
        render: (_: unknown, row) => (
          <Tag color={STATUS_COLOR[row.status]}>{t(STATUS_TEXT[row.status])}</Tag>
        ),
      },
      currentStep: {
        key: "currentStep",
        title: t("Current step"),
        render: (_: unknown, row) => row.currentStepTitle ?? "—",
      },
      initiator: {
        key: "initiator",
        title: t("Submitted by"),
        render: (_: unknown, row) => row.initiator.name,
      },
      createdAt: {
        key: "createdAt",
        title: t("Submitted at"),
        render: (_: unknown, row) => date.format(new Date(row.createdAt)),
      },
      completedAt: {
        key: "completedAt",
        title: t("Completed at"),
        render: (_: unknown, row) =>
          row.completedAt ? date.format(new Date(row.completedAt)) : "—",
      },
    };
    return settings.columns.map((c) => all[c]);
  }, [settings.columns, t, date]);

  const bulkEnabled = settings.bulk && view === "pending";

  const runBulk = async () => {
    if (!bulk) return;
    setRunning(true);
    try {
      const result = await decideMany(api, selected, bulk, comment.trim() || undefined);
      for (const id of result.done) notifyChanged(id);
      const text = t("{{done}} done, {{skipped}} skipped, {{failed}} failed.", {
        done: result.done.length,
        skipped: result.skipped.length,
        failed: result.failed.length,
      });
      const firstFailure = result.failed[0];
      if (firstFailure) void message.warning(`${text} ${firstFailure.message}`);
      else void message.success(text);
      setBulk(null);
      setComment("");
      setSelected([]);
      await load();
    } finally {
      setRunning(false);
    }
  };

  return (
    <div data-testid="mhd-requests-list">
      <Tabs
        activeKey={view}
        onChange={(key) => {
          setView(key as ListView);
          setPage(1);
          setSelected([]);
          setData(null);
        }}
        items={views.map((key) => ({
          key,
          label: t(LIST_VIEWS.find((v) => v.key === key)?.label ?? key),
        }))}
      />
      {settings.search && (
        <Space wrap style={{ marginBottom: 12 }} data-testid="mhd-requests-filters">
          <Input.Search
            allowClear
            data-testid="mhd-requests-search"
            placeholder={t("Request no., title or submitted by")}
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              if (!e.target.value) applyFilters({ search: "" });
            }}
            onSearch={(value) => applyFilters({ search: value })}
            style={{ width: 300 }}
          />
          <Select<RequestStatus[]>
            mode="multiple"
            allowClear
            data-testid="mhd-requests-status"
            placeholder={t("Status")}
            value={filters.status}
            onChange={(status) => applyFilters({ status })}
            options={STATUSES.map((s) => ({ value: s, label: t(STATUS_TEXT[s]) }))}
            style={{ minWidth: 200 }}
          />
          <DatePicker.RangePicker
            allowEmpty={[true, true]}
            data-testid="mhd-requests-dates"
            placeholder={[t("Submitted from"), t("Submitted to")]}
            onChange={(range) =>
              applyFilters({
                range: range ? [range[0]?.toDate() ?? null, range[1]?.toDate() ?? null] : null,
              })
            }
          />
        </Space>
      )}
      {bulkEnabled && selected.length > 0 && (
        <Space style={{ marginBottom: 12, display: "flex" }} data-testid="mhd-bulk-bar">
          <span>{t("{{count}} selected", { count: selected.length })}</span>
          <Button type="primary" onClick={() => setBulk("approve")} data-testid="mhd-bulk-approve">
            {t("Approve selected")}
          </Button>
          <Button danger onClick={() => setBulk("reject")} data-testid="mhd-bulk-reject">
            {t("Reject selected")}
          </Button>
        </Space>
      )}
      {error && (
        <Alert type="error" showIcon message={error.message} style={{ marginBottom: 12 }} />
      )}
      <Table<RequestRow>
        rowKey="id"
        size="middle"
        loading={data === null && !error}
        dataSource={data?.rows ?? []}
        scroll={{ x: "max-content" }}
        rowSelection={
          bulkEnabled
            ? {
                selectedRowKeys: selected,
                onChange: (keys) => setSelected(keys.map(Number)),
              }
            : undefined
        }
        pagination={{
          current: page,
          pageSize: settings.pageSize,
          total: data?.count ?? 0,
          showSizeChanger: false,
          onChange: setPage,
        }}
        onRow={(row) => ({
          onClick: () => navigate(requestPath(row.id)),
          style: { cursor: "pointer" },
        })}
        locale={{ emptyText: t("No requests.") }}
        columns={columns}
      />
      <Modal
        open={bulk !== null}
        title={t(bulk === "reject" ? "Reject selected" : "Approve selected")}
        okText={t(bulk === "reject" ? "Reject" : "Approve")}
        okButtonProps={{
          danger: bulk === "reject",
          disabled: bulk === "reject" && !comment.trim(),
          loading: running,
          "data-testid": "mhd-bulk-list-confirm",
        }}
        onOk={() => void runBulk()}
        onCancel={() => !running && setBulk(null)}
        destroyOnClose
      >
        <p>
          {t("Everything you may decide on {{count}} requests will be decided.", {
            count: selected.length,
          })}
        </p>
        <Input.TextArea
          rows={3}
          maxLength={2000}
          value={comment}
          data-testid="mhd-bulk-list-comment"
          placeholder={t(bulk === "reject" ? "Reason (required)" : "Comment (optional)")}
          onChange={(e) => setComment(e.target.value)}
        />
      </Modal>
    </div>
  );
}
