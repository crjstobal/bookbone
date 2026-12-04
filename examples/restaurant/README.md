# Restaurant example

A fictional restaurant in Tokyo (Nori Dining) that shows the **tables** booking model on the same engine as the other examples. Each table is a resource with capacity 1. Each party size is a service, and the service sets the duration, the buffer and the eligible tables.

| Service      | Duration | Buffer | Eligible tables                   |
| ------------ | -------- | ------ | --------------------------------- |
| `party-of-2` | 90 min   | 15 min | `t1` to `t4` (2-tops), `t5`, `t6` |
| `party-of-4` | 105 min  | 15 min | `t5`, `t6` (4-tops), `t7`         |
| `party-of-6` | 120 min  | 15 min | `t7` (6-top), `t8` (8-top)        |

A party of 2 is offered a 4-top only when the 2-tops are taken at that time. The demo shows this.

The example is configuration, seed data and branding. It contains no booking logic. Availability, holds, confirmation, cancellation, rescheduling, idempotency and time zones all come from `@bookbone/core`. It shares no code with the barbershop or consultant examples.

It runs with no AWS account, no keys and no network.

## Run it

You need Node 22 (see [`.nvmrc`](../../.nvmrc)). From the repository root:

```sh
npm install
npm run demo:restaurant
```

The demo walks the customer journey in ten numbered steps and exits with code 0 when every step ends as expected. If the Node major version is not 22, it stops and names the required version.

## What the demo shows

Excerpt of the real output. Hold identifiers, confirmation codes and management tokens are random and differ on each run.

A hold does not book anything. The customer's code arrives by email, and only that code turns the hold into a confirmed booking. The demo prints each step's result and, indented under it, the emails that step sent. The seed reservations send emails too, but the demo does not print them. Step 1 shows only their count.

```text
OK  1. Load configuration and seed reservations
Business: Nori Dining
Time zone: Asia/Tokyo
Seeded reservations: 9
OK  3. Create a hold on a Table for 4
Hold: 977e12b20ba2f262832341876223df2c (held)
Expires at: 2026-12-07T09:15:00Z
Slot: 2026-12-08 11:30 Asia/Tokyo | 2026-12-08T02:30:00Z | Table 5 (garden view, seats 4)
    [email] To: jordan.fictional@example.com
    [email] Subject: Your confirmation code
    [email] Body:
    Your confirmation code is F7VRGESX. Use it before 2026-12-07T09:15:00Z to confirm your appointment.
OK  4. Confirm the hold with the emailed code
Booking: 977e12b20ba2f262832341876223df2c (confirmed)
Management_Token: qrII1KACI6PmhALLUWw1IqGlcoNym5t2OeTnJOoblRU (shown for the demo only)
```

Slots are shown in Tokyo time next to the UTC instant. Lunch at 11:30 in Tokyo is 02:30 UTC. The first slots of a day for a party of 4:

```text
OK  2. List availability for a Table for 4
2026-12-08: 54 slots, first 4:
  2026-12-08 11:30 Asia/Tokyo | 2026-12-08T02:30:00Z | Table 5 (garden view, seats 4)
  2026-12-08 11:30 Asia/Tokyo | 2026-12-08T02:30:00Z | Table 6 (garden view, seats 4)
  2026-12-08 11:30 Asia/Tokyo | 2026-12-08T02:30:00Z | Table 7 (booth, seats 6)
  2026-12-08 11:45 Asia/Tokyo | 2026-12-08T02:45:00Z | Table 5 (garden view, seats 4)
```

The booking is rescheduled and cancelled with the management token alone, and the released table is offered again:

```text
OK  5. Reschedule the booking
Previous start: 2026-12-08 11:30 (2026-12-08T02:30:00Z)
New start: 2026-12-09 11:30 (2026-12-09T02:30:00Z)
Table: Table 6 (garden view, seats 4)
OK  6. Cancel the booking
Booking: 977e12b20ba2f262832341876223df2c (cancelled)
Released slot offered again for Table 6 (garden view, seats 4): yes
```

A second party books the freed table, and a rival request for the same table and time is refused by the engine. The demo has no overlap check of its own:

```text
OK  8. A rival party requests the same table and slot
Rejected as expected: SLOT_UNAVAILABLE
Existing booking unchanged, slot offered for Table 5 (garden view, seats 4): no
```

The seed books all four 2-tops (`t1` to `t4`) on Tuesday 2026-12-08 at 19:00. A party of 2 at that time is offered only the 4-tops. At a time when the 2-tops are free, they are offered first. At the free slot below, `t5` is already taken by a seed reservation, so `t6` is the only 4-top left:

```text
OK  9. Party of 2 at 2026-12-08T19:00 Asia/Tokyo: 2-tops are booked
Tables t1 to t4 are booked by the seed for Table for 2.
Tables offered: t5, t6
OK  10. Party of 2 at 2026-12-08T12:00 Asia/Tokyo: 2-tops are free
Tables offered: t1, t2, t3, t4, t6
```

## Use it from an AI agent (Kiro MCP)

