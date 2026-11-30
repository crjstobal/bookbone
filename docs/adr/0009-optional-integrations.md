# 0009: Every integration is optional with a local fallback

Status: Accepted (2026-11-29)

## Context

Judges and new developers must run the project in minutes with no keys. Integrations (SES, Stripe, Google Calendar) need accounts, and SES starts in a sandbox.

## Decision

Each integration is a port with a default local adapter (console email, fake payments, no-op calendar). A real adapter activates only when switched on in `bookbone.config.ts` and its environment variables are present. If it is switched on but misconfigured, startup fails and names the missing variable.

## Consequences

- No Stripe key means no deposits, and everything else still works.
- Every integration needs a test that booking works with it off.
- The hosted demo uses local adapters or verified recipients only.
