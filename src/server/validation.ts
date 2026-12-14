import { z } from "zod";
import { ApprovalError, LIMITS } from "./engine";
import { NUMBER_FORMAT_MAX, numberFormatError } from "../shared/numbering";

const name = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "Invalid name");
const path = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}(\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,3}$/, "Invalid field path");
const key = z.union([z.string().trim().min(1).max(100), z.number().int().safe()]);
const title = z.string().trim().min(1).max(200);
const comment = z.string().trim().max(LIMITS.maxCommentLength);
const recordId = z.coerce.number().int().positive();

const condition = z.object({
  field: path,
  operator: z.enum(["eq", "ne", "gt", "gte", "lt", "lte", "in", "notIn", "empty", "notEmpty"]),
  value: z
    .union([
      z.string().max(500),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(z.union([z.string().max(500), z.number()])).max(100),
    ])
    .optional(),
});

const step = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  title: z.string().trim().min(1).max(100),
  agreement: z.enum(["all", "any", "sequence"]),
  reviewerIds: z.array(key).max(LIMITS.maxReviewersPerStep).default([]),
  reviewerField: path.optional(),
  conditions: z.array(condition).max(10).default([]),
  /** Reviewers from the process's approval matrix (see `ApprovalService.matrixReviewers`). */
  fromMatrix: z.boolean().optional(),
  whenEmpty: z.enum(["fail", "skip"]).optional(),
});

/** Where a process finds its reviewers (see `ApprovalService.matrixReviewers`). */
const matrix = z
  .object({
    collectionName: name,
    userField: name,
    typeField: name.optional(),
    typeValue: z.union([z.string().trim().min(1).max(200), z.number()]).optional(),
    matches: z
      .array(z.object({ matrixField: name, recordField: name }).strict())
      .max(5)
      .default([]),
    activeField: name.optional(),
    orderField: name.optional(),
    /** Rows whose participation field equals `initiatorValue` list who may submit. */
    participationField: name.optional(),
    initiatorValue: z.union([z.string().trim().min(1).max(200), z.number()]).optional(),
  })
  .strict()
  .refine((m) => (m.typeField === undefined) === (m.typeValue === undefined), {
    message: "Choose both the document type field and its value.",
    path: ["typeValue"],
  })
  .refine((m) => (m.participationField === undefined) === (m.initiatorValue === undefined), {
    message: "Choose both the participation field and its initiator value.",
    path: ["initiatorValue"],
  });
export type ProcessMatrix = z.infer<typeof matrix>;

const fieldValue = z.union([z.string().trim().min(1).max(200), z.number()]);

/** A field that may still be written while the record (or its lines) is locked. */
const writableField = z
  .object({
    field: name,
    /** Only these values may be written; without them, any value. */
    values: z.array(fieldValue).min(1).max(50).optional(),
  })
  .strict();

/** Writes allowed on a locked record and on its lines (or items). */
const lockExceptions = z
  .object({
    record: z.array(writableField).max(30).default([]),
    lines: z.array(writableField).max(30).default([]),
  })
  .strict();
export type LockExceptions = z.infer<typeof lockExceptions>;

/** A field of the record that the plugin sets when a request ends this way. */
const resultField = z
  .object({
    when: z.enum(["approved", "cancelled"]),
    field: name,
    value: z.union([z.string().max(200), z.number(), z.boolean()]),
  })
  .strict();
export type ResultField = z.infer<typeof resultField>;

