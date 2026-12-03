# 0011: temporal-polyfill for time handling

Status: Accepted (2026-12-04)

## Context

ADR 0007 deferred the choice of time library to the core engine spec, and the rule "no new dependency without an ADR" applies. Requirement 20 needs the engine to reject nonexistent local times (spring-forward gaps) and ambiguous local times (fall-back overlaps) explicitly. Native `Temporal` is enabled by default only from Node 26, and this project pins Node 22, so a runtime library is required.

Luxon resolves both kinds of local time silently and has no reject mode. `temporal-polyfill` supports `disambiguation: 'reject'` as a first-class option. `@js-temporal/polyfill` offers the same API but is heavier and pulls in `jsbi`.

## Decision

- Use `temporal-polyfill` as the sole date/time library in `packages/core`. Do not use `@js-temporal/polyfill` or Luxon.
- Access it only through a small internal `time/` module, so the dependency can be swapped for native `Temporal` later (the project's own codemod covers this).

## Consequences

- One new dependency, pinned to an exact version, as `.npmrc` sets `save-exact=true`.
- Domain code uses `Temporal` shapes (`Instant`, `ZonedDateTime`, `PlainDateTime`), which map onto the spec's local-time terms.
- Revisit this decision when the minimum Node version reaches 26 and native `Temporal` is available without a polyfill.
