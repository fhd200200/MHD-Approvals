# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0-beta.16] - 2026-12-14

### Changed

- The request page's submitted values no longer show the fields the plugin writes itself: the process's status field and the amendment's revision field. This also applies to requests stored before.

## [1.0.0-beta.15] - 2026-12-14

### Added

- Lines locked with the record: a whole-record process with the new `linesField` locks the record's lines with it, in review and (with "Keep the record locked after approval") after approval. Lines cannot be changed, deleted or added. The amendment setting's lines field moves here; processes saved before keep working.
- Fields still writable while locked (`lockExceptions`): fields of the record and of its lines (or items) that may change on a locked record, optionally only to listed values, for example a status that may become `closed`.
- A save that changes nothing, and values NocoBase computes (formulas, timestamps), no longer count as a change of a locked record.
- Amendments: `fixedFields`, fields that cannot change during an amendment (`FIXED_IN_AMENDMENT`), and approved lines that can be changed but not deleted (`APPROVED_LINE`, on by default; `keepApprovedLines: false` turns it off).
- Result fields (`resultFields`): a field of the record set to a value when a request is approved or cancelled, so a workflow is no longer needed for that.
- `lockApproved`: locks the records a process approved before it kept them (or their lines) locked.
- Process editor: a "What the lock covers" card with "Lines locked with the record" (which replaces "Lines saved with the record"), the fields of the record and of the lines that stay editable while locked (with their allowed values), and a "Lock records approved before" button. New "Fields set by the result", and in amendments "Fields that cannot change in an amendment" and "Approved lines cannot be deleted in an amendment".

### Changed

- With an amendment process that has a lines field, deleting a line of the approved version during an amendment is now refused unless `keepApprovedLines` is `false`.
- Database change: new process columns (`linesField`, `lockExceptions`, `resultFields`). Run `yarn nocobase upgrade` after updating the plugin.

## [1.0.0-beta.14] - 2026-12-14

### Added

- Amend an approved record: a process with the new `amendment` setting lets its initiators whose role has the new **pm.mhd-approvals.amend** permission change an approved record and send it for approval again (`requestAmendment`, with a required reason). The record's values and its lines (optional `linesField`) are saved first; the approved request stays approved; the record cannot be deleted until the amendment ends. The amendment's request is numbered `<number>-R<revision>`. Approved: an optional integer `revisionField` gets the revision number. Rejected, withdrawn or discarded (`discardAmendment`): the record and its lines are set back to the saved version, in the same transaction (`RESTORE_FAILED` refuses the decision if that is not possible).
- `amendmentDiff`: what an amendment changed, field by field and line by line (added, removed, changed), limited to what the reader may view.
- The approval status field shows `in_amendment` during an amendment. New workflow events `amendment_started` and `amendment_restored`; `completed` carries the amendment, and `restored: true` when the record was set back. The completion notice says when the record was set back.
- `cancel` is refused while an amendment is open, and on an approval that a later one replaced.
- Amendments in the user interface: "Request amendment" and "Discard amendment" on the request page and in the approval actions block (with a reason and a warning), and a new **Request amendment** record button for tables and details blocks. A banner shows that a record is under amendment, with its reason and links between the approved request and the amendment's request.
- The amendment's changes, colored: on the request page ("Changes in amendment R1") and through "View changes" in the approval actions block. Changed fields show the old value struck through and the new one; lines added are green, removed ones red and struck through, and changed values yellow with old → new. Only fields the reader may view are shown.
- The request page lists the record's amendments (revision, status, reason, who, when, request). The timeline shows "Amendment R1 requested", "approved", and "rejected/withdrawn/discarded: the record was set back".
- Process editor: "Allow amending approved records", with "Lines saved with the record" and "Revision number field". With amendments on, a select status field is asked for the "Under amendment" choice ("Add the missing choices"); without them it is not. New fields made with "Add an approval status field" include it.
- The status column and the submit dialog show "Under amendment". The workflow trigger offers the "Amendment requested" and "Amendment ended, record set back" events.
- Database change: a new table (`mhdApprovalAmendments`) and columns. Run `yarn nocobase upgrade` after updating the plugin.

## [1.0.0-beta.13] - 2026-12-14

### Fixed

