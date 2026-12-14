# 3. Set up an approval process

[← Contents](README.md)

Open **Settings → MHD Approvals** and click **Add process**. The editor has 4 pages: **Source**, **Initiators and steps**, **Notifications**, **Review**. Move between them with **Next** and **Back**.

## Page 1: Source

![Source page](../images/en/01-editor-source.png)

1. **Title:** the name of the process, such as "Approval of local purchase orders". You can also write a **Description** under it.
2. **Collection:** the collection whose records are sent for approval (here: local purchase orders).
3. **Mode:**
   - **Whole record:** one decision on the whole record, such as approving a supplier or a contract.
   - **Line items:** each item is approved or rejected on its own, and the request can finish as **Partially approved**.
4. **Items field** (if you chose Line items): the one-to-many field that holds the items.
5. **Title field:** shown as the title of the request in lists (here: the purchase order number).

> After the process has requests, the collection and the mode cannot be changed.

## Page 2: Initiators and steps

This page has 3 parts: **Approval matrix** (optional), **Who can submit**, and **Steps**.

### Approval matrix

![Approval matrix in the editor](../images/en/02-editor-matrix.png)

If you have a table that says who approves in each project, turn it on here (1). The full details are on the [Approval matrix page](04-approval-matrix.md). In short:

2. **Table:** your approval matrix table.
3. **Document type field** and **Document type of this process:** so that the process takes only the LPO rows.
4. **Add match:** a row must match the request on these fields, such as **Project = Project**. You can add more than one match (for example the company too).
5. **User field** and **Active field:** the columns that hold the person, and whether the row is active.
6. **Order field:** the order column (Approval Order). It sets the order for the "In order, one after another" rule.

### Who can submit

![Who can submit](../images/en/03-editor-initiators.png)

- **With an approval matrix:**
  1. **Participation field:** choose the participation column (Participation).
  2. **Value for initiators:** choose the value that means initiator (Initiator).
  - Then only the people in these rows **for the record's project** can submit it, and any one of them is enough. These rows **never review**.
  - If a project has no initiator row, **nobody** can submit its records, and a clear message appears.
- **Without an approval matrix** (or if you leave the Participation field empty): choose **Users** and/or **Roles**. If you leave them empty, anyone who can view the record can submit it.

### Steps

![Step setup](../images/en/04-editor-step.png)

For each step:

