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
- Records and their items are locked against changes made through NocoBase while in review. Direct SQL and writes with hooks disabled are outside this boundary.
- Password, token, and hidden fields are never stored in snapshots or notifications.
