# Tech

## Stack

- TypeScript everywhere, ESM (`"type": "module"`), Node 22, npm 10 workspaces.
- Tests: Vitest and fast-check (property-based).
- Lint and format: ESLint (flat config, typescript-eslint) and Prettier.
- Infrastructure: AWS CDK (TypeScript). Runtime on AWS: Lambda, HTTP API, DynamoDB on-demand, S3, CloudFront.
- Local runtime: in-memory storage, console email, fake payments.

## Pinned versions

- Every dependency is pinned to an exact version (`.npmrc` has `save-exact=true`). Never use `^` or `~`.
- Commit `package-lock.json`.
- TypeScript is pinned to 6.0.x because `typescript-eslint` does not yet support TypeScript 7. Revisit when it does.
- `@types/node` follows the Node major in `.nvmrc` (22).

## Rules

- No new dependency without a short ADR in `docs/adr/` (or a line in the relevant ADR) saying why it is needed. Prefer the standard library.
- Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). No `any` without a comment explaining why.
- Time: store instants in UTC and the business time zone as an IANA name. See `docs/adr/0007-utc-storage-iana-zones.md`.
- Secrets come from environment variables, never from code or config files that get committed.

## Commands

- `npm test` runs all tests once. `npm run lint`, `npm run typecheck`, `npm run format:check`.
- CI runs lint, typecheck and tests on every push and pull request.
- Update `CHANGELOG.md` under `[Unreleased]` for every user-visible change.