1. **Step title:** shown on the request page and in the timeline.
2. **Agreement:** **All reviewers must approve**, **One approval is enough**, or **In order, one after another** ([the difference](02-concepts.md#agreement-rules-in-a-step)).
3. **Reviewers:** where they come from:
   - **Specific users:** you choose them by name. With the "In order, one after another" rule, **Order of the users** appears under them, with ▲▼ arrows to change the order.
   - **A user field on the record:** such as "department manager" on the record itself.
   - **Both.**
   - **From the approval matrix:** all the approver rows that match the record (same type and project, active), in the order column's order. Initiator rows are not counted.
4. **A note under the reviewers** (if the reviewers come from the matrix): it reminds you that the users of the matching rows are the reviewers of the step. There is nothing to choose: the table decides who.

> **Only one step** of a process can take its reviewers from the approval matrix. Two steps from the table would get the same people, so the editor refuses and says so.

Also:

- **If no reviewer is found:** **Refuse the submission** (the default), or **Skip this step**. Skipping is useful when some projects have no approvers in the table and the request should go on to the other steps.
- **Conditions:** the step runs only if all its conditions are met, such as "Total at least 100,000". With no conditions, it always runs.
- **Add step:** for more than one step. The request goes through them in order.

> **With an approval matrix:** make **one step, "In order, one after another"**, from the table, and let the order column (Approval Order) say who comes before whom in each project. If you need someone fixed in every project (such as the finance director), add them in another step with **Specific users**.

## Page 3: Notifications and options

![Notifications and options](../images/en/05-editor-options.png)

1. **Notification channel:** the channel used to send "Your approval is needed" to the reviewer, and the result to the submitter. Without a channel, nobody gets a notification.
2. **Request number format:** such as `LPO-{YYYY}-{seq:4}` (gives `LPO-2026-0001`). Under it you see the first number that will be used.
   - `{seq}` is the sequence, and `{seq:4}` means 4 digits.
   - `{YYYY}` is the year, `{YY}` is the last two digits of the year, and `{MM}` is the month. If the format has a year or a month, the sequence starts again each year or each month.
   - If you leave it empty, requests are numbered `#1`, `#2`…

On the same page:

- **Keep the record locked after approval.**
- **What the lock covers:** the lines locked with the record, the fields that stay editable, and **Lock records approved before**: below.
- **Fields set by the result** (optional): below.
- **Design the request page:** instead of the built-in page, you design the request page with the UI editor ([details](05-pages.md#request-page)).
- **Approval status field** (optional): below.
- **Item status field** (optional, line items processes only): below.
- **Block cancelling while records exist in** (optional): below.
- **Allow amending approved records** (optional, whole record processes only): below.
- **Enable the process.**

### What the lock covers

While a request is in review, and after approval with **Keep the record locked after approval**, nobody can change or delete the record. These settings say what else the lock covers, and what it lets through.

- **Lines locked with the record** (optional, whole record processes only): a one-to-many field of the record, such as a purchase order's lines. Its lines are locked with the record: none can be changed or deleted, and no line can be added to the record. The same lines are saved and set back with the record in an amendment.
- **Fields of the record that stay editable while locked**: for example notes, a delivery date, or a status. Leave **Any value** to allow any value, or choose the only values it may take, such as Closed and Cancelled for a status.
- **Fields of the lines that stay editable while locked** (**Fields of the items…** in a line items process): for example the quantity received of a purchase order's lines. Use **Add field** to add one.
- Creating and deleting stay refused, even with editable fields. A save that changes nothing, and values NocoBase computes (formulas, dates of change), never count as a change.
- **Lock records approved before:** the button appears once the process is saved with **Keep the record locked after approval**. It locks the records whose latest request of the process is approved, partially approved or cancelled, with their lines, as an approval would lock them now. Records under amendment, and records locked by another request, are left as they are. Use it after turning the lock on, or after adding the lines.

### Fields set by the result

Sets a field of the record when its request is **approved** (also an approved amendment) or when the approval is **cancelled**, for example the order's status becomes Approved, then Cancelled. Add a row with **Add field**, choose **When approved** or **When cancelled**, the field, and its value. It replaces a workflow that does the same. The value is written with the decision, like the approval status field: it passes the lock, does not change "Last updated at", and workflows on "after record updated" **do run**. Up to four fields.

### Approval status field

When you choose a field here, the plugin writes the record's **latest request status** to it every time it changes. You can then filter, sort, report and set permissions on the status in any table, like any other field.

- **Values written:** `in_review`, `approved`, `partially_approved`, `rejected`, `returned`, `withdrawn` and `cancelled`, and `in_amendment` (Under amendment) when the process allows amending approved records. A record without requests keeps the field empty.
- **The field:** a single line text or select field of the same collection, that accepts empty values (not required), not used as the title, for reviewers, in conditions or in the approval matrix.
- **Add an approval status field:** this button creates a select field named `approval_status` with every status as a choice, and chooses it. It is created with your own permissions in the collection manager.
- If a select field lacks some statuses (such as a field created before "Cancelled" existed), a warning lists them. The status is still saved, but shown as its raw value. The warning's **Add the missing choices** button adds them to the field with their labels, and keeps the choices it has.
- **Nobody can change the field by hand**, from the interface, the API or an import. A new record created with a value in the field (a copied or imported record) has the value removed.
- The status is written together with the decision, and does not change "Last updated at" or "Last updated by". Workflows on "after record updated" in this collection **do run** when the status changes.
- **Fill for existing records:** this button appears once the process is saved with the field (or with an item status field). It writes the latest request status to records that had requests before the setting, and each item's status to their items when there is an item status field. Records and items without requests are left as they are, and no workflow runs. One button fills both fields.
- If you change the field to another one or remove it, the values already written stay as they are. If the field is deleted from the collection, decisions go on and the status is no longer written.

> Direct SQL is outside this protection, as it is for record locking.

### Item status field

In a line items process, you can choose a field of the **items collection** (for example the lines of a purchase order), and the plugin writes **each item's status** to it. You can then filter and report on the items, such as "approved items not received yet", and workflows on the items collection know when an item is approved or rejected.

| Value       | Written when                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `in_review` | The item was submitted with the request and has no final decision yet.                                                        |
| `approved`  | The request is completed and the item is approved. An item approved at an earlier step stays `in_review` until the last step. |
| `rejected`  | The item is rejected, at any step, at once.                                                                                   |
| `returned`  | The request is returned to the submitter: undecided items only. Rejected items stay `rejected`.                               |
| `withdrawn` | The submitter withdrew the request: undecided items only.                                                                     |
| `cancelled` | The approved request is cancelled: all its items.                                                                             |

- An item without a request (added after the request was completed, or of a record never submitted) keeps the field empty. When the record is submitted again, all its items go back to `in_review`.
- **The field:** a single line text or select field of the items collection, that accepts empty values, is not a key or unique, and is not the field linking the item to the record.
- **Add an item status field:** creates a select field named `item_approval_status` with the six values as choices, and chooses it. **Add the missing choices** works as for the approval status field.
- The same protection: nobody can change the field by hand, and a new item created with a value has it removed.
- The write does not change "Last updated at" or "Last updated by", and workflows on "after record updated" in the items collection **run once for each item** whose status changes.
- Changing the process to "Whole record", or changing its items field, clears the setting.

### Block cancelling while records exist

An approved request can be cancelled ([Cancel an approved request](06-user-guide.md#cancel-an-approved-request)). But if goods were already received against a purchase order, cancelling it could leave the stock wrong. This setting refuses the cancellation while records of another collection point to the record.

- **Choices:** the many-to-one fields of other collections that point to the process's collection, such as the "Purchase order" field of a "Goods receipts" collection.
- With one or more such records, the cancellation is refused and the error says how many. They are counted **even when the person cancelling cannot see that collection**, and the message shows nothing of them.
- Every record counts, even a receipt that is itself cancelled.
- If the collection or the field is deleted after the setting, cancellations are refused until you change the setting.
- If someone creates a receipt at the very moment someone else cancels, both may succeed. This is rare, and the cancellation workflow can detect it.

### Amending approved records

Lets the submitter open an approved record for changes and send it for approval again ([Amend an approved record](06-user-guide.md#amend-an-approved-record)).

- **Lines:** the **Lines locked with the record** (above) are saved before the amendment, and set back with the record if the amendment is rejected, withdrawn or discarded.
- **Fields that cannot change in an amendment** (optional): for example the supplier, the project or the currency. An amendment changes quantities and prices, not who the order is for.
- **Approved lines cannot be deleted in an amendment** (on by default, with lines): the lines of the approved version can be changed but not deleted, so what was received against them stays linked. Lines added in the amendment can be deleted. Turn it off to allow deleting them.
- **Revision number field** (optional): an integer field of the record. It becomes 1 when an amendment is approved, then 2, and so on. Nobody can change it by hand, like the approval status field.
- **Approval status field:** if it is a select field, the editor asks you to add the missing "Under amendment" (`in_amendment`) choice with **Add the missing choices**.
- **Permission:** the setting alone is not enough. The user's role needs the `pm.mhd-approvals.amend` permission ([permissions](07-notifications-workflow.md#permissions)).
- **Database:** amendments need a new table. After updating the plugin, run `yarn nocobase upgrade`.

## Page 4: Review

![Review](../images/en/06-editor-review.png)

A summary of all the settings before saving. Click **Save**, and the process appears in the list:

![List of processes](../images/en/07-processes.png)

From the list you can **Edit** the process, or disable it without deleting it. A process that has requests cannot be deleted, but you can disable it.
