# 0001: One deployment is one business

Status: Accepted (2026-11-29)

## Context

Bookbone is a template that developers fork for a client. A multi-tenant design (tenant IDs on every record, per-tenant config, shared infrastructure) would add complexity to every query, every test and every security review, and it is not what a developer adapting a barbershop needs.

## Decision

One deployment serves exactly one business. There are no tenant IDs, no shared tables and no per-request business lookup. The developer deploys once per client, in their own AWS account or the client's. The business is described by one `bookbone.config.ts`.

## Consequences

- Simpler data model, queries and access control. A data leak between clients is impossible by construction.
- Each client has its own cost, its own account option and its own deploy.
- Running many clients means many deployments. A hosted multi-tenant service is out of scope and would need a new ADR.
- Contributors must not add tenant concepts "just in case".