- "Fill existing records" (`backfillStatus`) failed with "Invalid SQL column or table reference" on apps whose database uses snake_case columns (`DB_UNDERSCORED`): it grouped requests by the attribute name instead of the column. CI now also runs the integration tests on such a database.
- No database change: updating the plugin is enough.

## [1.0.0-beta.12] - 2026-12-13

### Fixed

- Submitting or deciding a record whose collection has a formula field failed with `STATUS_FIELD_PROTECTED` when the process has an approval status field: NocoBase recomputes formula fields on every save, so the plugin's own status write looked like a change to another field. Formula fields no longer count; any other change in that write is still refused.
- No database change: updating the plugin is enough.

## [1.0.0-beta.11] - 2026-12-05

### Added

- Cancel an approved request: users whose role has the new **pm.mhd-approvals.cancel** permission can cancel an approved or partially approved request with a required reason ("Cancel approval" on the request page and in the approval actions block; `cancel` in the API). The request becomes `cancelled`, which is final: the record cannot be submitted again (`ALREADY_CANCELLED`). Items keep their decisions and show "Cancelled"; the record's locks stay as the approval left them. The timeline records who cancelled and why, the submitter and the reviewers who decided are notified, the status field becomes `cancelled`, and workflows can listen to the new `cancelled` approval event (for example to release stock).
- Process setting "Block cancelling while records exist in" (`cancelGuard`): a many-to-one field of another collection, such as goods receipts of a purchase order. While any such record points to the record, cancelling is refused (`CANCEL_BLOCKED`). They are counted whatever the user may see, and only the count is told.
- Process editor: "Add the missing choices" adds the statuses a select status field lacks (such as "Cancelled" on a field created earlier), keeping its other choices.

- Approval status field: a process can name a single line text or select field of its collection (`statusField`), and the plugin keeps it set to the record's latest request status (`in_review`, `approved`, `partially_approved`, `rejected`, `returned`, `withdrawn`), in the same transaction as each change. Tables, filters, reports, permissions and linkage rules can then use the status like any field. The write does not change `updatedAt` or `updatedBy`, passes the record lock, and runs the collection's "after record updated" workflows.
- Only the plugin can change the field: an update, bulk update or upsert that changes it is refused (`STATUS_FIELD_PROTECTED`), and a new record's value is removed (so that copying or importing records still works).
- Process editor: "Add an approval status field" creates a ready select field (`approval_status`) with every status as a choice, with the user's own collection manager permissions; a warning names statuses a chosen select field has no choice for; "Fill for existing records" (`backfillStatus`) writes the latest status to records that already have requests, without running workflows.
- A field that is deleted from the collection is skipped with a warning in the log: decisions go on.

- Item status field: a line items process can name a single line text or select field of its items (`itemStatusField`), and the plugin keeps it set to each item's status: `in_review`, `approved` (when the request is completed), `rejected` (at once), `returned` and `withdrawn` (undecided items only; rejected items stay `rejected`), and `cancelled`. It is written in the same transaction as each change, one item at a time, so the items collection's "after record updated" workflows run once per changed item; `updatedAt` and `updatedBy` do not change. It has the same protection as the approval status field.
- Process editor: "Add an item status field" creates a ready select field (`item_approval_status`), with "Add the missing choices" as for the status field. "Fill for existing records" now fills both fields (`backfillStatus` returns `items` too).

### Fixed

- Process editor: emptying an optional setting and saving kept the old value. A cleared request number format, notification channel (notifications went on), description, or a turned-off approval matrix stayed in effect. A save now clears every optional setting it leaves out (`description`, `itemsField`, `notificationChannel`, `numberFormat`, `matrix`, `statusField`, `itemStatusField`).

### Changed

- Database: new `statusField`, `itemStatusField` and `cancelGuard` columns on processes. After updating the plugin, run the upgrade (Plugin Manager, or `yarn nocobase upgrade`).

## [1.0.0-beta.10] - 2026-12-04

### Fixed

- Backups: the approval data (requests, items, tasks, decisions, timeline and locks) is now in the backup group that is always included ("required"). It was in the optional "log" group, so with the older Backup manager plugin (`backup-restore`), a backup made without logs restored the processes but lost every request, and the records they locked came back unlocked. Only the delivery queue of notifications stays in "log". The NocoBase 2.x Backup manager (`backups`) copies the whole database and was not affected.
- No database change: updating the plugin is enough (no `yarn nocobase upgrade` needed).

