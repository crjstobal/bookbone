# Architecture decision records

Short records of decisions that are hard to reverse. Each file has Status, Context, Decision, Consequences. To change a decision, add a new ADR that supersedes the old one.

| #                                                         | Decision                                                     | Status   |
| --------------------------------------------------------- | ------------------------------------------------------------ | -------- |
| [0001](0001-single-tenant-deployment.md)                  | One deployment is one business                               | Accepted |
| [0002](0002-resource-capacity-model.md)                   | Every booking is a resource with capacity over a time window | Accepted |
| [0003](0003-storage-port-and-dynamodb.md)                 | Storage port, in-memory locally and DynamoDB on AWS          | Accepted |
| [0004](0004-hold-then-confirm.md)                         | Agents create holds, customers confirm                       | Accepted |
| [0005](0005-email-code-identity.md)                       | Customer identity is a name plus an emailed code             | Accepted |
| [0006](0006-idempotency-keys.md)                          | Mutations are idempotent through keys                        | Accepted |
| [0007](0007-utc-storage-iana-zones.md)                    | UTC instants plus IANA time zones                            | Accepted |
| [0008](0008-mcp-primary-webmcp-experimental.md)           | MCP is primary, WebMCP is experimental                       | Accepted |
| [0009](0009-optional-integrations.md)                     | Every integration is optional with a local fallback          | Accepted |
| [0010](0010-defer-sms-and-oauth.md)                       | SMS and OAuth are deferred past v1                           | Accepted |
| [0011](0011-temporal-polyfill-for-time-handling.md)       | Use temporal-polyfill behind an internal time module         | Accepted |
| [0012](0012-tsx-for-running-typescript-examples.md)       | Use tsx to run TypeScript examples                           | Accepted |
| [0013](0013-mcp-typescript-sdk-v2.md)                     | MCP TypeScript SDK v2 (@modelcontextprotocol/server)         | Accepted |
| [0014](0014-anthropic-sdk-and-mcp-client-for-web-demo.md) | Anthropic SDK and MCP client for the web demo                | Accepted |
