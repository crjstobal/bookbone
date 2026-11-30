# Booking invariants

These rules must never break. Any change to the engine, storage adapters or tools must keep them, and each one has property-based tests (fast-check).

1. **No double booking.** Two confirmed bookings never overlap on the same resource, even when two agents book at the same moment. Claims are atomic in the storage port.
2. **Time zones and DST.** Instants are stored in UTC with the business's IANA time zone. Local-time round trips, slot lengths, and opening hours stay correct on spring-forward and fall-back days.
3. **No confirmation without the customer.** An agent can create a hold. Only the customer's confirmation code (or an owner API key) turns a hold into a confirmed booking. Holds expire and free their slot. An unconfirmed hold never counts as a confirmed booking.
4. **Idempotency.** Repeating a request with the same idempotency key yields the same result and exactly one booking.
5. **Cancel frees capacity.** Cancelling releases the spot immediately and promotes the waitlist in first-in-first-out order.

## Related rules

- **Capacity** is never exceeded.
- **Pass credits** never go below zero.
- **Deposit state machine** (required, paid, refunded, forfeited) only makes legal transitions.
- **Cancellation cutoffs and lead times** are evaluated in the business time zone.

## For the agent working on this repo

- Before changing engine code, read the property tests that cover the affected invariant.
- Never weaken or delete a property test to make a change pass. If an invariant must change, write an ADR first.
- Use the injected clock and seeded randomness so failures reproduce.
