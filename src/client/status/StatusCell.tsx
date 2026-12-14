import { Tag } from "antd";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { NS } from "../locale";
import { RECORD_STATUS_COLOR } from "../review/logic";
import { CHANGED_EVENT } from "../review/useRecordRequest";
import { RECORD_STATUS_TEXT } from "../submit/options";
import type { StatusBatcher, StatusEntry } from "./batcher";

/** A record's latest approval status as a tag (empty when it was never submitted). */
export function StatusCell({
  batcher,
  collectionName,
  sourceKey,
}: {
  batcher: StatusBatcher;
  collectionName?: string;
  sourceKey?: string | number;
}) {
  const { t } = useTranslation(NS);
  const [entry, setEntry] = useState<StatusEntry | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const onChange = () => setVersion((v) => v + 1);
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CHANGED_EVENT, onChange);
  }, []);

  useEffect(() => {
    if (!collectionName || sourceKey === undefined || sourceKey === null) return;
    let live = true;
    void batcher.get(collectionName, sourceKey).then((e) => live && setEntry(e));
    return () => {
      live = false;
    };
  }, [batcher, collectionName, sourceKey, version]);

  if (!entry) return null;
  return (
    <Tag color={RECORD_STATUS_COLOR[entry.status]} data-testid="mhd-status-tag">
      {t(RECORD_STATUS_TEXT[entry.status])}
    </Tag>
  );
}
