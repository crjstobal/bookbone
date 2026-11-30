# Structure

## Layout (npm workspaces)

```
packages/
  core/                 booking engine, domain types, ports (interfaces)
  storage-dynamodb/     DynamoDB adapter for the storage port
  mcp/                  MCP server and shared tool schemas
  api/                  HTTP API
  web/                  public booking page, widget, owner dashboard
  addons/               SES email, Stripe deposits, Google Calendar
infra/                  AWS CDK app
examples/
  barbershop/           services model
  pole-studio/          classes model
  restaurant/           tables model
docs/adr/               architecture decision records
.kiro/                  steering, hooks, Power
bookbone.config.ts      the one config file that runs everything
```

Only `packages/core` exists today. Other folders are created by their own spec. Do not create empty placeholders.

## Ports and adapters

- `packages/core` defines ports: storage, email, payments, calendar, identity, clock. It never imports an adapter, the AWS SDK, Stripe, or any network library.
- Adapters live outside core and implement a port. The local defaults (in-memory storage, console email, fake payments) ship with the project.
- Wiring happens in one place, driven by `bookbone.config.ts`. A missing integration falls back to its console or no-op adapter.
- Time comes from an injected clock port, never from `Date.now()` inside core logic.

## Conventions

- One example per booking model, each a config plus seed data and branding. Examples must not contain engine logic.
- Test files sit next to the source as `*.test.ts`, or in `test/` for cross-module tests.
- Each spec lives in `.kiro/specs/<name>/` and maps to one piece of the plan.
