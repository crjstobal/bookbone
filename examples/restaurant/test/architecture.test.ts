import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Architecture and policy checks for the example (Req 4.3, 5.1, 5.2, 5.3).
const exampleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(exampleRoot, '../..');
const srcDir = path.join(exampleRoot, 'src');

const NETWORK_BUILTINS = new Set([
  'node:http',
  'node:https',
  'node:http2',
  'node:net',
  'node:tls',
  'node:dgram',
  'node:dns',
]);

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listTsFiles(full));
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

/** Every module specifier in static imports, re-exports and dynamic imports. */
function specifiers(source: string): string[] {
  const found: string[] = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) found.push(m[1]!);
  }
  return found;
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

const sourceFiles = listTsFiles(srcDir);

describe('example import allow-list', () => {
  it('finds source files to check', () => {
    expect(sourceFiles.length).toBeGreaterThan(0);
  });

  it('imports only @bookbone/core, relative modules inside the example, and non-network node: built-ins', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      const rel = path.relative(exampleRoot, file);
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (spec === '@bookbone/core') continue;
        if (spec.startsWith('node:')) {
          if (NETWORK_BUILTINS.has(spec)) violations.push(`${rel}: network built-in ${spec}`);
          continue;
        }
        if (spec.startsWith('./') || spec.startsWith('../')) {
          const target = path.resolve(path.dirname(file), spec);
          if (!target.startsWith(exampleRoot + path.sep)) {
            violations.push(`${rel}: relative import leaves the example: ${spec}`);
          }
          continue;
        }
        violations.push(`${rel}: disallowed import ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('never imports an adapter package, the barbershop example, the AWS SDK, a network library or a packages/core path', () => {
    const forbidden =
      /(@aws-sdk|aws-sdk|packages\/core|@bookbone\/core\/|storage-dynamodb|addons|barbershop|consultant|stripe|googleapis|axios|node-fetch|undici)/;
    const violations: string[] = [];
    for (const file of sourceFiles) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (forbidden.test(spec)) violations.push(`${path.relative(exampleRoot, file)}: ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('contains no engine logic dependencies on time libraries', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (/temporal|luxon|moment|date-fns|dayjs/.test(spec)) {
          violations.push(`${path.relative(exampleRoot, file)}: ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('no committed secrets', () => {
  it('has no Stripe or AWS key pattern in the config and presentation modules', () => {
    const keyPattern = /sk_live_|sk_test_|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/;
    for (const name of ['bookbone.config.ts', 'presentation.ts']) {
      const text = readFileSync(path.join(srcDir, name), 'utf8');
      expect(keyPattern.test(text), `${name} looks like it contains a key`).toBe(false);
    }
  });
});

describe('package and root wiring', () => {
  it('declares a private example package that depends only on @bookbone/core', () => {
    const pkg = readJson(path.join(exampleRoot, 'package.json'));
    expect(pkg['private']).toBe(true);
    expect(Object.keys(pkg['dependencies'] as Record<string, string>)).toEqual(['@bookbone/core']);
    expect(pkg['devDependencies']).toBeUndefined();
    expect(pkg['peerDependencies']).toBeUndefined();
    expect(pkg['optionalDependencies']).toBeUndefined();
  });

  it('pins @bookbone/core to the exact version of packages/core', () => {
    const pkg = readJson(path.join(exampleRoot, 'package.json'));
    const core = readJson(path.join(repoRoot, 'packages/core/package.json'));
    expect((pkg['dependencies'] as Record<string, string>)['@bookbone/core']).toBe(core['version']);
  });

  it('declares tsx as an exact-version root devDependency (ADR 0012)', () => {
    const root = readJson(path.join(repoRoot, 'package.json'));
    const tsx = (root['devDependencies'] as Record<string, string>)['tsx'];
    expect(tsx).toMatch(/^\d+\.\d+\.\d+$/);
    expect(tsx).not.toMatch(/[\^~]/);
  });

  it('lists examples/* in the workspaces and defines the demo:restaurant and mcp:restaurant scripts', () => {
    const root = readJson(path.join(repoRoot, 'package.json'));
    expect(root['workspaces'] as string[]).toContain('examples/*');
    const scripts = root['scripts'] as Record<string, string>;
    expect(scripts['demo:restaurant']).toBe('tsx examples/restaurant/src/demo.ts');
    expect(scripts['mcp:restaurant']).toBe(
      'tsx packages/mcp/bin/server.ts --config examples/restaurant/src/bookbone.config.ts --seed examples/restaurant/src/seed.ts',
    );
  });
  it('lists ADR 0012 in the ADR index and the ADR file exists', () => {
    const index = readFileSync(path.join(repoRoot, 'docs/adr/README.md'), 'utf8');
    expect(index).toContain('0012-tsx-for-running-typescript-examples.md');
    expect(
      existsSync(path.join(repoRoot, 'docs/adr/0012-tsx-for-running-typescript-examples.md')),
    ).toBe(true);
  });
});
