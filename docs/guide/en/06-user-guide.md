# 6. User guide: submit and approve

[← Contents](README.md)

## Submit a request (initiator)

1. Open the records page, and click **Submit for approval** on the record.
2. In the dialog:
   1. **Approval process:** chosen automatically if there is only one process.
   2. **Comment:** optional. It shows to the reviewers in the timeline.
   3. Click **Submit**.

![Submit dialog](../images/en/12-submit-dialog.png)

After you submit, the record status becomes **In review**, and the record is locked:

![Record in review](../images/en/13-orders-in-review.png)

If you are not allowed to submit this record, the dialog tells you why. For example, if you are not an initiator for this project in the approval matrix:

![Not allowed](../images/en/11-submit-not-allowed.png)

## Approve a request (reviewer)

### From the requests list

When your turn comes, you get a notification (the bell at the top), and the request shows in the **Waiting for me** tab:

![Requests list](../images/en/14-requests-list.png)

1. **Waiting for me:** the requests that are waiting for your decision now.
2. Click the request to open its page.

The other tabs:

- **Submitted by me:** the ones you submitted.
- **Involving me:** the requests where you have a task: the ones you already decided on, the ones waiting for you now, and the ones where your turn is still to come **in the current step** with "In order, one after another". A request reaches you here only once your step has started.
- **All:** for the administrator only.

You can search by request number, title or submitter name, and filter by status or by submission date.

### From the request page

![Request page](../images/en/15-request-page.png)

1. **Current step:** with "In order, one after another", each turn has a box: **green ✓** is done, **blue (now)** is the one whose turn it is, and **gray** has not come yet.
2. **Approve**, **Reject** or **Return for changes**.

When you click **Approve**, a dialog opens where you can write a comment (optional):

![Approve dialog](../images/en/16-approve-dialog.png)

- **Reject** and **Return for changes** need a reason.
- With line items, **Approve** on the request page approves **all the items that are waiting for your decision**. If you want to decide on certain items, use the record popup (below).

### On certain items from the record popup

Select the items in the items table, and click **Approve selected** or **Reject selected**. Rejecting needs a reason:

![Reject an item](../images/en/17-reject-selected.png)

The result, with: (1) the roles and the status, (2) the status of each item, and (3) the timeline:

![Record popup after the decision](../images/en/18-record-popup.png)

- A rejected item **does not go** to the next role. The reviewer after you decides only on the remaining items.
- If you select an item that is not waiting for your decision, it is skipped, and you are told how many items were skipped.

### Approve several requests at once

If the option is on in the requests block: in the **Waiting for me** tab, select the requests, and click Approve or Reject (rejecting needs a reason). Then you see a summary with the number done, skipped and failed.

## After the decision

When the last reviewer decides, the request finishes, and the submitter gets a notification with the result:

![Request after it finished](../images/en/19-request-completed.png)

The submitter can follow their requests in the **Submitted by me** tab:

![Submitted by me](../images/en/20-my-requests.png)

## Return, submit again and withdraw

- **Return for changes:** the reviewer whose turn it is sends the request back to the submitter with a reason. The record opens for editing. After the submitter edits it, they submit it again with **Submit for approval**. A new request is created, linked to the old one, with the same number, and it starts from the first step.
- **Withdraw:** the submitter can withdraw the request while it is in review. The reviewers who were notified get a notification that it was withdrawn.
- A record that was **approved** cannot be submitted again.

## Cancel an approved request

If a request was approved and then has to be cancelled (for example the supplier withdrew from the purchase order), someone with the **Cancel approved requests** permission can cancel it ([permissions](07-notifications-workflow.md#permissions)):

1. Open the request page, or the approval actions in the record's popup.
2. Click **Cancel approval**.
3. Enter the reason (required), and confirm.

After cancelling:

- The request's status becomes **Cancelled**, and all its items show **Cancelled**. The decisions stay in the timeline as they were, with an "Approval cancelled" event naming who cancelled and why.
- **Cancelling is final:** the record cannot be submitted for approval again. To redo the work, create a new record.
- The record stays locked if the process has "Keep the record locked after approval", and open if it does not.
- The approval status field (if the process has one) becomes `cancelled`.
- The submitter and the reviewers who decided are notified, and workflows on the "Approval cancelled" event run. That is where you return stock or reverse entries: the plugin does not touch other collections.
- If the process has **Block cancelling while records exist in** a collection such as goods receipts, and the record has records there, the cancellation is refused ([the setting](03-process.md#block-cancelling-while-records-exist)).

Only approved requests can be cancelled. A request still in review is withdrawn or rejected instead.

## Amend an approved record

If a purchase order was approved and something in it has to change (for example the supplier raised a quantity), you can open it for changes and send it for approval again, without cancelling it. This works when the process has **Allow amending approved records** ([the setting](03-process.md#amending-approved-records)), for its submitter whose role has the amend permission ([permissions](07-notifications-workflow.md#permissions)).

1. Open the approved request's page, or the approval actions in the record's popup, or use the **Request amendment** button in the records table.
2. Click **Request amendment**, enter the reason (required), and confirm.
3. The record opens for changes, and its approval status becomes **Under amendment**. Edit the record and its lines as usual.
4. Click **Submit for approval**. An amendment request is created, numbered like the approved request with `-R1` (the next amendment `-R2`), and it goes through the steps from the first one.

What happens:

- **The approved version is kept:** before the record opens, its values and lines are saved. The approved request stays **Approved** until the amendment ends.
- **The reviewer sees the changes:** the amendment request's page has a **Changes** table: each changed field with its old value struck through and the new one, and the lines, **added in green**, **removed in red and struck through**, and changed values **in yellow** with old → new. The approval actions in a popup have a **View changes** button. Only fields the reviewer may see are compared.
  ![Amendment comparison](../images/en/21-amendment-changes.png)

- **If approved:** the amendment is applied, and the revision number field (if the process has one) becomes 1, then 2, and so on.
- **If rejected or withdrawn:** the record and its lines **go back to the approved version** by themselves: added lines are deleted, removed ones come back, changed ones get their values back. The status returns to **Approved**.
- **If you change your mind before submitting:** click **Discard amendment** on the approved request's page. The record goes back to the approved version. (If the amendment request was returned to you, you can discard the amendment from its page.)
- **What cannot change:** if the process lists **Fields that cannot change in an amendment** (such as the supplier), changing one is refused. If the record has lines, a line of the approved version cannot be deleted, only changed; lines you added in the amendment can be deleted.
- **During an amendment:** the record cannot be deleted, and the approved request cannot be cancelled, until the amendment is approved or set back.
- The approved request's timeline lists every amendment, and its page has an **Amendments** table with each revision, its status and reason.
