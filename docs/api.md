# API reference

All actions belong to the `mhdApprovals` resource and take a JSON body:

```
POST /api/mhdApprovals:<action>
{ ...values }
```

Every action requires a signed-in user. Input is validated strictly: unknown keys are rejected. Errors return the usual NocoBase error body with a stable `code`:

```json
{
  "errors": [
    {
      "message": "This request changed since you opened it. Reload and try again.",
      "code": "STALE_REQUEST"
    }
  ]
}
```

## Participant actions

| Action             | Values                                                                                                                                 | Result                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `submit`           | `processId`, `sourceKey`, `comment?`                                                                                                   | `{ id, status, version }`                                                    |
| `decide`           | `requestId`, `version`, `decision` (`approve`/`reject`), `itemKeys?`, `comment?`                                                       | `{ id, status, version }`                                                    |
| `return`           | `requestId`, `version`, `comment`                                                                                                      | `{ id, status, version }`                                                    |
| `withdraw`         | `requestId`, `version`, `comment?`                                                                                                     | `{ id, status, version }`                                                    |
| `cancel`           | `requestId`, `version`, `reason` (requires the **pm.mhd-approvals.cancel** snippet; see [Cancelling](#cancelling-an-approved-request)) | `{ id, status, version }`                                                    |
| `requestAmendment` | `requestId`, `version`, `reason` (requires the **pm.mhd-approvals.amend** snippet; see [Amending](#amending-an-approved-record))       | `{ id, status, version, amendment }`                                         |
| `discardAmendment` | `requestId` (the approved request), `version`                                                                                          | `{ id, status, version }`                                                    |
| `amendmentDiff`    | `requestId` (the approved request or the amendment's request)                                                                          | `{ amendment, record, lines, fields }`                                       |
| `get`              | `requestId`                                                                                                                            | Full request: steps, items, decisions, events, snapshot, `permissions`       |
| `list`             | `view` (`pending`/`mine`/`involved`/`all`), `status?[]`, `processId?`, `search?`, `submittedFrom?`, `submittedTo?`, `page`, `pageSize` | NocoBase list: `data` rows and `meta.count`                                  |
| `eligibility`      | `collectionName`, `sourceKey`                                                                                                          | Latest request and, per enabled process, `canSubmit` and `reason`            |
| `statuses`         | `collectionName`, `sourceKeys[]` (≤ 200)                                                                                               | `{ [sourceKey]: { requestId, status } }`, only for records the user can view |

Rules:

- `decide` with `reject` and `return` require a comment.
- Line-item requests require `itemKeys`; whole-record requests take none.
- `version` must equal the request's current version. Any change increments it, so a double click or an outdated screen gets `STALE_REQUEST` (409).
- `get` returns `permissions: { decidableItemKeys, canReturn, canWithdraw, canCancel, canResubmit, canAmend, canDiscardAmendment }`. Clients show actions from this and never re-implement the rules.
- `get` returns `snapshot: { record, items: [{ key, values }], fields: { record, items } }` — the values captured at submission, limited to the fields and items the reader may view now. A related record (belongs to / has one, when its collection has a title field) is captured as `{ key, title }` and kept only when the reader may read that title field and that related record (its collection's data scope). `fields` lists the values worth showing, in the collection's order: `{ name, title, interface, type, enum? }` for business fields only (no primary key, foreign keys, timestamps, created/updated by or sort fields; the items' link back to the record is left out). `title` is the field's configured title, which may be an i18n template such as `{{t("Name")}}`.
- `get` returns each step's `reviewers` as `{ id, name, task, tier? }`: `task` is `pending`, `waiting` (a later turn of a `sequence` step), `done`, `cancelled` or `null`; `tier` is the reviewer's turn in a `sequence` step (from 0).
- `get` leaves the process's status field and the amendment's revision field out of the `snapshot` record, because the plugin writes them and they are not part of the document. This also applies to requests stored before 1.0.0-beta.16.
- `get` returns `itemsField`, the process's line items association (mode `items`; otherwise `null`).
- `list` returns only requests whose source record the reader can view now; `meta.count` counts only those. Collections the reader views without a data scope are filtered in the query; records of a collection with a data scope are checked by key.
- `list` `search` matches, ignoring case, the request number (or `#<id>`), the initiator's name, and the title only on requests whose title field the reader may read (a hidden title cannot be probed). The text is matched as is: `%` and `_` are not wildcards. `submittedFrom` / `submittedTo` are ISO date-times bounding the submission time.
- `get` and `list` return `number`: the request number from the process's `numberFormat`, or `null` (clients show `#<id>`).
- `title` is `#<sourceKey>` when the reader may not view the process's title field.
- `eligibility` and `statuses` answer only for business collections (created in the Collection Manager): for any other name, including internal or unknown ones, they return `{ latest: null, processes: [] }` and `{}`.
- A user who is not a participant (and has neither `listAll` nor the cancel snippet) gets `NOT_FOUND` (404), so the request's existence is not revealed.

## Administration actions

Require the **pm.mhd-approvals.configure** snippet.

| Action              | Values                                                                       |
| ------------------- | ---------------------------------------------------------------------------- |
| `listProcesses`     | —                                                                            |
| `getProcess`        | `id`                                                                         |
| `saveProcess`       | `id?`, `values` (process definition)                                         |
| `setProcessEnabled` | `id`, `enabled`                                                              |
| `deleteProcess`     | `id` (only when the process has no requests)                                 |
| `backfillStatus`    | `id` (a process with a `statusField` or an `itemStatusField`)                |
| `lockApproved`      | `id` (a process with `lockAfterApproval`; see [Record locks](#record-locks)) |
| `metadata`          | — (collections, fields, users, roles for the editor)                         |

The **pm.mhd-approvals.listAll** snippet enables `list` with `view: "all"`, and reading any request whose source record the user can view.

The **pm.mhd-approvals.cancel** snippet enables `cancel`, and reading any request whose source record the user can view (to cancel it).

The **pm.mhd-approvals.amend** snippet enables `requestAmendment`, and reading any request whose source record the user can view (to amend it).

## Process definition

```json
{
  "title": "Purchase order",
  "collectionName": "orders",
  "mode": "items",
  "itemsField": "lines",
  "titleField": "code",
  "initiators": { "userIds": [], "roleNames": ["staff"] },
  "steps": [
    { "id": "manager", "title": "Manager", "agreement": "all", "reviewerField": "manager" },
    {
      "id": "finance",
      "title": "Finance",
      "agreement": "any",
      "reviewerIds": ["7", "8"],
      "conditions": [{ "field": "total", "operator": "gte", "value": 10000 }]
    }
  ],
  "lockAfterApproval": true,
  "customPage": false,
  "enabled": true
}
```

- `mode`: `items` (decide per line item through a one-to-many association) or `record` (the whole record).
- `initiators`: empty lists mean any user who can view the record. Not used when the approval matrix lists the initiators (see `participationField` below).
- Step `agreement`: `all` (every reviewer must approve; one rejection rejects), `any` (one approval passes; all must reject) or `sequence` (every reviewer must approve, in turn; one rejection rejects).
- `sequence`: the reviewers are grouped in turns, frozen on the request at submission. Each fixed reviewer (`reviewerIds`) is a turn of their own, in the list's order; then the reviewer field (one person: their own turn; several: one turn together); then the approval matrix's rows by `orderField` (the process editor offers number fields, like an "Approval Order" integer; a text or date field set through the API is sorted as the database sorts it, so `"10"` comes before `"2"`; equal values share a turn, rows without a value come last; without `orderField` all rows are one turn). A reviewer listed twice keeps their first turn. A turn starts when every reviewer of the turns before it has decided every item still pending; a rejected item is not passed on. Reviewers of a later turn get a `waiting` task (they see the request in `involved`, not in `pending`, and are not notified); it becomes `pending`, with the "approval needed" notification, when their turn comes. Deciding or returning before one's turn fails with `NOT_YOUR_TURN` (409).
- Step conditions: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `notIn`, `empty`, `notEmpty`. A step applies when all its conditions match.
- Steps and reviewers are frozen on each request at submission.
- `numberFormat`: request numbers, e.g. `"LPO-{YYYY}-{seq:5}"` → `LPO-2026-00001`. Tokens: `{seq}` or `{seq:N}` (required, once; zero-padded to N digits), `{YYYY}`, `{YY}`, `{MM}`. The sequence is per process and restarts when the period the format shows changes (yearly with a year token, monthly with a month token). It is taken under a row lock in the submission's transaction, so numbers are consecutive and a failed submission does not use one. A resubmitted request keeps the number of the request it replaces. Without a format, requests have no number. Notifications and the workflow trigger (`request.number`) use it.
- `matrix` (optional): an **approval matrix**, a business collection that lists who reviews what, e.g. per project:

  ```json
  {
    "collectionName": "approvalMatrix",
    "typeField": "approvalType",
    "typeValue": "LPO",
    "matches": [{ "matrixField": "project", "recordField": "project" }],
    "userField": "user",
    "activeField": "isActive",
    "orderField": "approvalOrder",
    "participationField": "participation",
    "initiatorValue": "initiator"
  }
  ```

  A step with `"fromMatrix": true` takes as reviewers the users of the matrix rows that are of the process's document type (`typeField` = `typeValue`), active (`activeField` true), equal to the record on every `matches` pair (plain values, or a belongs-to field's foreign key; JSON and list fields are refused, and a record value that is not text, a number, a boolean or a date matches no row), and not initiator rows; in `orderField` order. At most one step of a process may take its reviewers from the matrix (`INVALID_INPUT`): two would get the same people. The matrix is read with the system's rights when the request is submitted, and the reviewers are frozen on the request like any other. The fields are checked when the process is saved (`INVALID_PROCESS`). Processes saved before 1.0.0-beta.7, whose steps chose rows by role (`matrixRoles`, with the matrix's `roleField`), are read as `fromMatrix` steps without the role, by every action including `getProcess` and `listProcesses`; a save stores the new shape.

  Initiators from the matrix (`participationField` and `initiatorValue`, both or neither): the rows that concern the record (same document type, active, matching fields) whose participation field equals `initiatorValue` list who may submit it, by their user field; any of them may. A record without such a row cannot be submitted (`NOT_ELIGIBLE`). The process's fixed `initiators` are then not used, and these rows never review (only rows with another or no participation value do). `eligibility` checks this per record.

- Step `whenEmpty`: `"fail"` (default: the submission is refused with `NO_REVIEWERS`) or `"skip"` (a step that finds nobody, from any reviewer source, is left out; at least one step must remain).
- `customPage`: when `true`, the request page (`/admin/mhd-approvals/requests/<id>`) shows a page designed in the UI editor for this process instead of the built-in one. See [Request page](#request-page).

- `linesField` (optional, record mode only): a has-many field of the record pointing to another business collection (its lines). The lines are locked with the record, and saved and restored with it in an amendment. See [Record locks](#record-locks).
- `lockExceptions` (optional): `{ "record": [{ "field": "notes" }, { "field": "status", "values": ["closed", "cancelled"] }], "lines": [{ "field": "received_qty" }] }`, the fields still writable on a locked record and on its locked lines (items in mode `items`), each with an optional list of the only values it may take. At most 30 a side. A field must be a plain field or a many-to-one field (its foreign key) of that collection, not a key, sensitive, a formula, the link to the record, or a field the plugin writes (status, item status, revision); `values` only on plain fields (`INVALID_PROCESS`).
- `resultFields` (optional): `[{ "when": "approved", "field": "status", "value": "approved" }, { "when": "cancelled", "field": "status", "value": "cancelled" }]`, a plain field of the record set to a value when a request (or an amendment's request) is approved, or an approved request is cancelled. Written like the status field: in the same transaction, through the repository (workflows run), passing the record lock. At most 4, one per `when` and field.
- `cancelGuard` (optional): `{ "collectionName": "receipts", "field": "order" }`. `field` must be a many-to-one field of another business collection that points to the process's collection by its primary key (`INVALID_PROCESS` otherwise). See [Cancelling](#cancelling-an-approved-request).

`notificationChannel` names a channel from **Notification manager**; saving a process with a channel that does not exist fails with `INVALID_PROCESS`. `metadata` lists the available channels (`notificationChannels: [{ name, title, type }]`).

## Request page

`/admin/mhd-approvals/requests/<id>` is where notifications and the "Approval requests" block lead. `get` returns `processId` and `customPage` with the request.

- **Built-in** (`customPage: false`): status, actions, the submitted values, the line items with their status, and the timeline. Values are labelled with the collection's field titles and shown readably (choice labels, yes/no, dates, numbers, related records' titles); system fields are not shown.
- **Designed** (`customPage: true`): a NocoBase page, one per process, opened for the request's record the way a record's popup is (its view's `inputArgs` carry `collectionName`, `filterByTk` and `mhdRequestId`). Turn on the UI editor on any request of the process and add blocks: **Details → Current record**, sub-tables, and the **Approval actions** / **Approval timeline** blocks, which show that request. The page is stored as a `ChildPageModel` under the flow model `mhd-approvals-process-<processId>-page`, created the first time the page is opened in the UI editor.
- **Default layout:** while the page has no blocks, the UI editor shows **Create the default page**. It adds, as the "Add block" menu would: **Approval actions**; **Details** of the current record (`resourceSettings.init.filterByTk = "{{ctx.view.inputArgs.filterByTk}}"`) with the collection's business fields; for mode `items`, a **Table** of the `itemsField` association (`associationName`, `sourceId`) with the items' business fields, the **Item status** column and **Approve selected** / **Reject selected**; and **Approval timeline**. Everything is saved under the page, so users without UI-editor rights see it.
- A designed page reads the record as it is now; the built-in page shows the values captured at submission. With `lockAfterApproval`, they are the same while the request is in review and after approval.

## Notifications

When a process has a `notificationChannel`, the plugin sends:

| When                                    | To                                          | Title (English)                                                 |
| --------------------------------------- | ------------------------------------------- | --------------------------------------------------------------- |
| A step starts (submission or next step) | The step's reviewers                        | `Your approval is needed: <process> #<id>`                      |
| The request completes                   | The initiator                               | `Approved` / `Partially approved` / `Rejected: <process> #<id>` |
| A reviewer returns the request          | The initiator                               | `Returned to you: <process> #<id>`                              |
| The initiator withdraws the request     | Reviewers whose task was cancelled          | `Withdrawn: <process> #<id>`                                    |
| An approved request is cancelled        | The initiator and the reviewers who decided | `Approval cancelled: <process> #<id>`, with the reason          |

- The person who acted is not notified of their own action, except of a task it gives them: a reviewer who submits their own request, or who is also a reviewer of the next step, is told the request waits for them.
- Without a `notificationChannel` nothing is sent. A new NocoBase has no channel: create one in **Notification manager** (type "In-app message"). The process editor picks the first in-app channel for a new process and warns when none is chosen.
- Messages name the process and the request number only. Record values (including the title field) are never copied into a notification, because a recipient's role may not allow reading them. The reviewer's comment is included for returns and completions.
- The text is English or Arabic, following the application's default language.
- The message has `title`, `content` and `options.url` (in-app channel) and `subject`, `contentType: "text"`, `text` (e-mail channel). The link is `/admin/mhd-approvals/requests/<id>`.

## Delivery (outbox)

Notifications and workflow events are written to an internal outbox **in the same transaction** as the approval change, then delivered after commit:

- Nothing is sent for a change that rolls back, and nothing is lost if the server stops after the commit: every node looks for due rows every 30 seconds.
- Each row is claimed with an atomic update and a 60-second lease, so two nodes never deliver the same row at the same time.
- A failed delivery is retried with exponential backoff (5 s, 10 s, 20 s … up to 30 min), at most 8 attempts; the last error is kept on the row. Delivered rows are deleted after 30 days.
- Delivery is at least once. Workflow executions carry the event key `mhd-approvals:<outboxId>`, and a row whose execution already exists is not triggered again.

## Record locks

- While a request is in review (and after approval, with `lockAfterApproval`), NocoBase refuses to create, change or delete its record and items, and to add or move items into it, with `RECORD_LOCKED` (423). This applies to every write through NocoBase, including the API, bulk writes and upserts.
- With `linesField` (record mode), the record's lines are locked with it: none can be changed, deleted, added to the record or moved into it. Lines added in the meantime are locked too when an amendment's request is submitted.
- `lockExceptions` lets the listed fields change on a locked record and its lines, to the listed values only when given (`RECORD_LOCKED`, with `details: { field }` or `{ field, values }`). Creating, deleting and moving stay refused.
- A save that changes nothing passes, as does a change to values NocoBase computes (formula fields, timestamps, created/updated by).
- `lockApproved` locks the records approved before the process locked them (or locked their lines): for each record whose latest request of the process is `approved`, `partially_approved` or `cancelled`, without an open amendment, the locks that request would hold now are added. A record with a lock of another request is skipped. Result: `{ locked, skipped }`. A process without `lockAfterApproval` is refused with `INVALID_PROCESS`.
- Writes to a collection used by a process must run in a transaction (`TRANSACTION_REQUIRED`); NocoBase's own writes always do.
- Only collections used by a process (as records or items) are checked; writes to any other collection pass without a query. Each node keeps that list for up to 10 seconds and drops it when a process changes, on every node. A submission adds its collections to the list at once, on every node, so its locks hold even if the process was created moments before on another node.
- Direct SQL, other data sources, and writes with hooks turned off are not checked.

## Cancelling an approved request

`cancel` (`requestId`, `version`, `reason`) cancels an `approved` or `partially_approved` request:

- It requires the **pm.mhd-approvals.cancel** snippet (`FORBIDDEN`, 403) and a non-empty reason (`COMMENT_REQUIRED`, 400), and the user must be able to view the record (`SOURCE_FORBIDDEN`, 403). Any other status: `NOT_CANCELLABLE` (409). `version` works as for the other actions (`STALE_REQUEST`).
- The request becomes `cancelled` (final). Its items keep their statuses; `completedAt` stays the approval time. The event `cancelled` (actor, reason as `comment`, `data: { previousStatus }`) is added to the timeline.
- The record's locks stay as the approval left them: kept with `lockAfterApproval`, already released without it.
- The record cannot be submitted again: `submit` and `eligibility` give `ALREADY_CANCELLED` (409).
- The status field, notifications and the `cancelled` workflow event follow in the same transaction, as for any change.
- With the process's `cancelGuard`, records of that collection whose field points to the record are counted, in the same transaction and without the user's permissions; with any, the cancellation is refused with `CANCEL_BLOCKED` (409), whose message and `details` give only the count and the collection name. A guard that no longer fits the database (collection or field deleted) refuses with `INVALID_PROCESS`. A receipt created at the same moment as the cancellation is not seen by it.

## Amending an approved record

A process with `amendment` (record mode only, else `INVALID_PROCESS`) lets its initiators change an approved record and send the change for approval again:

```json
"amendment": { "linesField": "lines", "revisionField": "rev" }
```

- `linesField` (optional): a has-many field of the record pointing to another business collection (its lines). Its rows are saved and restored with the record.
- `revisionField` (optional): an integer field of the record that the plugin sets to the revision number when an amendment is approved. It cannot be a key, unique, required, sensitive or used by the process, and it is protected like the status field (`STATUS_FIELD_PROTECTED`).
- `{}` turns amendments on with neither.
- The lines field can also be set at the top level (`linesField`), which is where it is stored from 1.0.0-beta.15; a process saved before keeps working, and `getProcess` returns it in both places.
- `fixedFields` (optional): fields of the record that cannot change during an amendment (`FIXED_IN_AMENDMENT`, 409), for example the supplier or the currency. Same rules as `lockExceptions`.
- `keepApprovedLines` (default on): the lines of the approved version can be changed but not deleted during an amendment (`APPROVED_LINE`, 409); lines added in the amendment can. `false` allows deleting them.

Flow:

1. `requestAmendment` on the record's current approval (A): requires the snippet, a reason (`COMMENT_REQUIRED`), the process enabled, and the user allowed to submit with the process. A must be `approved` and the record's latest approval (`NOT_AMENDABLE`, 409), the process must allow amendments (`AMENDMENT_DISABLED`, 409), and the record must have no open amendment (`AMENDMENT_OPEN`, 409). The plugin saves the record's raw values and lines (`before`), releases A's record locks, and blocks deleting the record until the amendment ends. A stays `approved`; the status field becomes `in_amendment`; A's timeline gets `amendment_started`.
2. The user edits the record, then `submit`s it: the new request (B) has `previousRequestId` = A and `amendmentId`, and its number is A's number with `-R<revision>` (`PO-001-R1`, then `PO-001-R2`). Only the user who opened the amendment may submit it, with the same process.
3. B approved: the amendment is `applied`, the revision field is set, the record's values are saved as `after`, and A's timeline gets `amendment_applied`.
4. B rejected or withdrawn, or `discardAmendment` before B is submitted (or while B is returned): the record and its lines are set back to `before` (lines added since are deleted, removed ones created again with their keys), the status field returns to `approved`, the record is locked again if the process locks after approval, and A's timeline gets `amendment_restored` (`data.amendment.how`: `rejected`, `withdrawn` or `discarded`). If the restore fails (for example a line can no longer be created), the whole decision is refused with `RESTORE_FAILED` (409) and nothing changes. `discardAmendment` is for the user who opened the amendment (`FORBIDDEN`); while B is in review it gives `SUBMISSION_ACTIVE` (withdraw B instead).
5. `cancel` of A is refused while an amendment is open (`AMENDMENT_OPEN`), and of an approval that a later one replaced (`NOT_CANCELLABLE`).

`get` returns `amendmentId` and `amendments` (every amendment of the record: `id`, `revision`, `status` `open`/`applied`/`restored`, `reason`, `actorId`, `baseRequestId`, `requestId`, `closedHow`, `closedAt`, `createdAt`).

`amendmentDiff` compares `before` with `after` (or with the record now, while the amendment is open): `record` and each changed line's `changes` are `[{ field, before, after }]`; `lines` is `{ added, removed, changed }` (`[{ key, values }]`) or `null`; `fields` lists the record's and lines' fields as in `snapshot`. Only fields the reader may view are shown, and related records as `{ key, title }` under the same rule as the snapshot.

## Approval status field

- `statusField` (process definition, optional): a single line text or select field of the process's collection. It cannot be the title field, a required (non-nullable) field, a key or unique field, or a field the process reads (reviewer field, condition, matrix match).
- The plugin sets it to the record's latest request status (`in_review`, `approved`, `partially_approved`, `rejected`, `returned`, `withdrawn`, `cancelled`, and `in_amendment` while an approved record is being amended) in the transaction of the submission or decision that changes it, through the repository: "after record updated" workflows run, `updatedAt` and `updatedBy` do not change. The write passes the record lock and may change that field only. A field that no longer exists is skipped with a warning in the log.
- Any other write through NocoBase that changes a status field is refused with `STATUS_FIELD_PROTECTED` (403): updates, bulk updates, upserts and bulk creates with `updateOnDuplicate`. Each is compared with the rows it writes: sending the value a row already has is not a change (for example an import that sends whole rows). A new record created by `create` or a plain `bulkCreate` has its value removed; an upsert or `updateOnDuplicate` that would insert a record with a status is refused.
- `backfillStatus` (configure capability): for every record that has requests of the processes writing this field, sets the field to its latest request status. Records without requests are left as they are. It goes through the records 500 at a time, so memory stays bounded whatever the size of the history, and writes without hooks (no workflow runs). Each batch locks its records and reads their latest status, so a decision made during the backfill is never overwritten. The same action fills the item status field (below). Result: `{ updated, records, items }`: `updated` counts records, `items` items.

## Item status field

- `itemStatusField` (process definition, optional, line items mode only, else `INVALID_PROCESS`): a single line text or select field of the items collection. It cannot be required (non-nullable), a key or unique field, or the foreign key linking the items to the record. A save that leaves it out clears it.
- The plugin sets each item's field in the transaction of the submission or decision that changes it: `in_review` on submission and while undecided (an item approved at an earlier step included), `rejected` as soon as it is rejected, `approved` when the request is completed, `returned` or `withdrawn` for undecided items when the request is returned or withdrawn, and `cancelled` for every item of a cancelled request. Only the items whose value changes are written, one at a time through the repository, after locking them in key order: "after record updated" workflows run once per changed item, `updatedAt` and `updatedBy` do not change. Deleted items and a deleted field are skipped.
- The protection is the same as for `statusField` (`STATUS_FIELD_PROTECTED`).
- `backfillStatus` fills it for the items of each record's latest request, 50 records a batch, without hooks. Each batch locks the items of its records first, the rows a submission or decision locks to write them, so one in progress is never overwritten. Only processes with the same items field are counted. Items without requests are left as they are.

## Workflow

With the **Workflow** plugin enabled, the plugin adds:

### Trigger: Approval event (`mhd-approval-event`)

Runs after an approval event is committed. Config:

| Key          | Meaning                                                                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processIds` | Process ids to listen to; empty or missing = all processes.                                                                                                          |
| `events`     | Any of `submitted`, `resubmitted`, `decided`, `advanced`, `returned`, `withdrawn`, `completed`, `cancelled`, `amendment_started`, `amendment_restored`; empty = all. |

Trigger context (`{{$context.*}}`):

```json
{
  "event": "completed",
  "data": { "status": "approved" },
  "actorId": "7",
  "comment": null,
  "request": {
    "id": 12,
    "processId": 3,
    "processTitle": "Purchase order",
    "mode": "items",
    "sourceCollection": "orders",
    "sourceKey": "42",
    "title": "PO-0042",
    "initiatorId": "5",
    "status": "approved",
    "currentStep": 1,
    "version": 4,
    "previousRequestId": null,
    "notificationChannel": "approvals"
  }
}
```

`data` per event: `decided` → `{ stepIndex, decision, itemKeys }`; `advanced` → `{ fromStep, toStep }`; `completed` → `{ status }`; `returned` → `{ stepIndex }`; `resubmitted` → `{ previousRequestId }`; `cancelled` → `{ previousStatus }` (the reason is `comment`); `amendment_started` and `amendment_restored` (on the approved request) → `{ amendment: { id, revision, baseRequestId, reason, how? } }`. On an amendment's request, `submitted`/`resubmitted` and `completed` also carry `amendment`, and `completed` and `withdrawn` carry `restored: true` when the record was set back. In a request's own `events` (`get`), a submission made by the workflow node has `data.via: "workflow"`, and the timeline says "Submitted by a workflow". To use the record's values, add a Query node on `request.sourceCollection` with `request.sourceKey`.

### Node: Submit for approval (`mhd-approval-submit`)

Config (variables allowed): `processId`, `sourceKey`, `initiatorId`, `comment?`.

- The process's initiator rules (`initiators`, or the approval matrix's initiator rows) apply to `initiatorId`, through the user's id and roles; otherwise the job fails with `NOT_ELIGIBLE`. The initiator's permissions on the record are not checked, because a workflow has no request context in which to evaluate the role's data scope. Locks, the resubmission policy and reviewer resolution apply as usual.
- In a synchronous workflow the node joins the workflow's transaction.
- Result: `{ id, status, version }`. An approval error (for example `SUBMISSION_ACTIVE` or `RECORD_LOCKED`) fails the job, with `{ code, message }` as the job result.
