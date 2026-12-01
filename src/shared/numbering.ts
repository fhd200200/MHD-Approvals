/**
 * Request numbers from a per-process format such as `LPO-{YYYY}-{seq:5}`.
 *
 * Tokens: `{seq}` or `{seq:N}` (the sequence, zero-padded to N digits; required, once),
 * `{YYYY}`, `{YY}`, `{MM}` (the submission's year and month). The sequence restarts
 * when the period the format shows changes: yearly with a year token, monthly with a
 * month token too, never without one.
 */
export const NUMBER_FORMAT_MAX = 60;
const TOKEN = /\{(seq(?::(\d{1,2}))?|YYYY|YY|MM)\}/g;
const LITERAL = /^[\p{L}\p{N} _\-/.#]*$/u;

/** Why a format is invalid, or null when it is valid. */
export function numberFormatError(format: string): string | null {
  if (format.length === 0 || format.length > NUMBER_FORMAT_MAX) {
    return `Use 1 to ${NUMBER_FORMAT_MAX} characters.`;
  }
  const tokens = [...format.matchAll(TOKEN)];
  const seq = tokens.filter((t) => t[1]?.startsWith("seq"));
  if (seq.length !== 1) return "Use {seq} (or {seq:5} for 5 digits) exactly once.";
  const digits = seq[0]?.[2];
  if (digits !== undefined && (Number(digits) < 1 || Number(digits) > 12)) {
    return "The number of digits must be between 1 and 12.";
  }
  const rest = format.replace(TOKEN, "");
  if (/\{|\}/.test(rest)) return "Unknown token: use {seq}, {YYYY}, {YY} or {MM}.";
  if (!LITERAL.test(rest)) return "Use letters, digits, spaces and - _ / . # around the tokens.";
  return null;
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** The counter period of a format at a date: "", "2026" or "2026-12". */
export function numberPeriod(format: string, date: Date): string {
  const year = /\{(YYYY|YY)\}/.test(format);
  const month = /\{MM\}/.test(format);
  if (month) return `${date.getFullYear()}-${pad(date.getMonth() + 1, 2)}`;
  return year ? String(date.getFullYear()) : "";
}

/** The request number for a sequence value at a date. */
export function formatNumber(format: string, seq: number, date: Date): string {
  return format.replace(TOKEN, (_all, token: string, digits?: string) => {
    if (token.startsWith("seq")) return pad(seq, digits ? Number(digits) : 1);
    if (token === "YYYY") return String(date.getFullYear());
    if (token === "YY") return pad(date.getFullYear() % 100, 2);
    return pad(date.getMonth() + 1, 2);
  });
}

/** How a request is named to people: its number, or `#<id>` when it has none. */
export function requestLabel(request: { id: number | string; number?: string | null }): string {
  return request.number ? request.number : `#${request.id}`;
}
