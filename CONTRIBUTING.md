# Contributing

## Workflow

1. Branch from `main`.
2. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
3. Run `npm run check` before pushing.
4. Open a pull request using the template. CI must pass.

## Code rules

- TypeScript strict mode; no `any`.
- Approval rules live in `src/server/engine` as pure functions with tests. Database and NocoBase code call the engine; they never re-implement its rules.
- Every server action validates its input, checks permissions, and runs in a transaction.
- New behavior needs tests. The engine keeps at least 95% line coverage.
- User-facing text goes through i18n (English and Arabic).

## Layout

```
src/server/engine   Pure approval rules (steps, decisions, submission policy)
docs/               Plan and user documentation
```
