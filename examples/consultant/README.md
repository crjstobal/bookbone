# Consultant example

A fictional strategy-consulting studio in Los Angeles (Atlas Strategy Studio) that shows the **services** booking model with a second business: different time zone, services, staff and branding from the [barbershop example](../barbershop/README.md). The customer picks the service first, the service sets the duration, the buffer and the eligible consultants, and each consultant is a resource with capacity 1.

| Service            | Duration | Buffer | Eligible consultants |
| ------------------ | -------- | ------ | -------------------- |
| `intro-call`       | 30 min   | 0 min  | Priya, Tom           |
| `strategy-session` | 60 min   | 15 min | Priya                |
| `workshop`         | 90 min   | 15 min | Tom                  |

The example is configuration, seed data and branding. It contains no booking logic. Availability, holds, confirmation, cancellation, rescheduling, idempotency and time zones all come from `@bookbone/core`. It shares no code with the barbershop example.

It runs with no AWS account, no keys and no network.

## Run it

You need Node 22 (see [`.nvmrc`](../../.nvmrc)). From the repository root:

```sh
npm install
npm run demo:consultant
```

The demo walks the customer journey in eight numbered steps and exits with code 0 when every step ends as expected. If the Node major version is not 22, it stops and names the required version.

## What the demo shows

Excerpt of the real output. Hold identifiers, confirmation codes and management tokens are random and differ on each run.

A hold does not book anything. The customer's code arrives by email, and only that code turns the hold into a confirmed booking. The demo prints each step's result and, indented under it, the emails that step sent. The seed appointments send emails too, but the demo does not print them; step 1 shows only their count.

```text
OK  1. Load configuration and seed appointments
Business: Atlas Strategy Studio
Time zone: America/Los_Angeles
Seeded appointments: 6
OK  3. Create a hold on an Intro Call
Hold: 70c7a1c580cb48d1f121ba9553230c08 (held)
Expires at: 2026-12-07T09:20:00Z
Slot: 2026-12-08 09:00 America/Los_Angeles | 2026-12-08T17:00:00Z | Priya
    [email] To: gale.fictional@example.com
    [email] Subject: Your confirmation code
    [email] Body:
    Your confirmation code is ZZJJY9Q6. Use it before 2026-12-07T09:20:00Z to confirm your appointment.
OK  4. Confirm the hold with the emailed code
Booking: 70c7a1c580cb48d1f121ba9553230c08 (confirmed)
Management_Token: 9g_N6bnrbVVQ2MNJgAS8ffh1QDAuX-a8eb49u_E4QuA (shown for the demo only)
    [email] To: gale.fictional@example.com
    [email] Subject: Your appointment is confirmed
    [email] Body:
    Your appointment 70c7a1c580cb48d1f121ba9553230c08 is confirmed for 2026-12-08T17:00:00Z.
```

Slots are shown in Los Angeles time next to the UTC instant. The first Intro Call slots of a day are offered for both consultants:

```text
OK  2. List availability for Intro Call
2026-12-07: 52 slots, first 3:
  2026-12-07 09:00 America/Los_Angeles | 2026-12-07T17:00:00Z | Priya
  2026-12-07 09:00 America/Los_Angeles | 2026-12-07T17:00:00Z | Tom
  2026-12-07 09:15 America/Los_Angeles | 2026-12-07T17:15:00Z | Priya
```

The booking is rescheduled and cancelled with the management token alone, and the released slot is offered again:

```text
OK  5. Reschedule the booking
Previous start: 2026-12-08 09:00 (2026-12-08T17:00:00Z)
New start: 2026-12-09 09:00 (2026-12-09T17:00:00Z)
Consultant: Priya
OK  6. Cancel the booking
Booking: 70c7a1c580cb48d1f121ba9553230c08 (cancelled)
Released slot offered again for Priya: yes
```

A second booking on the same consultant and an overlapping time is refused by the engine. The demo has no overlap check of its own:

```text
OK  8. Try to double book the same consultant
Rejected as expected: SLOT_UNAVAILABLE
Existing booking unchanged, overlapping slot offered for Priya: no
```

