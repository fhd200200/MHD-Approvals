import { describe, expect, it } from "vitest";
import type { AmendmentDiff } from "../../api";
import { diffView } from "../diff";

const f = (name: string) => ({ name, title: name, interface: "input", type: "string" });

const diff = (over: Partial<AmendmentDiff> = {}): AmendmentDiff => ({
  amendment: { id: 1, revision: 1, baseRequestId: 3, reason: "x", status: "open" },
  record: [],
  lines: null,
  fields: { record: [f("note"), f("total")], lines: [f("item"), f("qty"), f("price")] },
  ...over,
});

describe("diffView", () => {
  it("shows the record's changes with their field descriptions", () => {
    const view = diffView(diff({ record: [{ field: "total", before: "10", after: "12" }] }));
    expect(view.record).toEqual([{ field: f("total"), before: "10", after: "12" }]);
    expect(view.empty).toBe(false);
  });

  it("orders lines by key and marks changed values with their old value", () => {
    const view = diffView(
      diff({
        lines: {
          added: [{ key: "10", values: { item: "Bolt", qty: 4 } }],
          removed: [{ key: "2", values: { item: "Nut", qty: 1 } }],
          changed: [
            {
              key: "3",
              values: { item: "Pipe", qty: 5, price: "7.50" },
              changes: [{ field: "qty", before: 3, after: 5 }],
            },
          ],
        },
      }),
    );
    expect(view.lines.map((l) => [l.key, l.kind])).toEqual([
      ["2", "removed"],
      ["3", "changed"],
      ["10", "added"],
    ]);
    expect(view.lines[1]?.cells.qty).toEqual({ value: 5, changed: true, before: 3 });
    expect(view.lines[1]?.cells.item).toEqual({ value: "Pipe", changed: false });
    // Only the lines' fields that have a value, in the collection's order.
    expect(view.lineFields.map((x) => x.name)).toEqual(["item", "qty", "price"]);
  });

  it("leaves out line fields no shown line has", () => {
    const view = diffView(
      diff({ lines: { added: [{ key: "1", values: { item: "A" } }], removed: [], changed: [] } }),
    );
    expect(view.lineFields.map((x) => x.name)).toEqual(["item"]);
  });

  it("is empty when nothing the reader may see changed", () => {
    expect(diffView(diff()).empty).toBe(true);
    expect(diffView(diff({ lines: { added: [], removed: [], changed: [] } })).empty).toBe(true);
  });
});
