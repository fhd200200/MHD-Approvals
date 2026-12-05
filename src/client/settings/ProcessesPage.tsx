import { Alert, App, Button, Card, Popconfirm, Space, Switch, Table, Tag } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, ApprovalsApi, Metadata, ProcessRow } from "../api";
import { NS } from "../locale";
import { ProcessEditor } from "./ProcessEditor";

/** Settings page: the list of approval processes, with create, edit, enable and delete. */
export function ProcessesPage({ api }: { api: ApprovalsApi }) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const [rows, setRows] = useState<ProcessRow[] | null>(null);
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [editing, setEditing] = useState<ProcessRow | "new" | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, meta] = await Promise.all([api.listProcesses(), api.metadata()]);
      setRows(list);
      setMetadata(meta);
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      message.success(t(done));
      await load();
    } catch (e) {
      message.error((e as ApiError).message ?? t("Something went wrong."));
    }
  };

  const collectionTitle = (name: string) =>
    metadata?.collections.find((c) => c.name === name)?.title ?? name;

  return (
    <Card
      title={t("Approval processes")}
      extra={
        <Button
          type="primary"
          disabled={!metadata}
          onClick={() => setEditing("new")}
          data-testid="mhd-add-process"
        >
          {t("Add process")}
        </Button>
      }
    >
      {error && (
        <Alert type="error" showIcon message={error.message} style={{ marginBottom: 16 }} />
      )}
      <Table<ProcessRow>
        rowKey="id"
        loading={rows === null && !error}
        dataSource={rows ?? []}
        pagination={false}
        locale={{ emptyText: t("No approval processes yet.") }}
        columns={[
          { title: t("Title"), dataIndex: "title" },
          { title: t("Collection"), dataIndex: "collectionName", render: collectionTitle },
          {
            title: t("Mode"),
            dataIndex: "mode",
            render: (mode: string) => (
              <Tag>{mode === "items" ? t("Line items") : t("Whole record")}</Tag>
            ),
          },
          { title: t("Steps"), dataIndex: "steps", render: (steps: unknown[]) => steps.length },
          {
            title: t("Enabled"),
            dataIndex: "enabled",
            render: (enabled: boolean, row) => (
              <Switch
                size="small"
                checked={enabled}
                onChange={(checked) => act(() => api.setProcessEnabled(row.id, checked), "Saved.")}
              />
            ),
          },
          {
            title: t("Actions"),
            key: "actions",
            render: (_, row) => (
              <Space>
                <Button type="link" onClick={() => setEditing(row)}>
                  {t("Edit")}
                </Button>
                <Popconfirm
                  title={t("Delete this process?")}
                  description={t(
                    "A process that has requests cannot be deleted. Disable it instead.",
                  )}
                  onConfirm={() => act(() => api.deleteProcess(row.id), "Deleted.")}
                >
                  <Button type="link" danger>
                    {t("Delete")}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      {editing && metadata && (
        <ProcessEditor
          api={api}
          metadata={metadata}
          process={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onMetadataChanged={load}
          onSaved={() => {
            setEditing(null);
            message.success(t("Saved."));
            void load();
          }}
        />
      )}
    </Card>
  );
}
