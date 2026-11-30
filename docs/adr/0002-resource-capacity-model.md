# 0002: Every booking is a resource with capacity over a time window

Status: Accepted (2026-11-29)

## Context

Bookbone supports three models: services with variable duration and staff, group classes with a waitlist, and restaurant tables with party size. Building three engines would triple the invariants to test.

## Decision

The engine has one concept: a bookable resource with a capacity over a time window.

- A barber is a resource with capacity 1. A service sets the duration and buffer.
- A class occurrence is a resource with capacity N (for example 6 poles).
- A table is a resource with capacity 1 and a party-size range. Tables can be combined.

The invariants (no overlap, capacity never exceeded, cancel frees capacity) are written once against this model.

## Consequences

- One core, one set of property tests, three examples.
- Model-specific rules (waitlist, deposits, table fitting) sit on top of the core and must not bypass it.
- Class passes and memberships are a separate layer that grants credits for bookings.
