import { describe, expect, it } from "vitest";
import { diffVersions, sameStored } from "../amendments";

describe("sameStored", () => {
  it.each([
    ["10.00", 10, true],
    ["10.00", "10.0", true],
    ["10.5", "10.50", true],
    [null, null, true],
    [null, 0, false],
    ["a", "b", false],
    ["2026-01-01T00:00:00.000Z", new Date("2026-01-01T00:00:00Z"), true],
    [{ a: 1 }, { a: 1 }, true],
    [true, true, true],
    [1, 2, false],
  ])("%j and %j: %s", (a, b, same) => {
    expect(sameStored(a, b)).toBe(same);
  });
});

describe("diffVersions", () => {
  const lines = (rows: Array<{ key: string; values: Record<string, unknown> }>) => ({
    collectionName: "lines",
    foreignKey: "orderId",
    parentValue: "1",
    rows,
  });

  it("lists changed values, and lines added, removed and changed", () => {
    const diff = diffVersions(
      {
        record: { total: "100.00", note: "a" },
        lines: lines([
          { key: "1", values: { qty: 1, price: "5.00" } },
          { key: "2", values: { qty: 2, price: "1.00" } },
        ]),
      },
      {
        record: { total: 100, note: "b", added: 1 },
        lines: lines([
          { key: "1", values: { qty: 3, price: 5 } },
          { key: "3", values: { qty: 4, price: 2 } },
        ]),
      },
    );
    // A column only one side has (a field added since) is not a change.
    expect(diff.record).toEqual([{ column: "note", before: "a", after: "b" }]);
    expect(diff.lines?.added.map((l) => l.key)).toEqual(["3"]);
    expect(diff.lines?.removed.map((l) => l.key)).toEqual(["2"]);
    expect(diff.lines?.changed).toEqual([
      {
        key: "1",
        values: { qty: 3, price: 5 },
        changes: [{ column: "qty", before: 1, after: 3 }],
      },
    ]);
  });

  it("has no lines without a lines field", () => {
    expect(diffVersions({ record: {}, lines: null }, { record: {}, lines: null }).lines).toBeNull();
  });
});
