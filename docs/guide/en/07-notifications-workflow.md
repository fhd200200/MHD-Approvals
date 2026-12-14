# 7. Notifications, Workflow and permissions

[← Contents](README.md)

## Notifications

Notifications are sent on the **Notification channel** you chose in the process, through the **Notification manager** in NocoBase. If you chose an **In-app message** channel, the notification shows in the bell at the top.

| When                                                                       | To                                          | Title                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A step starts, or a reviewer's turn comes in "In order, one after another" | The reviewers whose turn it is              | `Your approval is needed: <process> <request no.>`                                        |
| The request finishes                                                       | The submitter                               | `Approved: …`, `Partially approved: …` or `Rejected: …`, with the last reviewer's comment |
| A reviewer returns the request                                             | The submitter                               | `Returned to you: <process> <request no.>`, with the reviewer's reason                    |
| The submitter withdraws it                                                 | The reviewers who were notified             | `Withdrawn: <process> <request no.>`                                                      |
| Someone cancels an approved request                                        | The submitter and the reviewers who decided | `Approval cancelled: <process> <request no.>`, with the reason                            |

- The notification opens the request page directly.
- The notification has **no** data from the record (not even the title), because the receiver may not have permission to see it. It has only the process name and the request number.
- The language is Arabic or English, according to the default language of the system.
- Notifications are sent after the decision is saved. If sending fails (for example the channel is down), it is retried automatically.

## Workflow

If the **Workflow** plugin is enabled in NocoBase, you get two new things:

### Trigger: Approval event

It starts the Workflow after any approval event. You can choose:

- **Approval processes:** certain processes, or all of them.
- **Events:** Submitted, Resubmitted, Decision made, Moved to the next step, Returned for changes, Withdrawn, Completed (approved or rejected), Approval cancelled, Amendment requested, Amendment ended, record set back.

The trigger variables include: the event, who did it, their comment, and the request data (its number, process, collection, record ID, status…).

**Example:** when the purchase order finishes as "Approved", edit the "payment status" field on the record, or send an email to purchasing. To reach the values of the record itself, add a Query node on the request's collection with the record ID.

**Cancellation example:** on the "Approval cancelled" event, release the stock reserved in the warehouse or reverse the entry. The event data has the status the request had before (`previousStatus`), and the reason is the event's comment.

**Amendment example:** on the "Completed" event, when the event data has `amendment` and the status is `approved`, release the old purchase order's commitment and post the commitment of the new lines. If the amendment is rejected or withdrawn, the "Amendment ended, record set back" event runs on the approved request, and the record is already back to its approved version.

### Node: Submit for approval

It sends a record for approval from inside a Workflow, for example when a new record is created. In it you set:

- **Approval process.**
- **Record ID.**
- **Submitted by (user ID):** must be allowed to submit in this process, by the same rules as "Who can submit", including the approval matrix.

The request is recorded in the submitter's name, and the timeline shows **"Submitted by a workflow"**, so it is clear that this person did not press the button themselves.

## Permissions

- **Participants:** any signed-in user can submit and approve in the requests that concern them. The plugin checks the rules by itself:
  - Who can submit.
  - Whose turn it is.
  - Who can see the request: its submitter, its reviewers, and anyone with the `listAll` or the cancel permission.
- **NocoBase permissions apply:** a user will not see a request on a record they are not allowed to see (including the Data scope). Fields they are not allowed to read do not show on the request page.
- **Managing processes:** the settings page is for roles that have the plugin settings permission (`pm.mhd-approvals.configure`). The administrator has this permission automatically.
- **Seeing all requests (the All tab):** for roles that have `pm.mhd-approvals.listAll`.
- **Amending approved records:** for roles that have `pm.mhd-approvals.amend`, in processes with "Allow amending approved records", and for a user allowed to submit with the process. Whoever can see the approved request can see its amendments and their reasons.
- **Cancelling approved requests:** for roles that have `pm.mhd-approvals.cancel`. It applies to every process, and only the administrator has it automatically. Whoever has it can open any request on a record they are allowed to see, to cancel it.
- **Locking:** while the request is in review, **nobody** can edit the record or its items, not even the administrator, and not through the API either. The only exceptions are the fields the process leaves editable while locked ([the setting](03-process.md#what-the-lock-covers)).
