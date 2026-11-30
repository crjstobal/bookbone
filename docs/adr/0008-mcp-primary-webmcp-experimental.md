# 0008: MCP is primary, WebMCP is experimental

Status: Accepted (2026-11-29)

## Context

WebMCP is a proposal from the W3C Web Machine Learning community group that lets a page register tools in JavaScript for browser-integrated agents. Its browser support has not been confirmed for this project. MCP is an established protocol that agents call directly.

## Decision

The MCP server is the primary agent interface. WebMCP is an optional adapter that exposes the same public tools, using the same shared schemas. It feature-detects the browser API and does nothing when it is missing.

Owner tools are never exposed through WebMCP.

## Consequences

- No product feature depends on WebMCP.
- Tool schemas live in one shared module.
- Re-check WebMCP status before release and adjust the adapter if the API changed.
