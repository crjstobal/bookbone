# 0004: Agents create holds, customers confirm

Status: Accepted (2026-11-29)

## Context

An AI agent must not be able to commit a customer to a booking without the customer's agreement. The agent also needs to reserve a slot while it asks.

## Decision

Booking has two steps. The public `create_booking` tool creates a **hold** that blocks the slot for a short time. The customer confirms with a one-time code sent to their email. Only that code, or an owner API key, turns a hold into a confirmed booking. Unconfirmed holds expire and free the slot.

## Consequences

- A slot can be briefly unavailable because of someone else's hold. The hold duration is configurable.
- Holds count toward capacity checks but never count as confirmed bookings.
- Confirmation codes are single-use, short-lived and rate-limited.
- The email add-on is needed to deliver codes in production. Locally, codes print to the console.
