# Security

- **Secrets** (API keys, Stripe, Google, SES) live in environment variables or AWS Secrets Manager. Never commit them. `.env` files are git-ignored; commit only `.env.example` with placeholder values.
- **Validate input** at every edge (HTTP API, MCP tools, WebMCP, config loading) with a schema. Reject unknown fields.
- **Owner access** requires the API key. Compare keys in constant time. Do not log keys, confirmation codes or full contact details.
- **Confirmation codes** are random, short-lived, single-use and rate-limited per booking.
- **Public endpoints** are rate-limited and throttled. Cap request body sizes.
- **Customer data** (name, email) is the minimum needed. Do not put it in URLs or logs.
- **Least privilege** for the IAM roles that CDK creates.
- **Hosted demo:** fake business and fake data, no real emails or payments, throttling, a budget alarm, and a scheduled data reset.
- **Dependencies:** pinned exactly, from the lockfile, with `npm ci` in CI.