`npm run mcp:restaurant` starts the MCP server on this example, with the seed reservations loaded. To let Kiro book Nori Dining, add this entry under `mcpServers` in `.kiro/settings/mcp.json`. It has the same shape as the `bookbone-barbershop` and `bookbone-consultant` entries. Do not remove those; all of them can be enabled together.

```json
"bookbone-restaurant": {
  "command": "npx",
  "args": [
    "tsx",
    "packages/mcp/bin/server.ts",
    "--config",
    "examples/restaurant/src/bookbone.config.ts",
    "--seed",
    "examples/restaurant/src/seed.ts"
  ],
  "env": {
    "BOOKBONE_MCP_OUTBOX_FILE": ".bookbone-outbox.log"
  },
  "disabled": false,
  "autoApprove": []
}
```

Confirmation emails are appended to `.bookbone-outbox.log` in the repository root, so you can read the code the way a customer would. An agent can only create a hold. You give it the emailed code to confirm.

Example prompt for the agent:

> Using the Nori Dining booking tools, find a table for 4 next Friday at dinner and hold the earliest slot after 19:00 for Jordan Sample (jordan.sample@example.com). Tell me which table it is and when the hold expires. I will give you the code from the outbox, then confirm it.

### Clock

The demo uses a fixed clock at 2026-12-07T09:00:00Z. In Tokyo that is Monday 18:00, and the restaurant is closed on Mondays. The first bookable day is therefore Tuesday 2026-12-08, and every seed reservation and demo time is on or after that date. The MCP server's default clock is the same instant, so the seed books correctly in both runtimes, and "next Friday" in the prompt above means Friday 2026-12-11 or later.

## What this model does not do

Tables are mapped onto the services-and-staff engine, so the mapping has limits:

- **No per-booking notes.** There is no place for allergies, vegan requests or occasions. The engine stores only the customer's name and email.
- **No deposit.** Nothing is charged or held, and no deposit state exists in this example.
- **No combining of tables.** A party of 8 cannot take two adjacent 4-tops. Parties above 6 are limited to the 8-top, and there is no service for them here.
- **No seat-level capacity.** A table is a resource with capacity 1. It is either free or fully occupied for the slot, however many of its seats the party uses. The party size picks the service, which fixes the duration and the eligible tables.

If you need any of these, they are engine changes, not configuration changes.

## Adapt it for a client

Edit these files, all under `src/`. Do not edit engine code.

| File                 | What to change                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `bookbone.config.ts` | Business name, time zone, party-size services (duration, buffer, eligible tables), tables, service hours, holidays, limits |
| `presentation.ts`    | Display names, seat counts and party-size labels, and the branding colors                                                  |
| `branding/logo.svg`  | The logo                                                                                                                   |
| `seed.ts`            | The starting reservations (all on valid slots, with `@example.com` customers)                                              |

Display data (names, seats, colors, logo) lives in `presentation.ts`, beside the engine configuration and not inside it. The engine drops fields it does not know, so putting them in the engine config would lose them without an error. Keep every identifier in `presentation.ts` in sync with `bookbone.config.ts`.

The business rules in the configuration: Tuesday to Sunday, lunch 11:30 to 14:30 and dinner 17:30 to 22:00 on all eight tables, closed on Monday, a holiday on 2026-12-31, a 120 minute lead time, a 15 minute hold and a 240 minute (4 hour) cancellation deadline.

## Environment variables

None is required.

| Variable                   | Effect                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `BOOKBONE_DEMO_CLOCK`      | Set to `system` to use the machine clock in the demo. Unset, or any other value, uses the fixed clock at 2026-12-07T09:00:00Z. |
| `BOOKBONE_OWNER_API_KEY`   | Owner credential for the demo. Unset, the demo generates a random 128-bit credential for each run. The demo never prints it.   |
| `BOOKBONE_MCP_OUTBOX_FILE` | MCP server only. File that receives the emails the server sends. Set to `.bookbone-outbox.log` in the Kiro entry above.        |

With the system clock, the seed reservations in December 2026 are only valid while the real date is before them. After that the engine rejects them and step 1 fails. Move the dates in `src/seed.ts` forward to use the system clock later.

## Notes

- Seed reservations are created through the engine (`bookDirect` with the owner credential), never by writing to storage.

## Tests

```sh
npm test
```

Tests cover the configuration, seeding, the demo flow with a fixed clock, the double-booking rejection, the table fallback, and import boundaries.

## Related

- [Barbershop example](../barbershop/README.md)
- [Consultant example](../consultant/README.md)
- [`.kiro/steering/booking-invariants.md`](../../.kiro/steering/booking-invariants.md)
- [ADR 0001: single-tenant deployment](../../docs/adr/0001-single-tenant-deployment.md)
- [ADR 0004: hold, then confirm](../../docs/adr/0004-hold-then-confirm.md)
- [ADR 0007: UTC storage with IANA zones](../../docs/adr/0007-utc-storage-iana-zones.md)
- [ADR 0012: tsx for running TypeScript examples](../../docs/adr/0012-tsx-for-running-typescript-examples.md)
