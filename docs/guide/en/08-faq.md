# 8. FAQ and troubleshooting

[← Contents](README.md)

### The "Submit for approval" button says "You are not allowed to submit with this process."

You are not one of the initiators in this process:

- **If the process takes its initiators from the approval matrix:** you must have a row in the table **for the same project as the record**, with the same document type, your row must be **active**, and Participation = Initiator.
  - If the record's project has **no initiator row at all**, nobody can submit it, and everyone gets the same message.
  - If the record itself has **no project**, no row matches it.
- **If the process uses fixed users and roles:** you must be one of them.

### "Step … has no reviewers" when submitting

A step has no reviewers for this record. Possible reasons:

- There is no approver row in the approval matrix for this project and document type.
- The row is disabled (not active).
- The reviewer field on the record is empty.

The fix: add the row, or set the step to **Skip this step** if some projects have no approvers in the table.

### "No approval step applies to this record." when submitting

None of the process's steps has its conditions met by this record: for example, every step has a condition on the total, and the record is below all of them. Add a step without conditions, or check the conditions.

The same message appears when every step whose conditions match is set to **Skip this step** and none of them finds a reviewer (for example, the project has no approver rows in the approval matrix). Then check the reviewers of those steps.

A process never approves a record automatically without reviewers.

### The request does not show in "Waiting for me"

- **If the step is "In order, one after another":** your turn may not have come yet. You will find the request in **Involving me**, and on its page you will see whose turn it is now.
- The request may still be in a step before yours.
- You may not be allowed to see the record itself in NocoBase permissions (Data scope).

### I cannot edit the record: "This record is locked by approval request #…"

The record has a request that is **In review**, or it was approved and the process is set to **Keep the record locked after approval**. To edit it while it is in review, **Withdraw** the request (if you are its submitter) or ask the reviewer to **Return for changes**.

### I cannot change a field or delete a line while amending

During an amendment, the fields listed in **Fields that cannot change in an amendment** stay as approved, and a line of the approved version can be changed but not deleted. The message names the field. Ask the administrator if the setting should be different ([the setting](03-process.md#amending-approved-records)).

### I edited the approval matrix, but the old request still goes to the old people

This is by design. The reviewers and their order are saved on the request **at submission**. The change affects new requests only.

### Nobody gets notifications

- Make sure the process has a **Notification channel** (page 3 in the process editor).
- Make sure the channel exists in the **Notification manager**.

The submitter does not get a notification for something they did themselves, unless they are also a reviewer in the request.

### "This request changed. It has been reloaded."

Someone else made a decision on the same request at the same time. The page was refreshed, so check the new status and do the action again if it is still needed.

### The numbers in the approval matrix are equal: who approves first?

Rows with the same order number **approve together** (everyone must approve), and then the next number comes. If all of them are 1, it works like the **All reviewers must approve** rule.

### Can I change the process collection or mode after it started working?

No. The collection and the mode are locked after the first request. Everything else can be edited, and the change applies to new requests only. If you need another collection or mode, create a new process and disable the old one.
