# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Repository scaffold: npm workspaces, TypeScript, Vitest, fast-check, ESLint, Prettier, all with exact pinned versions.
- MIT license.
- Kiro steering documents in `.kiro/steering/`.
- Kiro hooks in `.kiro/hooks/`.
- Architecture decision records in `docs/adr/`.
- GitHub Actions workflow running lint, typecheck and tests.
- Booking engine core in `packages/core`: services and staff catalog, availability, holds with confirmation codes, direct booking, cancellation, rescheduling, idempotency keys, and DST-safe time handling through `temporal-polyfill` (ADR 0011).
- Local adapters: in-memory storage and console email, plus a reusable Storage_Port contract suite.
- ESLint architecture rules that keep adapters, network imports and `Date.now()` out of `packages/core`.
