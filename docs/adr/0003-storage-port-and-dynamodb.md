# 0003: Storage port, in-memory locally and DynamoDB on AWS

Status: Accepted (2026-11-29)

## Context

Requirements: `npm run dev` with no accounts, near-zero idle cost on AWS, and atomic claims so two agents cannot double-book. PocketBase was considered. It uses embedded SQLite on a single server, scales only vertically, does not run on Lambda, and its FAQ states there are no maintenance or support promises. It would also need an always-on server, which conflicts with the one-command serverless deploy.

## Decision

Core depends on a storage port. Two adapters ship: in-memory (local default) and DynamoDB (AWS).

On DynamoDB, a booking claims one item per resource per time slot with a conditional write (`attribute_not_exists`). Multi-slot bookings use `TransactWriteItems`, so all slots are claimed or none. Holds use a TTL attribute plus an explicit expiry check on read, because TTL deletion is not immediate. Idempotency keys are stored with a conditional write.

DynamoDB on-demand billing has no idle capacity cost. The exact prices have not been verified yet: check the current pricing page before quoting numbers in the README.

## Consequences

- Both adapters must pass the same storage contract tests and concurrency properties. DynamoDB Local is used for the second.
- Access patterns must be designed up front (single-table design is likely). This happens in the DynamoDB spec.
- PocketBase can be added later as another adapter. It is not part of v1.