## [1.0.0-beta.9] - 2026-12-03

### Changed

- Faster under load (measured with the load tests in `scripts/load/`; one NocoBase process, 30 requests at once):
  - Writes to collections that no process uses no longer pay for the lock check: their speed is the same as without the plugin. A submission marks its collections as guarded at once, on every node, so a process created moments before is enforced too.
  - The requests list with 100,000 requests: "All" went from 3.6 s to 0.5 s (p50), "Waiting for me" from 1.4 s to 0.4 s, and "Involving me" from 2.7 s to 0.6 s. The check that a request's record still exists uses the record's key index, and a reviewer's tasks are read in the same query.
  - The list checks the title's read permission once per collection, not once per row.
- No database change: updating the plugin is enough (no `yarn nocobase upgrade` needed).

## [1.0.0-beta.8] - 2026-12-03

### Changed

- The requests list ("All" tab and the others) counts and pages in the database. Before, it loaded every matching request to check it, which grew slow with many requests. Requests on collections with a data scope are still checked record by record.
- No database change: updating the plugin is enough (no `yarn nocobase upgrade` needed).

### Fixed

- The "Item status" and "Approval status" columns could show an old status after someone else decided: a record approved by another reviewer kept its items "Pending" until the browser page was reloaded. Each table now loads the statuses again when it is opened (they are kept for a few seconds only, so that the cells of one table still share one call).

### Security

- Approval matrix: a record field of type JSON (or a list) could be chosen as a matching field (for example Project = Project). Anyone who could edit the record could then write a value such as `{"$ne": "…"}`, which the matrix query read as a filter: they could submit as an initiator of another project and send the request to its approvers. Such fields are now refused when a process is saved, the editor no longer offers them, and at submission a value that is not text, a number, a boolean or a date matches no row (this also covers processes saved before).
- `eligibility` and `statuses` answer only for business collections: an internal or unknown collection name returned an error (500) or was looked up.
- The timeline says when a workflow submitted a request in someone's name ("Submitted by a workflow").

## [1.0.0-beta.7] - 2026-12-02

### Changed

- Approval matrix without roles: the matrix no longer has a "Role field", and a step set to "From the approval matrix" no longer chooses roles. The step takes every approver row of the record (same document type, active, matching fields such as Project; initiator rows excepted), in the order field's order. A person's role belongs to their user, not to the matrix, so it is not copied there. Only one step of a process can take its reviewers from the matrix, because two would get the same people.
- Existing processes keep working without any action: a step that took matrix rows by role now takes all the approver rows, and the role field is ignored. A process with two or more steps from the matrix must be changed to one when it is next edited (until then, each of them takes all the approver rows).
- API: a step's `matrixRoles` is replaced by `"fromMatrix": true`, and the matrix's `roleField` is removed. A save that sends `roleField` is refused (`INVALID_INPUT`).
- No database change: updating the plugin is enough (no `yarn nocobase upgrade` needed).

## [1.0.0-beta.6] - 2026-12-02

### Added

- Sequential approval within a step: a third agreement, "In order, one after another" (`sequence`). Reviewers decide in turn: fixed users in the order set in the step (with ▲▼ to reorder them), and reviewers from the approval matrix by its order field (Approval Order), where rows with the same number decide together. The next reviewer sees the request in "Waiting for me" and is notified only when their turn comes; until then it is in "Involving me". A rejection ends the step as with "All reviewers must approve"; with line items, each turn decides only the items still pending. The request page shows the turns, who approved and whose turn it is.
- Initiators from the approval matrix: set the matrix's participation field (for example "Participation") and the value that marks who submits (for example "Initiator"). The users of the record's rows with that value, per project, can submit it, any of them (for example two store keepers). A record whose project has no such row cannot be submitted. These rows never review; rows with another value or none are approvers as before. The fixed initiators are then not used.

### Changed

- Process editor: "Initiators" and "Steps" are one page, "Initiators and steps", with a "Who can submit" card above the steps (4 pages instead of 5). With the approval matrix on, the card offers the participation field; without it, users and roles as before.
- No database change in this version: updating the plugin is enough (no `yarn nocobase upgrade` needed).

