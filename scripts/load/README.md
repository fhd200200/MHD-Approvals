# Load tests

These scripts measure the approvals plugin under load, through the HTTP API.

**Use a test server only.** The scripts create users, collections and records, and `bulk-requests.sql` writes directly to the database.

## Running

1. Start a NocoBase server with the plugin on a fresh database, for example with `scripts/e2e-app.sh <app-dir>`.
2. Run the phases in this order:

```bash
node scripts/load/run.mjs setup    # 100 users (lt_u1..lt_u100), collections lt_*, 4 processes
node scripts/load/run.mjs writes   # 600 creates and updates, on a plain collection and an approval one
node scripts/load/run.mjs submit   # 300 concurrent submissions; 50 records submitted twice at once
node scripts/load/run.mjs decide   # 150 concurrent approvals; 50 double clicks
node scripts/load/run.mjs heavy    # 1000 items, 100 reviewers, 1000 matrix rows
node scripts/load/run.mjs reads    # list (all / pending / involved / mine / search), statuses, eligibility
```

Environment variables:

| Variable                            | Meaning                                | Default                          |
| ----------------------------------- | -------------------------------------- | -------------------------------- |
| `LOAD_URL`                          | The server's address                   | `http://127.0.0.1:13000`         |
| `LOAD_ADMIN`, `LOAD_ADMIN_PASSWORD` | The administrator's sign-in            | `admin@nocobase.com`, `admin123` |
| `LOAD_CONCURRENCY`                  | How many requests run at once          | 30                               |
| `LOAD_STATE`                        | The file that keeps ids between phases | a file in the system temp folder |

## Testing reads with a large history

`bulk-requests.sql` adds requests directly in PostgreSQL, together with their records, tasks and locks. Run it after `setup`:

```bash
psql -v n=100000 -v process=<the "Load record" process id> -v first_user=<id of lt_u1> \
     -f scripts/load/bulk-requests.sql <database>
node scripts/load/run.mjs reads
```

## What to look at

- **`writes`:** run it with the plugin enabled, then disabled (`yarn nocobase pm disable @mhd/plugin-approvals`). The difference is the plugin's cost on every write in NocoBase. The lock guard checks writes to every business collection, not only the ones a process uses.
- **`submit` and `decide`:** the double submissions and double clicks must each pass exactly once. The other attempt must fail with `SUBMISSION_ACTIVE` or `STALE_REQUEST`.
- **`p50` and `p95`:** the time within which half, and 95%, of the requests finished. With a high `LOAD_CONCURRENCY` on a single NocoBase process, these times include waiting for that process.
