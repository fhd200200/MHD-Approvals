import { describe, expect, it } from "vitest";
import type { Eligibility } from "../../api";
import { reasonText, submitChoices } from "../options";

const p = (id: number, canSubmit: boolean, reason: string | null = null) => ({
  id,
  title: `P${id}`,
  canSubmit,
  reason,
});
const e = (...processes: Eligibility["processes"]): Eligibility => ({ latest: null, processes });

describe("submitChoices", () => {
  it("reports that no process is set up", () => {
    const c = submitChoices(e());
    expect(c.available).toEqual([]);
    expect(c.blocked).toBe("No enabled approval process applies to these records.");
    expect(c.defaultId).toBeNull();
  });

  it("preselects the only available process", () => {
    const c = submitChoices(e(p(1, true), p(2, false, "NOT_ELIGIBLE")));
    expect(c.available).toEqual([{ id: 1, title: "P1" }]);
    expect(c.unavailable).toEqual([{ id: 2, title: "P2", reason: reasonText("NOT_ELIGIBLE") }]);
    expect(c.defaultId).toBe(1);
    expect(c.blocked).toBeNull();
  });

  it("does not preselect when several are available", () => {
    expect(submitChoices(e(p(1, true), p(2, true))).defaultId).toBeNull();
  });

  it("shows a shared reason once", () => {
    const c = submitChoices(e(p(1, false, "SUBMISSION_ACTIVE"), p(2, false, "SUBMISSION_ACTIVE")));
    expect(c.blocked).toBe("This record is already in review.");
  });

  it("prefers a reason about the record itself", () => {
    const c = submitChoices(e(p(1, false, "SUBMISSION_ACTIVE"), p(2, false, "NOT_ELIGIBLE")));
    expect(c.blocked).toBe("This record is already in review.");
  });

  it("gives a general reason when they differ", () => {
    const c = submitChoices(e(p(1, false, "NOT_ELIGIBLE"), p(2, false, "RESUBMIT_NOT_ALLOWED")));
    expect(c.blocked).toBe("None of the approval processes can be used for this record.");
  });

  it("has a fallback for unknown codes", () => {
    expect(reasonText("SOMETHING_NEW")).toBe("This process cannot be used for this record.");
  });
});
