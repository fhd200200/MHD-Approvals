import type { NoticePayload } from "./effects";
import type { DeliveryResult, OutboxHandler } from "./outbox";

/** Where a notification links to: the request page served by the plugin's client. */
export const requestUrl = (requestId: number) => `/admin/mhd-approvals/requests/${requestId}`;

type Lang = "en" | "ar";

const STATUS: Record<Lang, Record<string, string>> = {
  en: { approved: "Approved", partially_approved: "Partially approved", rejected: "Rejected" },
  ar: { approved: "تم الاعتماد", partially_approved: "اعتماد جزئي", rejected: "مرفوض" },
};

/**
 * Notification text. It names the process and the request number only: the record's
 * title or values are never copied into a message, since a recipient's role may not
 * allow reading them.
 */
export function noticeMessage(
  payload: NoticePayload,
  lang: Lang,
): { title: string; content: string } {
  const ref = payload.number
    ? `${payload.processTitle} ${payload.number}`
    : lang === "ar"
      ? `${payload.processTitle} رقم ${payload.requestId}`
      : `${payload.processTitle} #${payload.requestId}`;
  const comment = payload.comment ? String(payload.comment) : "";
  switch (payload.notice) {
    case "task_assigned":
      return lang === "ar"
        ? { title: `مطلوب قرارك: ${ref}`, content: "يوجد طلب اعتماد بانتظار قرارك." }
        : {
            title: `Your approval is needed: ${ref}`,
            content: "An approval request is waiting for your decision.",
          };
    case "completed": {
      const status = STATUS[lang][payload.status ?? ""] ?? String(payload.status);
      const restored = payload.restored
        ? lang === "ar"
          ? "أُعيد السجل إلى نسخته المعتمدة."
          : "The record was set back to its approved version."
        : "";
      return {
        title: `${status}: ${ref}`,
        content:
          [comment, restored].filter(Boolean).join("\n") ||
          (lang === "ar" ? "اكتمل طلب الاعتماد." : "The approval request is complete."),
      };
    }
    case "returned":
      return lang === "ar"
        ? { title: `أُعيد إليك للتعديل: ${ref}`, content: comment || "أعاد المراجع الطلب إليك." }
        : {
            title: `Returned to you: ${ref}`,
            content: comment || "A reviewer returned the request to you.",
          };
    case "withdrawn":
      return lang === "ar"
        ? { title: `تم سحب الطلب: ${ref}`, content: "لم يعد مطلوبًا منك أي إجراء على هذا الطلب." }
        : {
            title: `Withdrawn: ${ref}`,
            content: "No action is needed from you on this request anymore.",
          };
    case "cancelled":
      return lang === "ar"
        ? { title: `تم إلغاء الاعتماد: ${ref}`, content: comment || "أُلغي اعتماد هذا الطلب." }
        : {
            title: `Approval cancelled: ${ref}`,
            content: comment || "The approval of this request was cancelled.",
          };
  }
}

/** The parts of the notification manager plugin this handler uses. */
export interface NotificationSender {
  sendNow(options: {
    channelName: string;
    message: Record<string, unknown>;
    triggerFrom: string;
    receivers: { type: "userId"; value: number[] };
  }): Promise<{ status?: string; reason?: string }>;
}

/**
 * Delivers a notice through the process's notification channel. The message carries
 * the fields used by the in-app channel (`title`, `content`, `options.url`) and by the
 * e-mail channel (`subject`, `contentType`, `text`).
 */
export function notificationHandler(
  sender: () => NotificationSender | null,
  language: () => string | undefined,
): OutboxHandler {
  return async (entry): Promise<DeliveryResult> => {
    const manager = sender();
    if (!manager) {
      return { status: "failed", reason: "The notification manager plugin is not enabled." };
    }
    const payload = entry.payload as NoticePayload;
    const userIds = payload.userIds.map(Number).filter((id) => Number.isSafeInteger(id));
    if (userIds.length === 0) return { status: "done" };
    const lang: Lang = language()?.toLowerCase().startsWith("ar") ? "ar" : "en";
    const { title, content } = noticeMessage(payload, lang);
    const result = await manager.sendNow({
      channelName: payload.channel,
      triggerFrom: "mhd-approvals",
      receivers: { type: "userId", value: userIds },
      message: {
        title,
        content,
        options: { url: requestUrl(payload.requestId) },
        subject: title,
        contentType: "text",
        text: content,
      },
    });
    if (result?.status === "failure") {
      return { status: "retry", reason: result.reason ?? "The channel failed to send." };
    }
    return { status: "done" };
  };
}
