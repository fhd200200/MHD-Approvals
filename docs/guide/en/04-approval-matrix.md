# 4. Approval matrix

[← Contents](README.md)

The approval matrix is an ordinary NocoBase collection. **You build it and fill it.** For each project it says who submits, who approves, and in what order. This way **one process** serves all projects: when you change a project manager, you edit a row in the table, without opening the process settings.

## Suggested table layout

| Column         | Type                            | Why it is needed                                                                                   |
| -------------- | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| Approval Order | Integer                         | The order of approvers for the "In order, one after another" rule. Equal numbers approve together. |
| Approval Type  | List (LPO, subcontractor, …)    | So that each process takes only its own rows.                                                      |
| Project        | Link to the projects collection | The row matches the project of the record. You can add the company too.                            |
| User           | Link to users                   | The person.                                                                                        |
| Participation  | List: Initiator / Approver      | Who submits and who approves.                                                                      |
| Is Active      | True/false                      | Disabled rows are not counted.                                                                     |

> The table has **no role column**. A person's role belongs to their user in NocoBase; a copy in the table would be wrong as soon as they are promoted or moved. The table only says who approves and in which order. If your table has a role column for another reason, the plugin ignores it.

## Example

| Order | Type | Project              | User             | Participation |
| ----- | ---- | -------------------- | ---------------- | ------------- |
| –     | LPO  | Al-Nayefa West Hills | Iman Abdelaziz   | Initiator     |
| –     | LPO  | Al-Nayefa West Hills | Nour Hassan      | Initiator     |
| 1     | LPO  | Al-Nayefa West Hills | Mostafa El-Kholy | Approver      |
| 2     | LPO  | Al-Nayefa West Hills | Amira El-Gamal   | Approver      |
| 3     | LPO  | Al-Nayefa West Hills | Ahmed El-Sayed   | Approver      |

With a process that has one step, **In order, one after another**, from the approval matrix:

- **Iman or Nour** can submit the purchase orders of this project. If one is on leave, the other submits.
- The request goes to **Mostafa** first. After Mostafa approves, it goes to **Amira**, and then to **Ahmed**.
- Anyone else who tries to submit gets a "not allowed" message.

## Important rules

- **Matching:** the plugin takes the rows whose **type** is the process type, that are **active**, and that **match the record** on all the match fields (such as the project). If the record itself has no project, no row matches it. Match fields must be text, a number, a date, a select or a many-to-one link. **JSON** fields are not accepted, because anyone who edits the record could write a value in them that matches a project that is not theirs.
- **Order:** rows without an order number come last, and they approve together.
- **Duplicate person:** if the same person appears in more than one row, they are counted once, at their first turn.
- **Initiator rows** (Participation = Initiator) never approve. A row whose participation is empty is counted as an approver.
- **Only one step** of a process can take its reviewers from the table, because any other step from the table would get the same people.
- **If the project has no approvers** in the table: the request is refused at submission with a clear message, unless the step is set to **Skip this step**.
- **When it is read:** the table is read **at submission**, and the reviewers are saved on the request. So if you edit the table, it affects new requests only, not running ones. If someone is removed from the initiator rows, the resubmit button disappears for them.
- **Limit:** if more than 1000 rows match one record, the submission is refused. Narrow the table by type, project and active flag.
- **Permissions:** the plugin reads the table with system permissions, so the submitter does not need permission to see the table.
