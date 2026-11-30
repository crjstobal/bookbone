# 0010: SMS and OAuth are deferred past v1

Status: Accepted (2026-11-29)

## Context

The project has about three weeks and one developer. SMS needs sender registration for some countries, which adds waiting time and cost. OAuth login needs provider setup and session handling.

## Decision

v1 supports email only. SMS reminders and OAuth customer login are v2. Identity and notification channels stay behind interfaces so they can be added without changing the engine.

## Consequences

- The hold-confirm flow and reminders use email in v1.
- Class passes attach to the email identity.
- Adding SMS later means a new adapter and a config switch, not an engine change.