## Use it from an AI agent (Kiro MCP)

`npm run mcp:consultant` starts the MCP server on this example, with the seed appointments loaded. To let Kiro book Atlas Strategy Studio, add this entry under `mcpServers` in `.kiro/settings/mcp.json`. It has the same shape as the `bookbone-barbershop` entry. Do not remove that one; both can be enabled together.

```json
"bookbone-consultant": {
  "command": "npx",
  "args": [
    "tsx",
    "packages/mcp/bin/server.ts",
    "--config",
    "examples/consultant/src/bookbone.config.ts",
    "--seed",
    "examples/consultant/src/seed.ts"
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

> Using the Atlas Strategy Studio booking tools, find a Strategy Session for next week and hold the earliest slot for Jordan Sample (jordan.sample@example.com). Tell me when the hold is made. I will give you the code from the outbox, then confirm it.

### Clock

The demo uses a fixed clock at 2026-12-07T09:00:00Z (Monday 01:00 in Los Angeles). The seed appointments are fixed to 8 to 11 December 2026. The MCP server's default clock is the same instant, so the seed books correctly in both runtimes and the "next week" in the prompt above means the days after 7 December 2026.

## Adapt it for a client

Edit these files, all under `src/`. Do not edit engine code.

| File                 | What to change                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `bookbone.config.ts` | Business name, time zone, services (duration, buffer, eligible staff), staff working hours and time off, holidays, lead time, limits |
| `presentation.ts`    | Display names, descriptions and prices (USD) for each service and consultant, and the branding colors                                |
| `branding/logo.svg`  | The logo                                                                                                                             |
| `seed.ts`            | The starting appointments (all on valid slots, with `@example.com` customers)                                                        |

Display data (price, colors, logo) lives in `presentation.ts`, beside the engine configuration and not inside it. The engine drops fields it does not know, so putting them in the engine config would lose them without an error. Keep every identifier in `presentation.ts` in sync with `bookbone.config.ts`.

The business rules in the configuration: Monday to Friday, 09:00 to 12:00 and 13:00 to 17:00 for both consultants, a holiday on 2026-12-25, Tom on time off 2026-12-14 to 2026-12-15, a 240 minute lead time, a 20 minute hold and a 24 hour cancellation deadline.

## Environment variables

Neither variable is required.

| Variable                   | Effect                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `BOOKBONE_DEMO_CLOCK`      | Set to `system` to use the machine clock in the demo. Unset, or any other value, uses the fixed clock at 2026-12-07T09:00:00Z. |
| `BOOKBONE_OWNER_API_KEY`   | Owner credential for the demo. Unset, the demo generates a random 128-bit credential for each run. The demo never prints it.   |
| `BOOKBONE_MCP_OUTBOX_FILE` | MCP server only. File that receives the emails the server sends. Set to `.bookbone-outbox.log` in the Kiro entry above.        |

With the system clock, the seed appointments in December 2026 are only valid while the real date is before them. After that the engine rejects them and step 1 fails. Move the dates in `src/seed.ts` forward to use the system clock later.

## Notes

- The display price is informational. Nothing in the engine reads it.
- This example has no deposits or payments.
- Seed appointments are created through the engine (`bookDirect` with the owner credential), never by writing to storage.

## Tests

```sh
npm test
```

Tests cover the configuration, seeding, the demo flow with a fixed clock, the double-booking rejection, and import boundaries.

## Related

- [Barbershop example](../barbershop/README.md)
- [`.kiro/steering/booking-invariants.md`](../../.kiro/steering/booking-invariants.md)
- [ADR 0001: single-tenant deployment](../../docs/adr/0001-single-tenant-deployment.md)
- [ADR 0004: hold, then confirm](../../docs/adr/0004-hold-then-confirm.md)
- [ADR 0007: UTC storage with IANA zones](../../docs/adr/0007-utc-storage-iana-zones.md)
- [ADR 0012: tsx for running TypeScript examples](../../docs/adr/0012-tsx-for-running-typescript-examples.md)
