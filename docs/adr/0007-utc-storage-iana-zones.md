# 0007: UTC instants plus IANA time zones

Status: Accepted (2026-11-29)

## Context

Opening hours, "Tuesday at 10", and cancellation cutoffs are local concepts. Daylight saving changes make some local times not exist (spring forward) and others occur twice (fall back).

## Decision

- Store every instant in UTC.
- Store the business time zone as an IANA name in `bookbone.config.ts`.
- Opening hours and recurring schedules are stored as local wall-clock rules and expanded to instants for a given date in the business zone.
- Tool inputs and outputs use ISO 8601 with an offset.
- Use one well-tested time library for zone conversion. The choice (Temporal polyfill or Luxon) is made in the core engine spec and recorded there, because of the "no new dependency without an ADR" rule.

## Consequences

- Slot lengths on transition days follow real elapsed time.
- Property tests cover DST transitions for several zones.
- Nonexistent local times are rejected with a clear error. Ambiguous local times require an offset.
