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
