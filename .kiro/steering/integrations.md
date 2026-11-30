---
inclusion: fileMatch
fileMatchPattern: 'packages/addons/**'
---

# Integrations

Add-ons are SES email, Stripe deposits and Google Calendar. SMS is v2.

- **Optional by default.** Each add-on is switched on in `bookbone.config.ts`. If it is off, or its keys are missing, the system uses the console or no-op adapter and everything else keeps working. No Stripe key means no deposits, not an error at boot.
- **Behind a port.** Implement the port defined in `packages/core`. Core must not import the add-on.
- **Fail clearly.** If an add-on is switched on but misconfigured, fail at startup with a message that names the missing variable. Never silently fall back in that case.
- **Secrets** come from environment variables, are never logged, and never appear in error messages.
- **Idempotent calls.** Use idempotency keys with external services (for example Stripe), so retries do not charge twice.
- **Sandboxes.** SES starts in a sandbox (verified recipients only, 200 messages a day). Document this wherever SES is mentioned.
- **Tests** use mocks. Add a test that booking still works with every add-on off.
