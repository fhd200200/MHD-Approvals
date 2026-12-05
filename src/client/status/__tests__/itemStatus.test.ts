import { describe, expect, it, vi } from "vitest";
import type { ApprovalsApi, RequestDetail } from "../../api";
import { itemStatusOf, RequestCache, targetKey } from "../itemStatus";

const detail = (over: Partial<RequestDetail> = {}) =>
  ({
    id: 5,
    mode: "items",
    status: "in_review",
    itemsCollection: "lines",
    items: [
      { key: "1", status: "approved" },
      { key: "2", status: "rejected" },
      { key: "3", status: "pending" },
    ],
    ...over,
  }) as RequestDetail;

describe("itemStatusOf", () => {
  it("shows each item's status", () => {
    expect(itemStatusOf(detail(), "lines", 1)).toEqual({ text: "Approved", color: "success" });
    expect(itemStatusOf(detail(), "lines", "2")?.text).toBe("Rejected");
    expect(itemStatusOf(detail(), "lines", 3)?.text).toBe("Pending");
  });

  it("shows nothing for rows that are not items of the request", () => {
    expect(itemStatusOf(detail(), "lines", 9)).toBeNull();
    expect(itemStatusOf(detail(), "other", 1)).toBeNull();
    expect(itemStatusOf(detail({ mode: "record" }), "lines", 1)).toBeNull();
    expect(itemStatusOf(null, "lines", 1)).toBeNull();
    expect(itemStatusOf(detail(), "lines", undefined)).toBeNull();
  });

  it("shows a returned or withdrawn request on undecided items", () => {
    expect(itemStatusOf(detail({ status: "returned" }), "lines", 3)?.text).toBe("Returned");
    expect(itemStatusOf(detail({ status: "withdrawn" }), "lines", 3)?.text).toBe("Withdrawn");
    expect(itemStatusOf(detail({ status: "returned" }), "lines", 1)?.text).toBe("Approved");
  });

  it("shows every item of a cancelled request as cancelled", () => {
    for (const key of [1, 2, 3]) {
      expect(itemStatusOf(detail({ status: "cancelled" }), "lines", key)?.text).toBe("Cancelled");
    }
  });
});

describe("RequestCache", () => {
  it("loads a request once for every cell, until cleared", async () => {
    const get = vi.fn(async (id: number) => detail({ id }));
    const eligibility = vi.fn(async () => ({
      latest: { id: 7, status: "in_review" },
      processes: [],
    }));
    const cache = new RequestCache({ get, eligibility } as unknown as ApprovalsApi);
    const target = { collectionName: "orders", sourceKey: 4 };
    const [a, b] = await Promise.all([cache.get(target), cache.get(target)]);
    expect(a?.id).toBe(7);
    expect(b).toBe(a);
    expect(eligibility).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);

    expect((await cache.get({ requestId: 5 }))?.id).toBe(5);
    cache.clear();
    await cache.get(target);
    expect(eligibility).toHaveBeenCalledTimes(2);
  });

  it("loads again after a few seconds, so that others' decisions show", async () => {
    let now = 1000;
    let status = "pending";
    const get = vi.fn(async (id: number) =>
      detail({ id, items: [{ key: "1", status }] } as Partial<RequestDetail>),
    );
    const cache = new RequestCache({ get } as unknown as ApprovalsApi, 5000, () => now);
    const show = async () => itemStatusOf(await cache.get({ requestId: 5 }), "lines", 1)?.text;
    expect(await show()).toBe("Pending");
    // Another reviewer approves; the same table still shows its first answer.
    status = "approved";
    now += 4999;
    expect(await show()).toBe("Pending");
    expect(get).toHaveBeenCalledTimes(1);
    // The record is opened again later: loaded afresh.
    now += 1;
    expect(await show()).toBe("Approved");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("resolves to null without a target, a request or access", async () => {
    const cache = new RequestCache({
      get: vi.fn(async () => {
        throw { status: 404, code: "NOT_FOUND", message: "x" };
      }),
      eligibility: vi.fn(async () => ({ latest: null, processes: [] })),
    } as unknown as ApprovalsApi);
    expect(await cache.get({})).toBeNull();
    expect(await cache.get({ collectionName: "orders", sourceKey: 1 })).toBeNull();
    expect(await cache.get({ requestId: 3 })).toBeNull();
    expect(targetKey({ requestId: 3 })).toBe("id:3");
  });
});
