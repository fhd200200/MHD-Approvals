# Security policy

## Reporting a vulnerability

Do **not** open a public issue for a security problem. Use GitHub's **private vulnerability reporting** (Security → Report a vulnerability) on this repository.

Please include the affected version, steps to reproduce, and the impact. You will receive an acknowledgement within 3 business days.

## Supported versions

Only the latest released version receives security fixes while the project is pre-1.0.

## Security model (summary)

- The server is the only authority. Every action re-checks authentication, step assignment, item state, and the request version; the client only displays what the server allows.
- Reading a request requires read access to its source record under the user's NocoBase roles and data scopes.
- Internal approval collections are not reachable through the generic REST API.
- Decisions are immutable and unique per reviewer, item, and step at the database level.
- Steps and reviewers are frozen when a request is submitted; editing a process never changes running requests.
- Records and their items are locked against changes made through NocoBase while in review. Every node checks the lock table directly (no cache), so locks hold across a cluster. Writes to a collection used by a process must run in a database transaction; NocoBase's own repository and REST writes always do. Direct SQL and writes with hooks disabled are outside this boundary.
- The audit snapshot returned with a request is filtered by the reader's current permissions: only fields they may view on the source and item collections, and only items within their data scope.
- Lists show requests only to their submitter, their reviewers, or holders of the `listAll` capability. Opening a request also requires view access to its source record. Lists show request metadata (title, status, process); a participant who later loses access to the source record can still see that metadata in their own lists, but cannot open the request.
- Concurrent actions are serialised with database row locks and a request version: a stale or duplicate action is refused rather than applied twice.
- Password, token, and hidden fields are never stored in snapshots or notifications.
