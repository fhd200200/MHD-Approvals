import { describe, expect, it } from "vitest";
import { requestUrl } from "../../../server/notifications";
import { parseRequestId, requestPath, REQUEST_ROUTE } from "../paths";

describe("request paths", () => {
  it("matches the links in server notifications", () => {
    expect(requestPath(42)).toBe(requestUrl(42));
    expect(REQUEST_ROUTE.replace(":id", "42")).toBe(requestUrl(42));
  });

  it("accepts only positive integer ids", () => {
    expect(parseRequestId("42")).toBe(42);
    expect(parseRequestId("0")).toBeNull();
    expect(parseRequestId("4x")).toBeNull();
    expect(parseRequestId(undefined)).toBeNull();
  });
});
