import { describe, expect, it } from "vitest";
import { SubmitForApprovalInstruction } from "../workflow";

describe("Submit for approval node settings", () => {
  const node = new SubmitForApprovalInstruction({} as never, () => ({}) as never);

  it("accepts an empty node, as the canvas creates it", () => {
    expect(node.validateConfig({})).toBeNull();
  });

  it("accepts a process id or a variable", () => {
    expect(node.validateConfig({ processId: 3 })).toBeNull();
    expect(node.validateConfig({ processId: "3" })).toBeNull();
    expect(node.validateConfig({ processId: "{{$context.request.processId}}" })).toBeNull();
  });

  it("rejects a process id that is neither", () => {
    expect(node.validateConfig({ processId: "abc" })).toHaveProperty("processId");
    expect(node.validateConfig({ processId: -1 })).toHaveProperty("processId");
  });
});
