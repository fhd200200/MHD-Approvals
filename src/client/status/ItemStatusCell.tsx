import { Tag } from "antd";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RequestDetail } from "../api";
import { NS } from "../locale";
import { CHANGED_EVENT, type RequestTarget } from "../review/useRecordRequest";
import { itemStatusOf, type RequestCache } from "./itemStatus";

/** A line item's status in the request shown by the page or popup. */
export function ItemStatusCell({
  cache,
  target,
  collectionName,
  itemKey,
}: {
  cache: RequestCache;
  target: RequestTarget;
  collectionName?: string;
  itemKey?: string | number;
}) {
  const { t } = useTranslation(NS);
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [version, setVersion] = useState(0);
  const { requestId, collectionName: parent, sourceKey } = target;

  useEffect(() => {
    const onChange = () => setVersion((v) => v + 1);
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CHANGED_EVENT, onChange);
  }, []);

  useEffect(() => {
    let live = true;
    void cache.get({ requestId, collectionName: parent, sourceKey }).then((d) => {
      if (live) setDetail(d);
    });
    return () => {
      live = false;
    };
  }, [cache, requestId, parent, sourceKey, version]);

  const view = itemStatusOf(detail, collectionName, itemKey);
  if (!view) return null;
  return (
    <Tag color={view.color} data-testid="mhd-item-status-tag">
      {t(view.text)}
    </Tag>
  );
}
