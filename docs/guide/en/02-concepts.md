# 2. Core concepts

[← Contents](README.md)

| Term                                         | Meaning                                                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approval process**                         | The setup that decides which collection, who submits, and which steps the request goes through. One collection can have more than one process. |
| **Request**                                  | Each time a record is sent for approval, a request is created for it. It gets a number (such as `LPO-2026-0001`).                              |
| **Step**                                     | A stage in the process that has reviewers. Steps run in order: one step after the other.                                                       |
| **Agreement**                                | How the reviewers of one step decide (see below).                                                                                              |
| **Line-item approval** (mode **Line items**) | Instead of one decision on the whole record, each reviewer approves or rejects **each item separately**.                                       |
| **Approval matrix**                          | A table you keep. For each project (or company) it says who submits, who approves, and in what order.                                          |

## Agreement rules in a step

| Rule                            | Meaning                                                                                                                                                | Rejection                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| **All reviewers must approve**  | The request reaches all reviewers at the same time, and everyone must approve.                                                                         | One rejection rejects the item or request.                |
| **One approval is enough**      | The first approval passes the step.                                                                                                                    | Everyone must reject for it to be rejected.               |
| **In order, one after another** | Reviewers approve one after the other. A reviewer whose turn has not come gets neither the request nor the notification until the one before approves. | One rejection rejects the item or request, as with "All". |

With **In order, one after another**, the order comes from the **Order field** in the approval matrix (equal numbers approve together), or from the order of the users in the step.

## Request statuses

| Status                 | Meaning                                                                                                                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **In review**          | The request is running and waiting for a decision. The record is **locked**. Nobody can edit or delete it.                                                                                               |
| **Approved**           | All items were approved.                                                                                                                                                                                 |
| **Partially approved** | Some items were approved and some were rejected (in line items mode only).                                                                                                                               |
| **Rejected**           | The request, or all of its items, were rejected.                                                                                                                                                         |
| **Returned**           | A reviewer sent it back to the submitter for changes. The record opens for editing, and the submitter can submit it again.                                                                               |
| **Withdrawn**          | The submitter withdrew it before it finished.                                                                                                                                                            |
| **Cancelled**          | It was approved, then someone with the cancel permission cancelled it with a reason ([details](06-user-guide.md#cancel-an-approved-request)).                                                            |
| **Under amendment**    | An approved record was opened for changes. The approved request stays **Approved**; this is the status the record's status field and column show ([details](06-user-guide.md#amend-an-approved-record)). |

## Record locking

- While the request is **In review**, the record and its items are locked: no editing, no deleting, and no adding items.
- After **approval**, the record stays locked, unless you turn off the option **Keep the record locked after approval** in the process.
- After rejection, return or withdrawal, the lock is removed.
- If the process has **Lines locked with the record**, the record's lines are locked with it, and no line can be added.
- The process can leave some fields editable on a locked record, such as notes, or a status that may only become Closed ([the setting](03-process.md#what-the-lock-covers)).
- After an approved request is **cancelled**, the record stays as the approval left it: locked if that option is on, open if it is off.

## Submitting again

- A record that was **approved** (fully or partially) cannot be submitted again, and neither can a record whose approval was **cancelled**.
- A record that was **returned, rejected or withdrawn** can be submitted again by **its original submitter only**, **through the same process**. The new request stays linked to the old one and keeps the same number.
