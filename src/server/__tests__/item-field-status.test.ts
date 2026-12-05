import { describe, expect, it } from "vitest";
import { itemFieldStatus } from "../status-field";

describe("item status field value", () => {
  it.each([
    ["in_review", "pending", "in_review"],
    ["in_review", "approved", "approved"],
    ["in_review", "rejected", "rejected"],
    ["approved", "approved", "approved"],
    ["partially_approved", "rejected", "rejected"],
    ["rejected", "rejected", "rejected"],
    ["returned", "pending", "returned"],
    ["returned", "rejected", "rejected"],
    ["withdrawn", "pending", "withdrawn"],
    ["withdrawn", "rejected", "rejected"],
    ["cancelled", "approved", "cancelled"],
    ["cancelled", "rejected", "cancelled"],
  ] as const)("request %s, item %s: %s", (request, item, expected) => {
    expect(itemFieldStatus(request, item)).toBe(expected);
  });
});