export const processInput = z
  .object({
    title,
    description: z.string().max(2000).optional(),
    collectionName: name,
    mode: z.enum(["record", "items"]),
    itemsField: name.optional(),
    titleField: name,
    initiators: z
      .object({
        userIds: z.array(key).max(500).default([]),
        roleNames: z.array(z.string().max(100)).max(50).default([]),
      })
      .default({ userIds: [], roleNames: [] }),
    steps: z.array(step).min(1).max(LIMITS.maxSteps),
    lockAfterApproval: z.boolean().default(true),
    /**
     * Mode "record": the lines saved with the record (a one-to-many field). They are locked
     * with the record, and an amendment stores and restores them.
     */
    linesField: name.optional(),
    /** Fields that may still be written while the record or its lines are locked. */
    lockExceptions: lockExceptions.optional(),
    /** Fields of the record the plugin sets when a request is approved or cancelled. */
    resultFields: z.array(resultField).max(4).optional(),
    notificationChannel: z.string().max(100).optional(),
    customPage: z.boolean().default(false),
    matrix: matrix.optional(),
    numberFormat: z
      .string()
      .trim()
      .max(NUMBER_FORMAT_MAX)
      .optional()
      .superRefine((value, ctx) => {
        const error = value ? numberFormatError(value) : null;
        if (error) ctx.addIssue({ code: "custom", message: error });
      }),
    /** A text or select field of the record that holds the latest request's status. */
    statusField: name.optional(),
    /** Mode "items": a text or select field of the items that holds each item's status. */
    itemStatusField: name.optional(),
    /** Refuse cancelling an approved request while records of this collection point to it. */
    cancelGuard: z.object({ collectionName: name, field: name }).strict().optional(),
    /**
     * Approved records may be amended (mode "record"): a whole-number field that counts
     * approved amendments, fields of the record that an amendment may not change, and
     * whether lines of the approved version may be removed (they may not, unless false).
     * `linesField` here is the setting's earlier place: read as the process's `linesField`.
     */
    amendment: z
      .object({
        linesField: name.optional(),
        revisionField: name.optional(),
        fixedFields: z.array(name).max(30).optional(),
        keepApprovedLines: z.boolean().optional(),
      })
      .strict()
      .optional(),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode === "items" && !value.itemsField) {
      ctx.addIssue({ code: "custom", path: ["itemsField"], message: "Choose the items field." });
    }
    if (value.mode !== "record" && value.linesField) {
      ctx.addIssue({
        code: "custom",
        path: ["linesField"],
        message: "Lines are for whole-record approvals; line items processes lock their items.",
      });
    }
    const earlier = value.amendment?.linesField;
    if (earlier && value.linesField && earlier !== value.linesField) {
      ctx.addIssue({
        code: "custom",
        path: ["amendment", "linesField"],
        message: "The amendment's lines field differs from the process's lines field.",
      });
    }
    const results = (value.resultFields ?? []).map((r) => `${r.when}:${r.field}`);
    if (new Set(results).size !== results.length) {
      ctx.addIssue({
        code: "custom",
        path: ["resultFields"],
        message: "Set each field once per result.",
      });
    }
    for (const [side, list] of Object.entries(value.lockExceptions ?? {})) {
      const fields = list.map((f) => f.field);
      if (new Set(fields).size !== fields.length) {
        ctx.addIssue({
          code: "custom",
          path: ["lockExceptions", side],
          message: "List each field once.",
        });
      }
    }
    const ids = value.steps.map((s) => s.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "Step ids must be unique." });
    }
    value.steps.forEach((s, i) => {
      if (s.reviewerIds.length === 0 && !s.reviewerField && !s.fromMatrix) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i],
          message: "Choose reviewers, a reviewer field, or the approval matrix.",
        });
      }
      if (s.fromMatrix && !value.matrix) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "fromMatrix"],
          message: "Set up the approval matrix of the process first.",
        });
      }
    });
    // Every such step would get the same reviewers: the matrix has no roles to tell them apart.
    if (value.steps.filter((s) => s.fromMatrix).length > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["steps"],
        message: "Only one step can take its reviewers from the approval matrix.",
      });
    }
  });
export type ProcessInput = z.infer<typeof processInput>;

export const saveProcessInput = z
  .object({ id: recordId.optional(), values: processInput })
  .strict();
export const idInput = z.object({ id: recordId }).strict();
export const setEnabledInput = z.object({ id: recordId, enabled: z.boolean() }).strict();

export const submitInput = z
  .object({ processId: recordId, sourceKey: key, comment: comment.optional() })
  .strict();

export const decideInput = z
  .object({
    requestId: recordId,
    version: z.number().int().positive(),
    decision: z.enum(["approve", "reject"]),
    itemKeys: z.array(key).min(1).max(LIMITS.maxItems).optional(),
    comment: comment.optional(),
  })
  .strict();

export const transitionInput = z
  .object({
    requestId: recordId,
    version: z.number().int().positive(),
    comment: comment.optional(),
  })
  .strict();

export const cancelInput = z
  .object({
    requestId: recordId,
    version: z.number().int().positive(),
    reason: comment,
  })
  .strict();

export const amendInput = z
  .object({
    requestId: recordId,
    version: z.number().int().positive(),
    reason: comment,
  })
  .strict();

export const discardAmendmentInput = z
  .object({ requestId: recordId, version: z.number().int().positive() })
  .strict();

export const amendmentDiffInput = z.object({ requestId: recordId }).strict();

export const getInput = z.object({ requestId: recordId }).strict();

export const listInput = z
  .object({
    view: z.enum(["pending", "mine", "involved", "all"]).default("pending"),
    status: z
      .array(
        z.enum([
          "in_review",
          "approved",
          "partially_approved",
          "rejected",
          "returned",
          "withdrawn",
          "cancelled",
        ]),
      )
      .max(7)
      .optional(),
    processId: recordId.optional(),
    // Matches the request number, the title (where the reader may see it) and the
    // initiator's name, ignoring case.
    search: z.string().trim().max(100).optional(),
    submittedFrom: z.string().datetime({ offset: true }).optional(),
    submittedTo: z.string().datetime({ offset: true }).optional(),
    page: z.number().int().min(1).max(10_000).default(1),
    pageSize: z.number().int().min(1).max(100).default(20),
  })
  .strict();

export const eligibilityInput = z.object({ collectionName: name, sourceKey: key }).strict();

export const statusesInput = z
  .object({ collectionName: name, sourceKeys: z.array(key).min(1).max(200) })
  .strict();

/** Parses input or throws a 400 that names the first offending field. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  throw new ApprovalError("INVALID_INPUT", `${where}${issue?.message ?? "Invalid input."}`, {
    issues: result.error.issues.slice(0, 10).map((i) => ({ path: i.path, message: i.message })),
  });
}