## [1.0.0-beta.5] - 2026-12-01

### Added

- Approval matrix: a process can take reviewers from a collection that lists who reviews what (for example per project, document type and role). It is set once per process (the collection, its document type field and value, the fields that must match the record such as Project, and the user, role, active and order fields), and each step chooses "From the approval matrix" with one or more roles. One process then serves every project.
- A step can be skipped when no reviewer is found ("If no reviewer is found: Skip this step"), for roles that some projects do not have; the default still refuses the submission.

### Changed

- Database: new `matrix` column on processes. After updating the plugin, run the upgrade (Plugin Manager, or `yarn nocobase upgrade`).

## [1.0.0-beta.4] - 2026-12-01

### Changed

- Database: new `numberFormat` (processes) and `number` (requests) columns and a `mhdApprovalCounters` collection. After updating the plugin, run the upgrade (Plugin Manager, or `yarn nocobase upgrade`).

### Added

- Request numbers per process (`numberFormat`, e.g. `LPO-{YYYY}-{seq:5}` → `LPO-2026-00001`): consecutive per process, restarting each year or month when the format shows it, kept on resubmission, with a live preview in the process editor. Shown in the list, the request page, the approval actions block, notifications and the workflow trigger (`request.number`); requests without a number show `#<id>`.
- "Approval requests" block: search by request number, title or submitted by, and filters by status and submission date (`list` takes `search`, `submittedFrom`, `submittedTo`).
- "Approval requests" block settings in the UI editor: the tabs shown and their order (the first one opens), the columns shown and their order (including "Request no." and "Completed at"), page size, search on or off, and "Approve or reject several at once": on "Waiting for me", select requests and approve or reject everything you may decide on them, with a comment (required to reject) and a summary of what was done, skipped or failed.
- "Item status" table column for a record's line items (in its popup or on the request page): each item's status in the request (Pending, Approved, Rejected; Returned or Withdrawn while undecided), from one request per table, refreshed after approval actions. The default request page includes it.
- The request number (`#12`): in the "Approval requests" list, the request page's title, and the request details of the "Approval actions" block.
- The process editor picks the first in-app notification channel for a new process, and warns when no channel is chosen (no one is notified then), saying how to create one when there is none.

### Fixed

- A reviewer who submitted the request (or approved the previous step) was not told that the request now waits for them: "Your approval is needed" is now sent to every reviewer of the step that starts.

## [1.0.0-beta.3] - 2026-12-01

### Added

- Default layout for a designed request page: in the UI editor, a page without blocks offers **Create the default page**, which adds the approval actions, the record's details ("Current record", with its business fields), its line items (process mode `items`: the items' fields, with Approve / Reject selected) and the timeline. The admin then changes it as usual; once saved, everyone who can open the request sees it.
- `get` returns `itemsField` (the process's line items association, mode `items`) and `snapshot.fields` (the snapshot's business fields with their titles, kind and choices).

### Fixed

- The built-in request page showed field names (`subcontractor_code`) instead of titles, system fields (`id`, `createdAt`, `createdById`, sort fields…), only the first six item fields (so `createdAt` instead of phone or e-mail), and raw values (`["Other"]`). It now shows the collection's field titles and only business fields, every item field, choice labels, yes/no, formatted dates and numbers, and the titles of related records.
- The audit snapshot keeps the title of related records (belongs to / has one) as `{ key, title }`, shown only to readers who may read that title and that related record (data scope).

## [1.0.0-beta.2] - 2026-12-01

### Added

- Designable request page: a process option ("Design the request page", `customPage`) replaces the built-in request page with a NocoBase page designed in the UI editor, per process, opened for the request's record (Details of the current record, sub-tables, and the approval blocks, which show that request). The page's back arrow goes back.
- The "Approval event" trigger and the "Submit for approval" node are now available in the workflow canvas: forms to choose processes and events, the process and the trigger variables for the node, and the trigger's variables (`event`, `actorId`, `comment`, `data`, `request.*`) in the variable picker.

### Fixed

- The Plugin Manager reported the plugin as incompatible (dependency check failed, with an empty table): the build now writes `dist/externalVersion.js`.
- A "Submit for approval" node could not be added to a workflow (its settings were required before it existed); missing settings now fail the job when it runs.

