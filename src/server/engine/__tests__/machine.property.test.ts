import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  activeTier,
  decidableItems,
  decide,
  pendingReviewers,
  startRequest,
  stepOutcome,
  waitingReviewers,
  type EngineState,
  type FrozenStep,
} from "../index";

type Def = { agreement: "all" | "any" | "sequence"; reviewers: string[]; tierSize: number };

const stepsArb = fc.array(
  fc.record({
    agreement: fc.constantFrom("all" as const, "any" as const, "sequence" as const),
    reviewers: fc.uniqueArray(fc.constantFrom("u1", "u2", "u3", "u4"), {
      minLength: 1,
      maxLength: 4,
    }),
    // "sequence": the reviewers are cut into turns of this size.
    tierSize: fc.integer({ min: 1, max: 3 }),
  }),
  { minLength: 1, maxLength: 4 },
);

function tiersFor(d: Def): string[][] {
  const tiers: string[][] = [];
  for (let i = 0; i < d.reviewers.length; i += d.tierSize) {
    tiers.push(d.reviewers.slice(i, i + d.tierSize));
  }
  return tiers;
}

/** A random but always-valid reviewer action, chosen by the seed values. */
const choicesArb = fc.array(fc.record({ who: fc.nat(), take: fc.nat(), approve: fc.boolean() }), {
  minLength: 200,
  maxLength: 200,
});

function run(
  defs: Def[],
  itemCount: number,
  choices: Array<{ who: number; take: number; approve: boolean }>,
) {
  const steps: FrozenStep[] = defs.map((d, i) => ({
    id: `s${i}`,
    title: `s${i}`,
    agreement: d.agreement,
    reviewerIds: d.reviewers,
    ...(d.agreement === "sequence" ? { tiers: tiersFor(d) } : {}),
  }));
  let state: EngineState = startRequest(
    steps,
    Array.from({ length: itemCount }, (_, i) => `i${i}`),
  );
  const seenSteps = [state.currentStep];
  for (const choice of choices) {
    if (state.status !== "in_review") break;
    const reviewers = pendingReviewers(state);
    // In review there must always be someone who can act.
    expect(reviewers.length).toBeGreaterThan(0);
    const step = state.steps[state.currentStep]!;
    if (step.agreement === "sequence") {
      // Only one turn acts at a time; everyone after it waits, nobody before it is asked.
      const tier = activeTier(state);
      expect(reviewers.every((id) => step.tiers![tier]!.includes(id))).toBe(true);
      expect(waitingReviewers(state)).toEqual(step.tiers!.slice(tier + 1).flat());
      for (const id of waitingReviewers(state)) {
        expect(decidableItems(state, id)).toEqual([]);
        expect(() =>
          decide(state, { reviewerId: id, itemIds: [state.items[0]!.id], decision: "approve" }),
        ).toThrow();
      }
    } else {
      expect(waitingReviewers(state)).toEqual([]);
    }
    const reviewerId = reviewers[choice.who % reviewers.length]!;
    const open = decidableItems(state, reviewerId);
    expect(open.length).toBeGreaterThan(0);
    const itemIds = open.slice(0, (choice.take % open.length) + 1);
    state = decide(state, {
      reviewerId,
      itemIds,
      decision: choice.approve ? "approve" : "reject",
    }).state;
    seenSteps.push(state.currentStep);
  }
  return { state, seenSteps };
}

describe("engine invariants (property-based)", () => {
  it("always terminates with a status consistent with its items", () => {
    fc.assert(
      fc.property(stepsArb, fc.integer({ min: 1, max: 6 }), choicesArb, (defs, n, choices) => {
        const { state, seenSteps } = run(defs, n, choices);
        expect(state.status).not.toBe("in_review");
        expect(state.items.every((i) => i.status !== "pending")).toBe(true);
        const approved = state.items.filter((i) => i.status === "approved").length;
        const expected =
          approved === n ? "approved" : approved === 0 ? "rejected" : "partially_approved";
        expect(state.status).toBe(expected);
        // Steps only move forward, one at a time at most per settle chain.
        for (let i = 1; i < seenSteps.length; i++) {
          expect(seenSteps[i]!).toBeGreaterThanOrEqual(seenSteps[i - 1]!);
        }
        expect(pendingReviewers(state)).toEqual([]);
      }),
      { numRuns: 400 },
    );
  });

  it("an approved item passed every step; a rejected item failed exactly one", () => {
    fc.assert(
      fc.property(stepsArb, fc.integer({ min: 1, max: 6 }), choicesArb, (defs, n, choices) => {
        const { state } = run(defs, n, choices);
        for (const item of state.items) {
          const outcomes = state.steps.map((s, i) => stepOutcome(s, i, item.id, state.decisions));
          if (item.status === "approved") {
            expect(outcomes.every((o) => o === "approved")).toBe(true);
          } else {
            expect(outcomes.filter((o) => o === "rejected")).toHaveLength(1);
            const at = outcomes.indexOf("rejected");
            expect(outcomes.slice(0, at).every((o) => o === "approved")).toBe(true);
            expect(outcomes.slice(at + 1).every((o) => o === "pending")).toBe(true);
          }
        }
      }),
      { numRuns: 400 },
    );
  });

  it("in a sequence step, a turn decides an item only after every earlier turn approved it", () => {
    fc.assert(
      fc.property(stepsArb, fc.integer({ min: 1, max: 6 }), choicesArb, (defs, n, choices) => {
        const { state } = run(defs, n, choices);
        state.decisions.forEach((d, at) => {
          const step = state.steps[d.stepIndex]!;
          if (step.agreement !== "sequence") return;
          const tier = step.tiers!.findIndex((t) => t.includes(d.reviewerId));
          const before = state.decisions.slice(0, at);
          for (const earlier of step.tiers!.slice(0, tier).flat()) {
            expect(
              before.some(
                (e) =>
                  e.stepIndex === d.stepIndex &&
                  e.itemId === d.itemId &&
                  e.reviewerId === earlier &&
                  e.decision === "approve",
              ),
            ).toBe(true);
          }
        });
      }),
      { numRuns: 400 },
    );
  });

  it("never records two decisions by one reviewer for one item and step", () => {
    fc.assert(
      fc.property(stepsArb, fc.integer({ min: 1, max: 6 }), choicesArb, (defs, n, choices) => {
        const { state } = run(defs, n, choices);
        const keys = state.decisions.map((d) => `${d.stepIndex}|${d.itemId}|${d.reviewerId}`);
        expect(new Set(keys).size).toBe(keys.length);
      }),
      { numRuns: 200 },
    );
  });
});
