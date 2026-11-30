---
inclusion: fileMatch
fileMatchPattern: '**/*.test.ts'
---

# Testing

- Runner: Vitest. Property tests: fast-check (`import fc from 'fast-check'`).
- Each invariant in `booking-invariants.md` has at least one property test. Name the test after the invariant.
- **Clock:** use a fake clock that implements the clock port. Never rely on the real time or on the machine's time zone.
- **Time zones:** generate IANA zones that have DST (for example `America/New_York`, `Europe/Madrid`, `Australia/Lord_Howe`) and dates around transitions.
- **Concurrency:** simulate parallel claims with `Promise.all` against the in-memory adapter, and run the same contract tests against every storage adapter.
- **Reproducibility:** when a property fails, keep the seed and the shrunk counterexample, and add it as a plain regression test.
- Arbitraries (generators) live in a shared `test/arbitraries` module so they are reused, not copied.
- Do not add tests unless the task asks for them, but never remove or weaken an existing property test.
- Integration adapters are tested against mocks or local emulators. No test may need real AWS, Stripe or Google credentials.
