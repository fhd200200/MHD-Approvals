import type { SnapshotField } from "../../shared/fields";

/** Translates a text the way NocoBase stores it: plain, or `{{t("Text")}}`. */
export type Translate = (text: string) => string;

const TEMPLATE = /^\s*\{\{\s*t\(\s*(["'])(.+?)\1\s*(?:,[^)]*)?\)\s*\}\}\s*$/;

/** A field title or choice label as configured, translated when it is an i18n template. */
export function compileText(text: string, t: Translate): string {
  const match = TEMPLATE.exec(text);
  const key = match?.[2];
  return key ? t(key) : text;
}

const DATE_ONLY = new Set(["date", "dateOnly"]);
const DATE_TIME = new Set(["datetime", "datetimeNoTz", "createdAt", "updatedAt", "unixTimestamp"]);
const NUMERIC = new Set(["number", "integer", "percent"]);

export interface FormatOptions {
  t: Translate;
  /** BCP 47 language, e.g. "en-US" or "ar-EG". */
  locale?: string;
  /** Text for true/false (defaults to "Yes"/"No" through `t`). */
  yes?: string;
  no?: string;
}

const EMPTY = "—";

function formatDate(value: unknown, withTime: boolean, locale?: string): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  // A date without time ("2026-12-01") is shown as it is stored: no time zone shift.
  if (!withTime && typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-").map(Number) as [number, number, number];
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(
      new Date(Date.UTC(y, m - 1, d)),
    );
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(
    locale,
    withTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" },
  ).format(date);
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function truncate(text: string, max = 300): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** One snapshot value as readable text, using the field's kind and choices. */
export function formatValue(
  value: unknown,
  field: SnapshotField | undefined,
  options: FormatOptions,
): string {
  const { t, locale } = options;
  if (value === null || value === undefined || value === "") return EMPTY;
  if (Array.isArray(value) && value.length === 0) return EMPTY;

  const choices = field?.enum;
  if (choices?.length) {
    const label = (v: unknown) => {
      const choice = choices.find((c) => c.value === v || String(c.value) === String(v));
      return choice ? compileText(choice.label, t) : String(v);
    };
    return Array.isArray(value) ? value.map(label).join(", ") : label(value);
  }

  if (typeof value === "boolean")
    return value ? (options.yes ?? t("Yes")) : (options.no ?? t("No"));

  const kind = field?.interface ?? "";
  if (DATE_ONLY.has(kind) || DATE_TIME.has(kind)) {
    const text = formatDate(value, DATE_TIME.has(kind), locale);
    if (text) return text;
  }
  if (kind === "percent" && typeof value === "number") {
    return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(
      value,
    );
  }
  if (typeof value === "number") {
    return NUMERIC.has(kind) || kind === ""
      ? new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(value)
      : String(value);
  }
  if (typeof value === "string") {
    if (/^-?\d+(\.\d+)?$/.test(value) && NUMERIC.has(kind)) {
      // Decimals come back as strings: keep every digit, add grouping only.
      const [whole, fraction] = value.split(".") as [string, string | undefined];
      const grouped = new Intl.NumberFormat(locale).format(BigInt(whole));
      const separator =
        new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === "decimal")?.value ??
        ".";
      return fraction === undefined ? grouped : `${grouped}${separator}${fraction}`;
    }
    return truncate(kind === "richText" ? stripHtml(value) : value);
  }
  if (Array.isArray(value)) {
    if (value.every((v) => ["string", "number", "boolean"].includes(typeof v))) {
      return value.map((v) => formatValue(v, undefined, options)).join(", ");
    }
    // Attachments and other lists of objects: their names or titles.
    const names = value.map((v) => titleOf(v)).filter((v): v is string => !!v);
    if (names.length === value.length) return truncate(names.join(", "));
  }
  if (typeof value === "object") {
    const title = titleOf(value);
    if (title) return title;
    return truncate(JSON.stringify(value), 120);
  }
  return String(value);
}

/** The title of a related record (`{ key, title }`) or a named object (attachments). */
function titleOf(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  for (const k of ["title", "name", "filename", "label"]) {
    if (typeof v[k] === "string" && v[k]) return v[k] as string;
    if (typeof v[k] === "number") return String(v[k]);
  }
  if ("key" in v && v.key !== null && v.key !== undefined) return `#${String(v.key)}`;
  return null;
}

/**
 * The fields to show for a snapshot. With field descriptions from the server, they say
 * which and in what order; an older server sends none, so every key is shown by name,
 * except the usual system fields.
 */
export function visibleFields(
  described: SnapshotField[] | undefined,
  values: Array<Record<string, unknown>>,
): SnapshotField[] {
  if (described) return described;
  const names = [...new Set(values.flatMap((v) => Object.keys(v)))];
  return names
    .filter((n) => !LIKELY_SYSTEM.test(n))
    .map((name) => ({ name, title: name, interface: null, type: "unknown" }));
}

const LIKELY_SYSTEM = /^(id|createdAt|updatedAt|createdById|updatedById|sort|.+Id)$/;
