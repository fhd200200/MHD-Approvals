import { afterEach, describe, expect, it, vi } from "vitest";
import { LockGuards } from "../guards";

/** The cached list of collections used by a process (see `LockGuards.isBound`). */
type Probe = { isBound(name: string, transaction?: unknown): Promise<boolean> };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function guards(load: (transaction?: unknown) => Promise<Set<string>>) {
  const g = new LockGuards({} as never, {} as never, load as never);
  return { g, probe: g as unknown as Probe };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("lock guard: collections used by a process", () => {
  it("loads once for concurrent writes, in the first writer's transaction", async () => {
    const load = vi.fn(async () => new Set(["orders"]));
    const { probe } = guards(load);
    const answers = await Promise.all([
      probe.isBound("orders", "t1"),
      probe.isBound("orders", "t2"),
      probe.isBound("notes", "t3"),
    ]);
    expect(answers).toEqual([true, true, false]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("t1");
  });

  it("answers from an expired list while it reloads in the background", async () => {
    vi.useFakeTimers();
    const next = deferred<Set<string>>();
    const load = vi
      .fn<(transaction?: unknown) => Promise<Set<string>>>()
      .mockResolvedValueOnce(new Set(["orders"]))
      .mockReturnValueOnce(next.promise);
    const { probe } = guards(load);
    expect(await probe.isBound("orders")).toBe(true);
    vi.advanceTimersByTime(11_000);
    // Expired: answered at once from the old list; the reload is not awaited.
    expect(await probe.isBound("orders", "t")).toBe(true);
    expect(await probe.isBound("tickets", "t")).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith(undefined);
    next.resolve(new Set(["orders", "tickets"]));
    await next.promise;
    await Promise.resolve();
    expect(await probe.isBound("tickets")).toBe(true);
  });

  it("guards a collection marked by a submission at once, even during a load", async () => {
    const first = deferred<Set<string>>();
    const load = vi.fn(() => first.promise);
    const { g, probe } = guards(load);
    const pending = probe.isBound("tickets");
    // A submission on a process the load does not include yet.
    g.markBound(["tickets"]);
    first.resolve(new Set(["orders"]));
    expect(await pending).toBe(true);
    expect(await probe.isBound("tickets")).toBe(true);
  });

  it("drops a load that started before an invalidation", async () => {
    const stale = deferred<Set<string>>();
    const load = vi
      .fn<(transaction?: unknown) => Promise<Set<string>>>()
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(new Set(["orders", "tickets"]));
    const { g, probe } = guards(load);
    const before = probe.isBound("tickets");
    g.invalidate(); // A process was added meanwhile.
    stale.resolve(new Set(["orders"]));
    await before;
    expect(await probe.isBound("tickets")).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps a submission's collections guarded when a reload reads an older snapshot", async () => {
    vi.useFakeTimers();
    const load = vi
      .fn<(transaction?: unknown) => Promise<Set<string>>>()
      .mockResolvedValueOnce(new Set(["orders"]))
      // A transaction that started before the "tickets" process was committed.
      .mockResolvedValue(new Set(["orders"]));
    const { g, probe } = guards(load);
    expect(await probe.isBound("orders")).toBe(true);
    g.markBound(["tickets"]); // A submission locks a ticket.
    vi.advanceTimersByTime(5);
    g.invalidate(); // Then the cache is dropped, and reloaded from the old snapshot.
    expect(await probe.isBound("tickets", "old-snapshot")).toBe(true);
    g.invalidate();
    expect(await probe.isBound("tickets")).toBe(true);
  });
});
