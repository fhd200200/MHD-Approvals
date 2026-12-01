import { ApprovalError } from "./errors";
import {
  LIMITS,
  type FrozenStep,
  type StepCondition,
  type StepDefinition,
  type UserId,
} from "./types";

type Data = Record<string, unknown>;

/** Reads a dot path; arrays along the path are flattened. */
export function readPath(record: unknown, path: string): unknown {
  let values: unknown[] = [record];
  for (const part of path.split(".")) {
    const next: unknown[] = [];
    for (const value of values) {
      if (value === null || value === undefined) continue;
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (item !== null && typeof item === "object" && part in item) {
          next.push((item as Data)[part]);
        }
      }
    }
    values = next;
  }
  if (values.length === 0) return undefined;
  if (values.length === 1 && !Array.isArray(values[0])) return values[0];
  return values.flat();
}

function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

function numeric(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** Compares numerically when both sides are numeric, otherwise as strings. */
function compare(left: unknown, right: unknown): number | undefined {
  if (isEmpty(left) || isEmpty(right)) return undefined;
  const a = numeric(left);
  const b = numeric(right);
  if (a !== undefined && b !== undefined) return a === b ? 0 : a < b ? -1 : 1;
  if (typeof left === "object" || typeof right === "object") return undefined;
  const x = String(left);
  const y = String(right);
  return x === y ? 0 : x < y ? -1 : 1;
}

export function matchesCondition(record: unknown, condition: StepCondition): boolean {
  const actual = readPath(record, condition.field);
  const expected = condition.value;
  switch (condition.operator) {
    case "empty":
      return isEmpty(actual);
    case "notEmpty":
      return !isEmpty(actual);
    case "in":
    case "notIn": {
      const list = Array.isArray(expected) ? expected : [expected];
      const found = list.some((candidate) => compare(actual, candidate) === 0);
      return condition.operator === "in" ? found : !found;
    }
    case "ne":
      return compare(actual, expected) !== 0;
    default: {
      const result = compare(actual, expected);
      if (result === undefined) return false;
      if (condition.operator === "eq") return result === 0;
      if (condition.operator === "gt") return result > 0;
      if (condition.operator === "gte") return result >= 0;
      if (condition.operator === "lt") return result < 0;
      return result <= 0;
    }
  }
}

/** Normalises a field value (id, `{ id }` object, or a list of those) to user ids. */
export function userIdsFrom(value: unknown): UserId[] {
  const values = Array.isArray(value) ? value : [value];
  const ids: UserId[] = [];
  for (const entry of values) {
    if (typeof entry === "string" || typeof entry === "number") {
      if (String(entry) !== "") ids.push(String(entry));
    } else if (entry !== null && typeof entry === "object" && "id" in entry) {
      const id = (entry as { id: unknown }).id;
      if (typeof id === "string" || typeof id === "number") ids.push(String(id));
    }
  }
  return ids;
}

/**
 * Resolves the configured steps against the submitted record and freezes them.
 * No matching step, or a matching step without reviewers, is an error — never an
 * automatic approval — unless that step is set to be skipped when nobody is found.
 * `matrix` holds the reviewers found in the approval matrix for each step id, grouped in
 * turns by the matrix's order (one group when the matrix has no order field).
 *
 * A "sequence" step takes its turns in this order: each fixed reviewer on their own (in
 * the step's order), then the reviewer field (one person: their own turn; several: one
 * turn together), then the matrix's turns. A reviewer listed twice keeps their first turn.
 */
export function resolveSteps(
  definitions: StepDefinition[],
  record: unknown,
  matrix: ReadonlyMap<string, UserId[][]> = new Map(),
): FrozenStep[] {
  if (definitions.length > LIMITS.maxSteps) {
    throw new ApprovalError(
      "TOO_MANY_STEPS",
      `A process can have at most ${LIMITS.maxSteps} steps.`,
    );
  }
  const steps: FrozenStep[] = [];
  for (const definition of definitions) {
    const applies = (definition.conditions ?? []).every((c) => matchesCondition(record, c));
    if (!applies) continue;
    const turns: UserId[][] = userIdsFrom(definition.reviewerIds ?? []).map((id) => [id]);
    if (definition.reviewerField) {
      turns.push(userIdsFrom(readPath(record, definition.reviewerField)));
    }
    turns.push(...(matrix.get(definition.id) ?? []));
    const ids = new Set<UserId>();
    const tiers: UserId[][] = [];
    for (const turn of turns) {
      const tier: UserId[] = [];
      for (const id of turn) {
        if (ids.has(id)) continue;
        ids.add(id);
        tier.push(id);
      }
      if (tier.length > 0) tiers.push(tier);
    }
    if (ids.size === 0) {
      if (definition.whenEmpty === "skip") continue;
      throw new ApprovalError(
        "NO_REVIEWERS",
        definition.matrixRoles?.length
          ? `Step "${definition.title}" has no reviewers: the approval matrix has no active row with ${definition.matrixRoles.join(" / ")} for this record.`
          : `Step "${definition.title}" has no reviewers for this record.`,
        { stepId: definition.id },
      );
    }
    if (ids.size > LIMITS.maxReviewersPerStep) {
      throw new ApprovalError(
        "TOO_MANY_REVIEWERS",
        `Step "${definition.title}" has more than ${LIMITS.maxReviewersPerStep} reviewers.`,
        { stepId: definition.id },
      );
    }
    steps.push({
      id: definition.id,
      title: definition.title,
      agreement: definition.agreement,
      reviewerIds: [...ids],
      ...(definition.agreement === "sequence" ? { tiers } : {}),
    });
  }
  if (steps.length === 0) {
    throw new ApprovalError("NO_MATCHING_STEPS", "No approval step applies to this record.");
  }
  return steps;
}
