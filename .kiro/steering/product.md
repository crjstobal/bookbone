# Product

Bookbone is an open-source, MIT-licensed GitHub template: a booking skeleton for one small business that AI agents can book. Developers fork it and adapt it for a client (barbershop, pole or yoga studio, restaurant, consultant).

## Rules that define the product

- **One deployment is one business.** No multi-tenant code, no tenant IDs, no shared tables. A developer deploys once per client. See `docs/adr/0001-single-tenant-deployment.md`. Do not add multi-tenancy, even "just in case".
- **Agents are first-class users.** Anything a customer can do on the web page, an agent can do through MCP.
- **Works with no accounts.** `npm run dev` must run with no AWS account and no keys. Accounts are only needed to deploy.
- **Every integration is optional.** Booking works with all add-ons off.

## Three booking models, one engine

Everything is a bookable resource with a capacity over a time window.

1. **Services**: the customer picks the service first, which sets duration (and buffer) and the eligible staff. Example: men's cut 15 min, color 60 min. Capacity 1 per staff member.
2. **Classes**: a weekly schedule, limited spots (for example 6 poles), a waitlist, and optional class passes.
3. **Tables**: party size, time, notes (vegan, allergies), and a deposit.

## v1 scope

Buffers, multi-service bookings, staff time off and holidays, lead time and cancellation cutoffs, deposit and no-show rules, class passes and memberships.

## Out of scope for v1

SMS (v2), OAuth customer login (v2, sits behind an identity interface), multi-tenant, a hosted SaaS, payments other than Stripe deposits.

## Audience

Developers adapting the kit with Kiro, hackathon judges running it locally, and AI agents booking on behalf of customers.