## [1.0.0-beta.1] - 2026-11-30

### Changed

- The plugin has no runtime dependencies: `zod` is bundled into the server build.

### Added

- Release packaging: `npm run package` writes the Plugin Manager archive (`release/*.tgz`, checked: server and both clients, no source maps) and its SHA256; merging a new version to `main` publishes them as a GitHub Release. Verified by uploading the archive through Plugin Manager on a clean NocoBase 2.2.53 and running the browser tests on it.
- Browser tests (Playwright) for the whole flow on NocoBase 2.2.53: process setup, page design, submission and locking, partial approval over two steps, return and resubmission in Arabic, and access by an outsider. `scripts/e2e-app.sh` prepares the app; the "Browser tests" workflow runs them on demand and saves screenshots.
- "Approval requests" block (tabs: waiting for me, submitted by me, involving me, and all for users with `listAll`), and the request page at `/admin/mhd-approvals/requests/:id` that server notifications link to: status, actions, submitted values, line items with their status, and the timeline.
- "Approval status" table column (one `statuses` call per table, refreshed after approval actions), and "Approve selected" / "Reject selected" actions for a record's items table: they decide the selected line items the reader may decide and say how many were skipped.
- "Approval actions" and "Approval timeline" blocks for a record's popup: the request's status and current step, Approve / Reject / Return for changes / Withdraw (from the server's permissions, with a comment, required for reject and return), and the history of the request. Every block showing the request reloads after an action.
- "Submit for approval" record action (table rows and details blocks): shows the processes the user can submit with, or why the record cannot be submitted, and takes an optional comment.
- Settings page (Settings > MHD Approvals): list, enable, edit and delete approval processes, and edit them in a five-section drawer (source, initiators, steps, notifications and options, review). English and Arabic, with right-to-left layout in Arabic.
- Transactional outbox for side effects: rows are written with the approval change and delivered after commit by any node, with leases (renewed while a delivery runs), exponential-backoff retries and a periodic sweep.
- Notifications through Notification manager (process `notificationChannel`): reviewers when a step starts, the initiator on completion and return, reviewers on withdrawal. Messages carry no record values; English or Arabic by the app's default language. The channel is validated when the process is saved, and `metadata` lists the channels.
- Workflow integration: an "Approval event" trigger (filter by process and event) and a "Submit for approval" node (it applies the process's initiator rules to the named initiator). Executions are deduplicated by event key.
- Project skeleton: TypeScript strict, ESLint, Prettier, Vitest, CI.
- Server plugin for NocoBase 2.x: internal collections, the `mhdApprovals` resource (submit, decide, return, withdraw, get, list, eligibility, statuses, and process administration), strict input validation, and `configure` / `listAll` ACL snippets.
- Record locking: records and their items cannot be edited, deleted, re-parented or extended through NocoBase while in review, and after approval when the process keeps the lock.
- Lists apply the reader's source permissions and data scope before counting and paginating; titles are masked when the title field is not readable.
- Guards check `Model.upsert` (the existing row it would overwrite and the parent it points to, and it requires a transaction on process-bound collections).
- Guards check existing rows targeted by `bulkCreate` with `updateOnDuplicate`; step conditions cannot go through to-many associations.
- Submissions recheck record visibility after acquiring the row lock, and hold a shared lock on their process so it cannot be deleted mid-submission.
- The plugin's transactions use READ COMMITTED on every dialect, so a submission that waited for a row lock reads the committed values.
- Audit snapshots are filtered by the reader's field permissions and item data scope.
- Lock checks read the lock table directly on every node, with a locking (current) read inside transactions so MySQL REPEATABLE READ snapshots cannot hide a newly committed lock; writes to process-bound collections require a transaction (`TRANSACTION_REQUIRED`).
- Concurrency safety: database row locks, request versions, and unique indexes for locks and decisions (no global mutex).
- Integration tests on PostgreSQL 16 and MySQL 8.4 with the NocoBase test server, including permissions, data scopes, and concurrent submissions and decisions.
- Pure approval engine: step resolution with conditions and field reviewers, All/Any agreement, line-item and whole-record decisions, return, withdraw, and the resubmission policy. Unit and property-based tests.
