# MHD Approvals

Approval workflows for **NocoBase 2.x** (modern client): approve or reject individual line items, or a whole record, through sequential steps with parallel reviewers.

> **Status:** `1.0.0-alpha.1`, in active development. Not ready for production.

## Features (planned for 1.0)

- **Line-item approval:** reviewers approve some items and reject others; requests can end **Partially Approved**.
- **Whole-record approval** for single records such as suppliers or contracts.
- **Sequential steps** with parallel reviewers and **All / Any** agreement rules.
- **Conditional steps** (for example, “Finance only when total ≥ 10,000”) and reviewers taken from record fields.
- **Record locking:** the record and its items cannot be edited while in review, or after approval.
- **Native NocoBase review pages:** design the review screen with the standard NocoBase page designer; the plugin adds approval blocks and actions.
- **Notifications** through NocoBase Notification Manager, and an optional **Workflow** bridge.
- English and Arabic (RTL) interface.

## Requirements

- NocoBase 2.2.0 or later in the 2.x line, using the modern (V2) client.
- PostgreSQL or MySQL.

## Documentation

Step-by-step guides with screenshots are coming in `docs/`. The design and roadmap are in [docs/plan.md](docs/plan.md).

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
