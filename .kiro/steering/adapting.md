---
inclusion: manual
---

# Adapting Bookbone for a client

Use this guide when a developer forks the template for one client. Include it in chat with `#adapting`.

1. **Pick the model.** Services (barbershop, consultant), classes (yoga or pole studio), or tables (restaurant). Start from the matching folder in `examples/`.
2. **Edit `bookbone.config.ts`:** business name, IANA time zone, booking model, opening hours, currency, and which add-ons are on.
3. **Define the catalog:** services with duration, buffer and price (or class schedule and capacity, or table layout), plus staff and their working hours, time off and holidays.
4. **Set policies:** lead time, cancellation cutoff, deposit and no-show rules, FAQ text, map location.
5. **Brand the public page:** name, colors, logo, photos. Check that the schema.org LocalBusiness and Service data matches the real business.
6. **Run locally:** `npm run dev`. Book through the page and through the MCP server. Emails print to the console.
7. **Turn on add-ons only as needed.** Each needs its own keys. SES starts in a sandbox and needs a production-access request.
8. **Deploy:** one CDK deploy into the client's AWS account (or yours). One deployment is one business.
9. **Keep the invariants.** Do not change engine code without reading `booking-invariants.md` and running the property tests.
10. **Update `CHANGELOG.md`** for what you changed.
