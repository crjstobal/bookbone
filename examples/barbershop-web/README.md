# Barbershop web demo

A demo page for the [barbershop example](../barbershop/): chat with a booking agent on the left, the shop's day in the middle and the customer's inbox on the right.

Nothing in it is simulated. The agent is Claude (Anthropic API). It books only through the real Bookbone MCP server, connected in-process over the MCP SDK's `InMemoryTransport`, with the barbershop config and seed data. The board redraws from the engine's storage on every write: a hold shows amber until the customer's emailed code confirms it, and a double booking is refused by the engine (`SLOT_UNAVAILABLE`).

This page was built with Claude Code for the demo video. The engine, the MCP server and the examples were built spec-first in Kiro (see `.kiro/specs/`).

## Run it

From the repository root, with an Anthropic API key in the environment:

```sh
npm ci
ANTHROPIC_API_KEY=... npm run web:barbershop
```

Open http://localhost:4321 and try:

1. `Book me a men's cut on Wednesday at 10:00 with Lucía. I'm Ana, ana@example.com`
2. `My code is ...` (the code from the inbox)
3. `Now book my friend Berta (berta@example.com) a men's cut with Lucía, same day, same time.`

The demo clock is fixed at Monday 2026-12-07 10:00 in Madrid, as in the other examples. State lives in memory and resets on restart.
