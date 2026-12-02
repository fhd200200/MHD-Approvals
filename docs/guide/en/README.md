# MHD Approvals user guide

The **MHD Approvals** plugin adds approval processes to NocoBase 2.x. It works for a purchase order, a payment certificate, a subcontractor, or any other record that is sent for approval. The record goes to reviewers in steps, and it stays locked until the request is finished.

This guide uses a real example: **approving local purchase orders (LPO)** for each project. The store keeper submits the request. Then the site engineer, the cost controller and the project manager approve it, one after another. All names and roles come from the **Approval matrix**.

## Contents

| #   | Page                                                                    | For                      |
| --- | ----------------------------------------------------------------------- | ------------------------ |
| 1   | [Install and update](01-install.md)                                     | Administrator            |
| 2   | [Core concepts](02-concepts.md)                                         | Everyone                 |
| 3   | [Set up an approval process](03-process.md)                             | Administrator            |
| 4   | [Approval matrix](04-approval-matrix.md)                                | Administrator            |
| 5   | [Add approval to your pages](05-pages.md)                               | Administrator            |
| 6   | [User guide: submit and approve](06-user-guide.md)                      | Initiators and reviewers |
| 7   | [Notifications, Workflow and permissions](07-notifications-workflow.md) | Administrator            |
| 8   | [FAQ and troubleshooting](08-faq.md)                                    | Everyone                 |

> The screenshots are generated automatically from a real browser test on NocoBase 2.2.53 (`e2e/guide-ar.spec.ts`), so they match the interface. The orange numbers on the screenshots are the order of the steps in the explanation. The screenshots show the Arabic interface. The English interface has the same layout with English labels.
