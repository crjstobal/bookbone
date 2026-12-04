# Bookbone

An open-source booking skeleton for small businesses, built so AI agents can book too.

Someone tells their AI assistant "book me a haircut Tuesday at 10", and the assistant books it directly through an MCP server. Developers fork this template and adapt it for one client: a barbershop, a pole or yoga studio, a restaurant, a consultant.

> Status: early scaffold (v0.1.0). The booking engine is not implemented yet. See [CHANGELOG.md](CHANGELOG.md).

## What it will do

- Three booking models on one engine: services with variable duration and staff, group classes with a waitlist and passes, and restaurant tables with deposits.
- An MCP server (public customer tools and API-key owner tools), plus an experimental WebMCP adapter.
- A public booking page with local-business SEO, an embeddable widget and a simple owner dashboard.
- Optional add-ons switched on in `bookbone.config.ts`: SES email, Stripe deposits, Google Calendar.
- `npm run dev` locally with no AWS account and no keys. One CDK command to deploy to your own AWS account.
- A `.kiro/` folder with steering and hooks so the next developer can adapt it with Kiro.

## One deployment, one business

Bookbone is single-tenant by design. Deploy once per client. See [ADR 0001](docs/adr/0001-single-tenant-deployment.md).

## Development

Requires Node 22 and npm 10.

```bash
npm install
npm test
npm run lint
npm run typecheck
```

Try the [barbershop example](examples/barbershop/README.md) with `npm run dev`. It needs no AWS account and no keys.

Connect an AI agent through the [MCP server](packages/mcp/README.md) with `npm run mcp:barbershop`.

Architecture decisions live in [docs/adr/](docs/adr/). Project rules for Kiro live in [.kiro/steering/](.kiro/steering/).

## License

[MIT](LICENSE)
