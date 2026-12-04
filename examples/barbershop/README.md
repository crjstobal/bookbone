# Barbershop example

A fictional barbershop in Madrid (Barbería Sombra) that shows the **services** booking model: the customer picks the service first, the service sets the duration, the buffer and the eligible barbers, and each barber is a resource with capacity 1.

The example is configuration, seed data and branding. It contains no booking logic. Availability, holds, confirmation, cancellation, rescheduling, idempotency and time zones all come from `@bookbone/core`.

It runs with no AWS account, no keys and no network.

## Run it

You need Node 22 (see [`.nvmrc`](../../.nvmrc)). From the repository root:

```sh
npm install
npm run dev
```

`npm run demo:barbershop` starts the same demo. Later specs will replace `npm run dev` with the full local runtime, so use `demo:barbershop` if you want a command that stays stable.

The demo walks the customer journey in eight numbered steps and exits with code 0 when every step ends as expected. If the Node major version is not 22, it stops and names the required version.

## What the demo shows

Excerpt of the real output. Hold identifiers, confirmation codes and management tokens are random and differ on each run.

A hold does not book anything. The customer's code arrives by email, and only that code turns the hold into a confirmed booking. The demo prints each step's result and, indented under it, the emails that step sent. The seed appointments send emails too, but the demo does not print them; step 1 shows only their count.

```text
OK  3. Create a hold on the first slot
Hold: 9c1053ba157100bed02c986c8b73ebf9 (held)
Expires at: 2026-12-07T09:15:00Z
Slot: 09:30 Europe/Madrid | 2026-12-09T08:30:00Z | Marco
    [email] To: gael.ficticio@example.com
    [email] Subject: Your confirmation code
    [email] Body:
    Your confirmation code is NVJWK8G2. Use it before 2026-12-07T09:15:00Z to confirm your appointment.
OK  4. Confirm the hold with the emailed code
Booking: 9c1053ba157100bed02c986c8b73ebf9 (confirmed)
Management_Token: Z26Dl9TD29vZRvf4Du0moKq7Kv3Lw2GZLCxGqvN6t-I (shown for the demo only)
    [email] To: gael.ficticio@example.com
    [email] Subject: Your appointment is confirmed
    [email] Body:
    Your appointment 9c1053ba157100bed02c986c8b73ebf9 is confirmed for 2026-12-09T08:30:00Z.
```

Availability respects the shop calendar. Monday is closed and 2026-12-08 is a configured holiday:

```text
OK  2. List availability for Men's Cut
2026-12-07: no slots (shop closed on Monday)
2026-12-08: no slots (Holiday on 2026-12-08)
2026-12-09: 87 slots, first 3:
  09:30 Europe/Madrid | 2026-12-09T08:30:00Z | Marco
```

Two services in one booking, placed back to back with the same barber:

```text
OK  7. Book Men's Cut then Beard Trim
Booking: ce9da67a25c2764fdc299d4d3b6fc813 (confirmed)
Men's Cut with Lucía: 2026-12-09 10:00 -> 10:20 (2026-12-09T09:00:00Z -> 2026-12-09T09:20:00Z)
Beard Trim with Lucía: 2026-12-09 10:20 -> 10:40 (2026-12-09T09:20:00Z -> 2026-12-09T09:40:00Z)
Blocks are consecutive: yes (first ends 2026-12-09T09:20:00Z, second starts 2026-12-09T09:20:00Z)
```

A second booking on the same barber and an overlapping time is refused by the engine. The demo has no overlap check of its own:

```text
OK  8. Try to double book the same barber
Rejected as expected: SLOT_UNAVAILABLE
Existing booking unchanged, overlapping slot offered for Lucía: no
```

Steps 5 and 6 reschedule and cancel the booking with the management token alone, and step 6 shows the released slot offered again.

## Adapt it for a client

Edit these files, all under `src/`. Do not edit engine code.

| File                 | What to change                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `bookbone.config.ts` | Business name, time zone, services (duration, buffer, eligible staff), staff working hours and time off, holidays, lead time, hold duration |
| `presentation.ts`    | Display names, descriptions and prices for each service and staff member, and the branding colors                                           |
| `branding/logo.svg`  | The logo                                                                                                                                    |
| `seed.ts`            | The starting appointments (3 to 10, all on valid slots, with `@example.com` customers)                                                      |

Display data (price, colors, logo) lives in `presentation.ts`, beside the engine configuration and not inside it. The engine drops fields it does not know, so putting them in the engine config would lose them without an error. Keep every identifier in `presentation.ts` in sync with `bookbone.config.ts`. The tests fail and name the identifier if they drift.

## Environment variables

Neither variable is required.

| Variable                 | Effect                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOOKBONE_DEMO_CLOCK`    | Set to `system` to use the machine clock. Unset, or any other value, uses a fixed clock at Monday 2026-12-07 10:00 Madrid time, so the output is the same on every run. |
| `BOOKBONE_OWNER_API_KEY` | Owner credential for the demo. Unset, the demo generates a random 128-bit credential for each run. The demo never prints it.                                            |

The demo reads these from the process environment. It does not load `.env` files. `.env.example` lists the placeholders. For example:

```sh
BOOKBONE_DEMO_CLOCK=system npm run dev
```

With the system clock the dates in the output follow the real date. The seed appointments are fixed to 9 to 11 December 2026. They book normally while the real date is before then, and the demo seeds them on top of the real availability. Once that date has passed, the engine rejects them (they are in the past, inside the minimum lead time) and step 1 fails with the engine error. To use the system clock after that, move the dates in `src/seed.ts` forward to open days. The remaining steps choose their slots from the live availability, so they work on any date.

## Notes

- The display price is informational. Nothing in the engine reads it.
- This example has no deposits or payments.
- Classes and tables are other booking models. They get their own examples (`examples/pole-studio`, `examples/restaurant`), which do not exist yet.
- Seed appointments are created through the engine (`bookDirect` with the owner credential), never by writing to storage.

## Tests

```sh
npm test
```

Tests call the demo flow directly with a fixed clock. They cover the configuration, catalog and branding consistency, seeding, hold expiry, the wrong-code rejection, reschedule and cancel, multi-service blocks, the double-booking rejection, and import boundaries.

## Related

- Booking invariants that the engine must keep: [`.kiro/steering/booking-invariants.md`](../../.kiro/steering/booking-invariants.md)
- [ADR 0001: single-tenant deployment](../../docs/adr/0001-single-tenant-deployment.md)
- [ADR 0004: hold, then confirm](../../docs/adr/0004-hold-then-confirm.md)
- [ADR 0007: UTC storage with IANA zones](../../docs/adr/0007-utc-storage-iana-zones.md)
- [ADR 0012: tsx for running TypeScript examples](../../docs/adr/0012-tsx-for-running-typescript-examples.md)
