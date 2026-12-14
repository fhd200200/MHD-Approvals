# 5. Add approval to your pages

[← Contents](README.md)

The plugin does not create pages by itself. You add its blocks and buttons to your pages with the normal NocoBase UI editor. Turn on the UI editor from the icon at the top, then use **Add block**, **Fields** and **Actions** like any other block.

| What you add                                             | Where                           | What it does                                                                                               |
| -------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Column **Approval status**                               | Records table                   | The status of the latest request of each record (In review, Approved, …).                                  |
| Button **Submit for approval**                           | Table rows or a details block   | Sends the record for approval.                                                                             |
| Button **Request amendment**                             | Table rows or a details block   | Opens an approved record for changes ([details](06-user-guide.md#amend-an-approved-record)).               |
| Block **Approval actions**                               | Record popup                    | The request status, the step, the roles, and the Approve / Reject / Return for changes / Withdraw buttons. |
| Block **Approval timeline**                              | Record popup                    | The whole history of the request: who did what, when, and their comment.                                   |
| Column **Item status**                                   | Items table in the record popup | The status of each item in the request.                                                                    |
| Two buttons **Approve selected** and **Reject selected** | Items table in the record popup | Approve or reject the selected items.                                                                      |
| Block **Approval requests**                              | Any page                        | The list of requests: Waiting for me, Submitted by me, Involving me, All.                                  |

## Records page (purchase orders)

1. Create a page (**Add menu item → Modern page (v2)**), and add the **local purchase orders** table to it with **Add block → Table**.
2. From **Fields**, add your columns, and also **Approval status**:

![Approval status column](../images/en/08-admin-status-column.png)

3. From the **Actions** column of the table, add **Submit for approval** and **View**.

## Record popup

Open **View** on any row. In the popup, from **Add block**, add **Approval actions** and **Approval timeline**:

![Popup blocks](../images/en/09-admin-popup-blocks.png)

To approve items from the popup:

1. **Add block → Table → Associated records →** the items.
2. From **Fields**, add the item columns, and with them **Item status**.
3. From **Actions**, add **Approve selected** and **Reject selected**.

The result (from the reviewer's screen):

![Record popup](../images/en/18-record-popup.png)

## Requests page

Create an "Approvals" page, and add the **Approval requests** block to it:

![Approval requests block](../images/en/10-admin-requests-block.png)

From the block settings (in the UI editor) you can control:

- **Tabs:** which tabs show and in what order. The first one is the one that opens.
- **Columns:** which columns show and in what order (Request no., Title, Approval process, Status, Current step, Submitted by, Submitted at, Completed at).
- **Page size.**
- **Search and filters:** shown or not.
- **Approve or reject several at once:** in the "Waiting for me" tab.

> The **All** tab shows only to the administrator, or to any role that has the `listAll` permission ([Permissions](07-notifications-workflow.md#permissions)).

## Request page

When you click any request in the list or in the notification, the request page opens. It has two forms:

- **The built-in page** (the default): the status, the buttons, the submitted values, the items with their status, and the timeline. It shows the **values at the time of submission**.
  - The submitted values leave out the fields the plugin writes itself: the approval status field and the revision number field. They are not part of the document, so they are not shown, for older requests too.
- **A designed page:** turn on **Design the request page** in the process. Then open any request of this process and turn on the UI editor.
  - The button **Create the default page** appears. It adds the approval actions, the record's details, the items, and the timeline.
  - Change it like any other page. There is one design for each process, and it shows to everyone who can open the request.
  - The designed page shows the record **as it is now**. While the record is locked, this is the same as the submitted values.
