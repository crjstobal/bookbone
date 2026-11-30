# 0005: Customer identity is a name plus an emailed code

Status: Accepted (2026-11-29)

## Context

When an agent books for a customer, the system needs to know who the customer is without forcing account creation, and it must work locally without accounts.

## Decision

A customer is identified by a name and an email address. The email receives a one-time code that confirms the hold (see ADR 0004). Identity sits behind an interface so other methods can be added later. Email is the only channel in v1.

## Consequences

- No passwords and no accounts in v1.
- Anyone who controls an inbox can book as that address. This is acceptable for small businesses and is limited by the confirmation code.
- Returning customers are matched by email.
- Class passes attach to the email identity.
