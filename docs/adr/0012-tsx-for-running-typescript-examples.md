# 0012: tsx for running TypeScript examples

Status: Accepted

## Context

Example demo scripts (starting with `examples/barbershop`) need to run as plain TypeScript source
from the repository root with `npm run dev`, with no build step, on Node 22. Node 22's native
type-stripping (stable since 22.6, see https://nodejs.org/api/typescript.html) does not rewrite
`NodeNext`-style relative imports, and `packages/core`'s source files use `./engine.js`-style
imports for `.ts` files precisely because the project targets `NodeNext` module resolution. Running
an example's CLI entry point with plain `node` therefore fails on the first cross-file import into
`packages/core`.

## Decision

- Use `tsx` (`4.23.15`, pinned exact, `engines.node >=18.0.0`) as a root development dependency to
  run example entry points (`npm run dev`, `demo:barbershop`, and any future example's demo script).
- `tsx` is a root devDependency, not a dependency of any example or of `packages/core`, so production
  builds and `packages/core`'s own architecture rules are unaffected.
- Do not add `ts-node`; `tsx`'s esbuild-based transform is faster and already matches how `vitest`
  (an existing dependency) transpiles TypeScript on the fly.

## Consequences

- One new pinned root devDependency (`tsx@4.23.15`) and its transitive `esbuild` dependency, recorded
  in `package-lock.json`.
- Type checking stays separate (`tsc --noEmit` via `npm run typecheck`); `tsx` does not type-check.
- Revisit if the project later adds a bundled build step for examples, or once the project's minimum
  Node version makes native stripping handle `NodeNext` relative imports.
