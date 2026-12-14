import { Alert, Empty, Space, Spin, Table, Tag, Typography } from "antd";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AmendmentDiff as Diff, ApiError, ApprovalsApi } from "../api";
import { NS } from "../locale";
import { compileText, formatValue, type FormatOptions } from "../requests/format";
import { CHANGED_EVENT } from "./useRecordRequest";
import { diffView, type DiffLineRow, type DiffView, type LineKind } from "./diff";

/** Backgrounds that read in light and dark themes. */
const BACKGROUND: Record<LineKind | "cell", string> = {
  added: "rgba(82, 196, 26, 0.14)",
  removed: "rgba(255, 77, 79, 0.14)",
  changed: "transparent",
  cell: "rgba(250, 173, 20, 0.22)",
};

const KIND_TAG: Record<LineKind, { color: string; text: string }> = {
  added: { color: "success", text: "Added" },
  removed: { color: "error", text: "Removed" },
  changed: { color: "warning", text: "Changed" },
};

/** The old value of a change: struck through. */
function Old({ children }: { children: React.ReactNode }) {
  return (
    <Typography.Text delete type="secondary" data-testid="mhd-diff-old">
      {children}
    </Typography.Text>
  );
}

/**
 * What an amendment changed: the record's fields (old struck through, then the new value),
 * and its lines, the added ones green, the removed ones red and struck through, and the
 * changed values yellow with the old value. Loads `amendmentDiff` for the request: the
 * amendment's request, or the approved request it reopened.
 */
export function AmendmentDiff({ api, requestId }: { api: ApprovalsApi; requestId: number }) {
  const { t, i18n } = useTranslation(NS);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      api.amendmentDiff(requestId).then(
        (d) => {
          if (!live) return;
          setDiff(d);
          setError(null);
        },
        (e: ApiError) => live && setError(e),
      );
    void load();
    window.addEventListener(CHANGED_EVENT, load);
    return () => {
      live = false;
      window.removeEventListener(CHANGED_EVENT, load);
    };
  }, [api, requestId]);

  if (error) return <Alert type="error" showIcon message={error.message} />;
  if (!diff) return <Spin />;

  const translateField = (text: string) =>
    i18n.t(text, { ns: ["lm-collections", "client", NS], nsMode: "fallback" }) as string;
  const format: FormatOptions = {
    t: translateField,
    locale: i18n.language,
    yes: t("Yes"),
    no: t("No"),
  };
  const view = diffView(diff);
  // From the old value to the new one, in the reading direction.
  const arrow = i18n.dir?.(i18n.language) === "rtl" ? "←" : "→";

  if (view.empty) {
    return (
      <Empty
        data-testid="mhd-diff-empty"
        description={t("Nothing you can see has changed from the approved version.")}
      />
    );
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }} data-testid="mhd-diff">
      {view.record.length > 0 && (
        <Table<DiffView["record"][number]>
          size="small"
          rowKey={(r) => r.field.name}
          pagination={false}
          data-testid="mhd-diff-record"
          dataSource={view.record}
          columns={[
            {
              title: t("Field"),
              render: (_, r) => compileText(r.field.title, translateField),
            },
            {
              title: t("Approved version"),
              render: (_, r) => <Old>{formatValue(r.before, r.field, format)}</Old>,
            },
            {
              title: t("New value"),
              render: (_, r) => (
                <span
                  style={{ background: BACKGROUND.cell, padding: "0 4px", borderRadius: 2 }}
                  data-testid="mhd-diff-new"
                >
                  {formatValue(r.after, r.field, format)}
                </span>
              ),
            },
          ]}
        />
      )}
      {view.lines.length > 0 && (
        <Table<DiffLineRow>
          size="small"
          rowKey={(r) => `${r.kind}-${r.key}`}
          pagination={false}
          scroll={{ x: "max-content" }}
          data-testid="mhd-diff-lines"
          dataSource={view.lines}
          onRow={(r) => ({
            style: { background: BACKGROUND[r.kind] },
            "data-kind": r.kind,
            "data-testid": "mhd-diff-line",
          })}
          columns={[
            {
              key: "kind",
              title: "",
              render: (_, r) => (
                <Tag color={KIND_TAG[r.kind].color}>{t(KIND_TAG[r.kind].text)}</Tag>
              ),
            },
            ...view.lineFields.map((f) => ({
              key: f.name,
              title: compileText(f.title, translateField),
              onCell: (r: DiffLineRow) => ({
                style: r.cells[f.name]?.changed ? { background: BACKGROUND.cell } : {},
              }),
              render: (_: unknown, r: DiffLineRow) => {
                const cell = r.cells[f.name];
                if (!cell) return null;
                const text = formatValue(cell.value, f, format);
                if (r.kind === "removed") return <Old>{text}</Old>;
                if (!cell.changed) return text;
                return (
                  <span data-testid="mhd-diff-changed-cell">
                    <Old>{formatValue(cell.before, f, format)}</Old> {arrow} {text}
                  </span>
                );
              },
            })),
          ]}
        />
      )}
    </Space>
  );
}
