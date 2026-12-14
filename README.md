# MHD Approvals

Approval workflows for **NocoBase 2.x** (modern client): approve or reject individual line items, or a whole record, through sequential steps with parallel reviewers.

> **Status:** `1.0.0-beta.15`. Feature-complete for 1.0 and tested end to end on NocoBase 2.2.53; not yet recommended for production.

## Features

- **Line-item approval:** reviewers approve some items and reject others; requests can end **Partially Approved**.
- **Whole-record approval** for single records such as suppliers or contracts.
- **Sequential steps** with **All / Any / In order** agreement rules: in order, reviewers decide one after another, and each is notified when their turn comes.
- **Approval matrix:** reviewers, their order and who may submit come from your own table, per project (or company) and document type, so one process serves every project.
- **Conditional steps** (for example, “Finance only when total ≥ 10,000”), reviewers taken from record fields, and steps skipped when a project has nobody for them.
- **Record locking:** the record and its items cannot be edited while in review, or after approval.
- **Request numbers** per process (for example `LPO-2026-0001`).
- **Native NocoBase pages:** add the approval blocks, columns and actions with the standard UI editor: submit, approval status, approval actions and timeline, item status, approve/reject selected items, and an "Approval requests" list with search, filters and bulk decisions. Each process can also replace the built-in request page with a page designed in the UI editor.
- **Notifications** through NocoBase Notification Manager, and an optional **Workflow** bridge: an "Approval event" trigger and a "Submit for approval" node.
- English and Arabic (RTL) interface.

## Requirements

- NocoBase 2.2.0 or later in the 2.x line, using the modern (V2) client.
- PostgreSQL or MySQL.

## Installation

1. Download `mhd-plugin-approvals-<version>.tgz` from the [Releases](../../releases) page, and check it against the `.sha256` file next to it (`shasum -a 256 -c <file>.sha256`).
2. In NocoBase, open **Settings → Plugin manager → Add & Update → Upload plugin**, and choose the archive.
3. Enable **MHD Approvals**. Its settings are under **Settings → MHD Approvals**.

To build the archive yourself: `npm ci && npm run package` (written to `release/`).

## Documentation

**User guide (Arabic, with screenshots):** [docs/guide/ar](docs/guide/ar/README.md). English: [docs/guide/en](docs/guide/en/README.md). The design and roadmap are in [docs/plan.md](docs/plan.md).

## Development

```bash
npm ci
```

```bash
npm run check
```

`npm run check` runs formatting, lint, type checks, and tests. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## License

Proprietary. All rights reserved. See [LICENSE](LICENSE).
