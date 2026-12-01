import { describe, expect, it } from "vitest";
import type { SnapshotField } from "../../../shared/fields";
import { isBusinessField } from "../../../shared/fields";
import { compileText, formatValue, visibleFields } from "../format";

const t = (text: string) => (text === "Phone" ? "الهاتف" : text);
const opts = { t, locale: "en-US" };
const field = (over: Partial<SnapshotField>): SnapshotField => ({
  name: "f",
  title: "F",
  interface: "input",
  type: "string",
  ...over,
});

describe("field titles", () => {
  it("translates i18n templates and keeps plain titles", () => {
    expect(compileText('{{t("Phone")}}', t)).toBe("الهاتف");
    expect(compileText("{{t('Phone', { ns: 'x' })}}", t)).toBe("الهاتف");
    expect(compileText("Subcontractor code", t)).toBe("Subcontractor code");
  });
});

describe("formatValue", () => {
  it("shows empty values as a dash", () => {
    expect(formatValue(null, undefined, opts)).toBe("—");
    expect(formatValue("", undefined, opts)).toBe("—");
    expect(formatValue([], undefined, opts)).toBe("—");
  });

  it("shows choice labels instead of stored values, for one or many", () => {
    const f = field({
      interface: "multipleSelect",
      enum: [
        { value: "other", label: "Other" },
        { value: "civil", label: '{{t("Phone")}}' },
      ],
    });
    expect(formatValue(["other", "civil"], f, opts)).toBe("Other, الهاتف");
    expect(formatValue("other", { ...f, interface: "select" }, opts)).toBe("Other");
    expect(formatValue(["unknown"], f, opts)).toBe("unknown");
  });

  it("shows booleans as words and lists as text", () => {
    expect(formatValue(true, field({ interface: "checkbox" }), { ...opts, yes: "نعم" })).toBe(
      "نعم",
    );
    expect(formatValue(false, undefined, opts)).toBe("No");
    expect(formatValue(["Other"], undefined, opts)).toBe("Other");
  });

  it("formats dates without shifting date-only values", () => {
    expect(formatValue("2026-12-01", field({ interface: "date" }), opts)).toBe("Dec 1, 2026");
    expect(formatValue("2026-12-01T10:30:00.000Z", field({ interface: "datetime" }), opts)).toMatch(
      /Dec 1, 2026/,
    );
    expect(formatValue("not a date", field({ interface: "datetime" }), opts)).toBe("not a date");
  });

  it("formats numbers, keeping every digit of decimals", () => {
    expect(formatValue(1234.5, field({ interface: "number" }), opts)).toBe("1,234.5");
    expect(formatValue("1234567.125", field({ interface: "number" }), opts)).toBe("1,234,567.125");
    expect(formatValue(0.25, field({ interface: "percent" }), opts)).toBe("25%");
    expect(formatValue("0100", field({ interface: "phone" }), opts)).toBe("0100");
  });

  it("shows related records and attachments by their titles", () => {
    expect(formatValue({ key: 3, title: "ACME" }, field({ interface: "m2o" }), opts)).toBe("ACME");
    expect(formatValue({ key: 3, title: null }, field({ interface: "m2o" }), opts)).toBe("#3");
    expect(formatValue([{ filename: "a.pdf" }, { filename: "b.png" }], undefined, opts)).toBe(
      "a.pdf, b.png",
    );
    expect(formatValue({ a: 1 }, field({ interface: "json" }), opts)).toBe('{"a":1}');
  });

  it("shows rich text as plain text", () => {
    expect(
      formatValue("<p>Hello</p><p>A &amp; B</p>", field({ interface: "richText" }), opts),
    ).toBe("Hello\nA & B");
  });
});

describe("visibleFields", () => {
  it("uses the server's field list when there is one", () => {
    const fields = [field({ name: "code" })];
    expect(visibleFields(fields, [{ id: 1, code: "x" }])).toBe(fields);
  });

  it("hides the usual system fields when the server sends no list", () => {
    const names = visibleFields(undefined, [
      { id: 1, code: "x", createdAt: "", updatedById: 1, supplierId: 2, phone: "1" },
    ]).map((f) => f.name);
    expect(names).toEqual(["code", "phone"]);
  });
});

describe("isBusinessField", () => {
  it("keeps entered fields and drops keys, timestamps, authors and sort fields", () => {
    expect(isBusinessField({ name: "code", interface: "input" })).toBe(true);
    expect(isBusinessField({ name: "supplier", interface: "m2o", type: "belongsTo" })).toBe(true);
    expect(isBusinessField({ name: "id", interface: "id", primaryKey: true })).toBe(false);
    expect(isBusinessField({ name: "createdAt", interface: "createdAt" })).toBe(false);
    expect(isBusinessField({ name: "createdById", interface: null, isForeignKey: true })).toBe(
      false,
    );
    expect(isBusinessField({ name: "sort", type: "sort", interface: "sort" })).toBe(false);
    expect(isBusinessField({ name: "code", interface: "input", primaryKey: true })).toBe(false);
  });
});
