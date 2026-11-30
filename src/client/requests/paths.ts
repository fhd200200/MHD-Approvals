/** Route of the request page; server notifications link here (`requestUrl`). */
export const REQUEST_ROUTE = "/admin/mhd-approvals/requests/:id";

export const requestPath = (id: number) => `/admin/mhd-approvals/requests/${id}`;

/** The request id in a path parameter, or null when it is not a positive integer. */
export function parseRequestId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** A snapshot value as short text for the request page. */
export function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "✓" : "✗";
  if (typeof value === "object") {
    const json = JSON.stringify(value);
    return json.length > 120 ? `${json.slice(0, 117)}…` : json;
  }
  return String(value);
}
