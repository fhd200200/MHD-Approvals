# Contributing

## Workflow

1. Branch from `main`.
2. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
3. Run `npm run check` before pushing.
4. Open a pull request using the template. CI must pass.

## Running tests

Unit tests need nothing else:

```bash
npm test
```

Integration tests start a real NocoBase server against PostgreSQL or MySQL. The settings come from environment variables, then `.env.test` (git-ignored), then `.env.test.example`. Use a disposable database: the tests drop and recreate everything in it.

```bash
npm run test:integration
```

```bash
npm run test:mysql
```

## Code rules

- TypeScript strict mode; no `any`.
- Approval rules live in `src/server/engine` as pure functions with tests. Database and NocoBase code call the engine; they never re-implement its rules.
- Every server action validates its input, checks permissions, and runs in a transaction.
- New behavior needs tests. The engine keeps at least 95% line coverage.
- User-facing text goes through i18n (English and Arabic).

## Layout

```
src/server/engine          Pure approval rules (steps, decisions, submission policy)
src/server/plugin.ts       NocoBase plugin: resource, actions, ACL snippets
src/server/service.ts      Operations: authorise, run the engine, persist
src/server/store.ts        Row-level persistence of requests, items, tasks, decisions, events, locks
src/server/guards.ts       Database hooks that enforce record locks
src/server/access.ts       ACL and data-scope checks
src/server/metadata.ts     Process validation against collection metadata, audit snapshots
src/server/validation.ts   Input schemas (zod)
src/server/__integration__ Integration tests against a real NocoBase server
docs/                      Plan, API reference and user documentation
```
