import { describe, expect, it } from "vitest";
import { formatNumber, numberFormatError, numberPeriod, requestLabel } from "../numbering";

const dec = new Date(2026, 11, 1);

describe("request number formats", () => {
  it("accepts formats with one sequence", () => {
    for (const f of ["LPO-{seq:5}", "PR-{YYYY}-{seq:4}", "{YY}{MM}/{seq}", "طلب {seq:3}"]) {
      expect(numberFormatError(f), f).toBeNull();
    }
  });

  it("rejects formats without exactly one sequence, unknown tokens or odd characters", () => {
    expect(numberFormatError("LPO-")).toMatch(/seq/);
    expect(numberFormatError("{seq}-{seq}")).toMatch(/seq/);
    expect(numberFormatError("A-{seq:0}")).toMatch(/digits/);
    expect(numberFormatError("A-{DD}-{seq}")).toMatch(/Unknown/);
    expect(numberFormatError("<b>{seq}")).toMatch(/letters/);
    expect(numberFormatError("")).not.toBeNull();
  });

  it("formats the sequence and the date", () => {
    expect(formatNumber("LPO-{seq:5}", 12, dec)).toBe("LPO-00012");
    expect(formatNumber("PR-{YYYY}-{seq:4}", 7, dec)).toBe("PR-2026-0007");
    expect(formatNumber("{YY}{MM}/{seq}", 123, dec)).toBe("2612/123");
    expect(formatNumber("X{seq:2}", 1234, dec)).toBe("X1234");
  });

  it("restarts the sequence per year or month when the format shows them", () => {
    expect(numberPeriod("LPO-{seq:5}", dec)).toBe("");
    expect(numberPeriod("PR-{YYYY}-{seq}", dec)).toBe("2026");
    expect(numberPeriod("PR-{YY}{MM}-{seq}", dec)).toBe("2026-12");
  });

  it("names a request by its number, else by its id", () => {
    expect(requestLabel({ id: 4, number: "LPO-00004" })).toBe("LPO-00004");
    expect(requestLabel({ id: 4, number: null })).toBe("#4");
  });
});
