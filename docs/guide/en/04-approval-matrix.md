# 4. Approval matrix

[← Contents](README.md)

The approval matrix is an ordinary NocoBase collection. **You build it and fill it.** For each project it says who submits, who approves, and in what order. This way **one process** serves all projects: when you change a project manager, you edit a row in the table, without opening the process settings.

## Suggested table layout

| Column                          | Type                              | Why it is needed                                                                                   |
| ------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------- |
| Approval Order (ترتيب الاعتماد) | Integer                           | The order of approvers for the "In order, one after another" rule. Equal numbers approve together. |
| Approval Type (نوع المستند)     | List (LPO, subcontractor, …)      | So that each process takes only its own rows.                                                      |
| Project (المشروع)               | Link to the projects collection   | The row matches the project of the record. You can add the company too.                            |
| User (المستخدم)                 | Link to users                     | The person.                                                                                        |
| Roles (الدور)                   | Link to NocoBase roles, or a list | The step in which the person approves.                                                             |
| Participation (نوع المشاركة)    | List: Initiator / Approver        | Who submits and who approves.                                                                      |
| Is Active (مفعّل)                | True/false                        | Disabled rows are not counted.                                                                     |

> The role in the row does **not** have to be the same as the person's role in NocoBase permissions. It only says in which step this person approves.

## Example

| Order | Type | Project                                  | User                              | Role            | Participation |
| ----- | ---- | ---------------------------------------- | --------------------------------- | --------------- | ------------- |
| –     | LPO  | Al-Nayefa West Hills (النايفة ويست هيلز) | Iman Abdelaziz (إيمان عبد العزيز) | Store Keeper    | Initiator     |
| –     | LPO  | Al-Nayefa West Hills                     | Nour Hassan (نور حسن)             | Store Keeper    | Initiator     |
| 1     | LPO  | Al-Nayefa West Hills                     | Mostafa El-Kholy (مصطفى الخولي)   | Site Engineer   | Approver      |
| 2     | LPO  | Al-Nayefa West Hills                     | Amira El-Gamal (أميرة الجمال)     | Cost Control    | Approver      |
| 3     | LPO  | Al-Nayefa West Hills                     | Ahmed El-Sayed (أحمد السيد)       | Project Manager | Approver      |

With a process that has one step, **In order, one after another**, with the three roles:

- **Iman or Nour** can submit the purchase orders of this project. If one is on leave, the other submits.
- The request goes to **Mostafa** first. After Mostafa approves, it goes to **Amira**, and then to **Ahmed**.
- Anyone else who tries to submit gets a "not allowed" message.

## Important rules

- **Matching:** the plugin takes the rows whose **type** is the process type, that are **active**, and that **match the record** on all the match fields (such as the project). If the record itself has no project, no row matches it.
- **Order:** rows without an order number come last, and they approve together.
- **Duplicate person:** if the same person appears in more than one row in the same step, they are counted once, at their first turn.
- **Initiator rows** (Participation = Initiator) never approve, even if their role is chosen in a step. A row whose participation is empty is counted as an approver.
- **If a step has nobody** in the table for this project: the request is refused at submission with a clear message, unless the step is set to **Skip this step**.
- **When it is read:** the table is read **at submission**, and the reviewers are saved on the request. So if you edit the table, it affects new requests only, not running ones. If someone is removed from the initiator rows, the resubmit button disappears for them.
- **Limit:** if more than 1000 rows match one record, the submission is refused. Narrow the table by type, project and active flag.
- **Permissions:** the plugin reads the table with system permissions, so the submitter does not need permission to see the table.
