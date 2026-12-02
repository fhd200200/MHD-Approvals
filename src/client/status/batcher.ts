import type { RequestStatus } from "../api";

/** How long a loaded status serves the cells of a table (they render together). */
export const STATUS_CACHE_MS = 5000;

export interface StatusEntry {
  requestId: number;
  status: RequestStatus;
}

type Fetch = (
  collectionName: string,
  sourceKeys: string[],
) => Promise<Record<string, StatusEntry | undefined>>;

/**
 * Collects the status lookups made while a table renders and sends them as one
 * `statuses` call per collection (at most `chunk` keys each). Results are cached
 * for a few seconds or until `clear()`, so that a table loaded later shows decisions
 * others made in the meantime; a failed call resolves its keys to null.
 */
export class StatusBatcher {
  private cache = new Map<string, { promise: Promise<StatusEntry | null>; at: number }>();
  private queue = new Map<string, Map<string, (entry: StatusEntry | null) => void>>();
  private scheduled = false;

  constructor(
    private readonly fetch: Fetch,
    private readonly chunk = 200,
    private readonly ttlMs = STATUS_CACHE_MS,
    private readonly now: () => number = Date.now,
  ) {}

  get(collectionName: string, sourceKey: string | number): Promise<StatusEntry | null> {
    const key = String(sourceKey);
    const id = `${collectionName}\u0000${key}`;
    const cached = this.cache.get(id);
    if (cached && this.now() - cached.at < this.ttlMs) return cached.promise;
    const promise = new Promise<StatusEntry | null>((resolve) => {
      let keys = this.queue.get(collectionName);
      if (!keys) this.queue.set(collectionName, (keys = new Map()));
      keys.set(key, resolve);
    });
    this.cache.set(id, { promise, at: this.now() });
    this.schedule();
    return promise;
  }

  /** Forgets cached results (after an approval action). */
  clear() {
    this.cache.clear();
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      const queue = this.queue;
      this.queue = new Map();
      for (const [collectionName, keys] of queue) {
        const all = [...keys.keys()];
        for (let i = 0; i < all.length; i += this.chunk) {
          void this.send(collectionName, all.slice(i, i + this.chunk), keys);
        }
      }
    }, 0);
  }

  private async send(
    collectionName: string,
    sourceKeys: string[],
    resolvers: Map<string, (entry: StatusEntry | null) => void>,
  ) {
    let result: Record<string, StatusEntry | undefined> = {};
    try {
      result = await this.fetch(collectionName, sourceKeys);
    } catch {
      // Shown as "no status"; the record's own popup reports errors.
    }
    for (const key of sourceKeys) resolvers.get(key)?.(result[key] ?? null);
  }
}
