import { describe, expect, it, vi } from "vitest";
import { StatusBatcher, type StatusEntry } from "../batcher";

const entry = (requestId: number) => ({ requestId, status: "in_review" as const });

describe("StatusBatcher", () => {
  it("sends one call per collection for lookups made together", async () => {
    const fetch = vi.fn(async (_c: string, keys: string[]) =>
      Object.fromEntries(keys.filter((k) => k !== "3").map((k) => [k, entry(Number(k))])),
    );
    const b = new StatusBatcher(fetch);
    const results = await Promise.all([
      b.get("orders", 1),
      b.get("orders", "2"),
      b.get("orders", 3),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("orders", ["1", "2", "3"]);
    expect(results).toEqual([entry(1), entry(2), null]);
  });

  it("caches until cleared, and splits large batches", async () => {
    const fetch = vi.fn<(c: string, k: string[]) => Promise<Record<string, never>>>(
      async () => ({}),
    );
    const b = new StatusBatcher(fetch, 2);
    await Promise.all([1, 2, 3].map((k) => b.get("orders", k)));
    expect(fetch.mock.calls.map((c) => c[1])).toEqual([["1", "2"], ["3"]]);
    await b.get("orders", 1);
    expect(fetch).toHaveBeenCalledTimes(2);
    b.clear();
    await b.get("orders", 1);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("asks again after a few seconds, so that others' decisions show", async () => {
    let now = 1000;
    let status: StatusEntry["status"] = "in_review";
    const fetch = vi.fn(async (_: string, keys: string[]) =>
      Object.fromEntries(keys.map((k) => [k, { requestId: 1, status }])),
    );
    const b = new StatusBatcher(fetch, 200, 5000, () => now);
    expect((await b.get("orders", 1))?.status).toBe("in_review");
    status = "approved";
    now += 4999;
    expect((await b.get("orders", 1))?.status).toBe("in_review");
    now += 1;
    expect((await b.get("orders", 1))?.status).toBe("approved");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("resolves to null when the call fails", async () => {
    const b = new StatusBatcher(async () => {
      throw new Error("down");
    });
    expect(await b.get("orders", 1)).toBeNull();
  });
});
