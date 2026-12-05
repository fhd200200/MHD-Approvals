import { describe, expect, it, vi } from "vitest";
import type { ApprovalsApi, RequestDetail } from "../../api";
import {
  bulkItemKeys,
  dayRange,
  decideMany,
  DEFAULT_LIST_SETTINGS,
  normalizeSettings,
} from "../listSettings";

const detail = (over: Partial<RequestDetail> = {}) =>
  ({
    id: 1,
    mode: "items",
    status: "in_review",
    version: 3,
    permissions: { decidableItemKeys: ["7", "8"], canReturn: true, canWithdraw: false },
    ...over,
  }) as RequestDetail;

describe("list settings", () => {
  it("keeps the configured order and drops unknown or repeated values", () => {
    const s = normalizeSettings({
      views: ["all", "pending", "pending", "nope" as never],
      columns: ["status", "number"],
      pageSize: 50,
      search: false,
      bulk: true,
    });
    expect(s).toEqual({
      views: ["all", "pending"],
      columns: ["status", "number"],
      pageSize: 50,
      search: false,
      bulk: true,
    });
  });

  it("falls back to the defaults for missing, empty or invalid settings", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_LIST_SETTINGS);
    expect(normalizeSettings({ views: [], pageSize: 7 })).toEqual(DEFAULT_LIST_SETTINGS);
  });
});

describe("bulk decisions", () => {
  it("decides everything the reader may decide, or nothing when they cannot", () => {
    expect(bulkItemKeys(detail())).toEqual(["7", "8"]);
    expect(bulkItemKeys(detail({ mode: "record" }))).toBeUndefined();
    expect(bulkItemKeys(detail({ status: "approved" }))).toBeNull();
    expect(
      bulkItemKeys(
        detail({
          permissions: {
            decidableItemKeys: [],
            canReturn: false,
            canWithdraw: false,
            canCancel: false,
            canResubmit: false,
          },
        }),
      ),
    ).toBeNull();
  });

  it("decides each request with its current version, skipping and collecting failures", async () => {
    const details: Record<number, RequestDetail> = {
      1: detail({ id: 1, version: 3 }),
      2: detail({ id: 2, status: "approved" }),
      3: detail({ id: 3, version: 9 }),
    };
    const decide = vi.fn(async (id: number) => {
      if (id === 3) throw { status: 409, code: "STALE_REQUEST", message: "Changed" };
      return { id, status: "approved", version: 4 };
    });
    const api = {
      get: vi.fn(async (id: number) => details[id]),
      decide,
    } as unknown as ApprovalsApi;
    const result = await decideMany(api, [1, 2, 3], "reject", "No budget");
    expect(result).toEqual({
      done: [1],
      skipped: [2],
      failed: [{ id: 3, message: "Changed" }],
    });
    expect(decide).toHaveBeenCalledWith(1, 3, "reject", ["7", "8"], "No budget");
  });
});

describe("dayRange", () => {
  it("covers whole days in the reader's time zone", () => {
    const from = new Date(2026, 11, 1, 15, 30);
    const to = new Date(2026, 11, 3, 8);
    const range = dayRange(from, to);
    expect(new Date(range.submittedFrom!).getTime()).toBe(new Date(2026, 11, 1).getTime());
    expect(new Date(range.submittedTo!).getTime()).toBe(
      new Date(2026, 11, 3, 23, 59, 59, 999).getTime(),
    );
    expect(dayRange(null, null)).toEqual({});
  });
});
