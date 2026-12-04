import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Architecture and policy checks for packages/mcp (Req 1.2, 1.4, 1.5, 1.6, 1.7, 1.9, 2.13, 9.1, 10.1, 11.13).
const mcpRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(mcpRoot, '../..');

const NETWORK_BUILTINS = new Set([
  'node:http',
  'node:https',
  'node:http2',
  'node:net',
  'node:tls',
  'node:dgram',
  'node:dns',
]);

function listTsFiles(dir: string, includeTests: boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === 'node_modules') continue;
    if (statSync(full).isDirectory()) out.push(...listTsFiles(full, includeTests));
    else if (name.endsWith('.ts') && (includeTests || !name.endsWith('.test.ts'))) out.push(full);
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

/** Source text without comments, so prose mentioning an API is not flagged. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

const sourceFiles = [
  ...listTsFiles(path.join(mcpRoot, 'src'), false),
  ...listTsFiles(path.join(mcpRoot, 'bin'), false),
];
const testFiles = [
  ...listTsFiles(path.join(mcpRoot, 'src'), true).filter((f) => f.endsWith('.test.ts')),
  ...listTsFiles(path.join(mcpRoot, 'test'), true),
];
const rel = (f: string): string => path.relative(mcpRoot, f);
const base = (f: string): string => path.basename(f);

describe('MCP SDK import boundaries', () => {
  it('finds source files to check', () => {
    expect(sourceFiles.length).toBeGreaterThan(0);
  });

  it('imports @modelcontextprotocol/server only from mcp-binding.ts', () => {
    const violations = sourceFiles
      .filter((f) => base(f) !== 'mcp-binding.ts')
      .filter((f) =>
        specifiers(readFileSync(f, 'utf8')).some((s) =>
          s.startsWith('@modelcontextprotocol/server'),
        ),
      )
      .map(rel);
    expect(violations).toEqual([]);
  });

  it('imports @modelcontextprotocol/client only from files under test/', () => {
    const testDir = path.join(mcpRoot, 'test') + path.sep;
    const violations = [...sourceFiles, ...testFiles]
      .filter((f) => !f.startsWith(testDir))
      .filter((f) => f !== fileURLToPath(import.meta.url))
      .filter((f) =>
        specifiers(readFileSync(f, 'utf8')).some((s) =>
          s.startsWith('@modelcontextprotocol/client'),
        ),
      )
      .map(rel);
    expect(violations).toEqual([]);
  });

  it('keeps tool-registry.ts and validation.ts free of SDKs, schema libraries and core runtime code', () => {
    const violations: string[] = [];
    for (const name of ['tool-registry.ts', 'validation.ts']) {
      const text = readFileSync(path.join(mcpRoot, 'src', name), 'utf8');
      for (const spec of specifiers(text)) {
        if (/^@modelcontextprotocol\//.test(spec) || /^(zod|ajv)(\/|$)/.test(spec)) {
          violations.push(`${name}: ${spec}`);
        }
      }
      // Only type-only imports from @bookbone/core are allowed here.
      const runtimeCore =
        /\b(?:import|export)\s+(?!type\b)[^'"`;]*?\bfrom\s+['"]@bookbone\/core['"]|\bimport\s*\(\s*['"]@bookbone\/core['"]|\bimport\s+['"]@bookbone\/core['"]/;
      if (runtimeCore.test(text)) violations.push(`${name}: runtime import of @bookbone/core`);
    }
    expect(violations).toEqual([]);
  });
});

describe('package import allow-list', () => {
  it('never imports an adapter, the AWS SDK, Stripe, a network module, a packages/core path or an examples/ path', () => {
    const forbidden =
      /(@aws-sdk|aws-sdk|packages\/core|storage-dynamodb|addons|stripe|googleapis|axios|node-fetch|undici|(^|\/)examples(\/|$))/;
    const violations: string[] = [];
    for (const file of sourceFiles) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (NETWORK_BUILTINS.has(spec) || forbidden.test(spec)) {
          violations.push(`${rel(file)}: ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('imports @bookbone/core only through the package entry point', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (spec.startsWith('@bookbone/core/')) violations.push(`${rel(file)}: ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps relative imports inside the package', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), spec);
        if (!target.startsWith(mcpRoot + path.sep)) violations.push(`${rel(file)}: ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('stdout and clock policy', () => {
  it('never writes to process.stdout or calls console.log in source (stdout carries JSON-RPC only)', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      const text = stripComments(readFileSync(file, 'utf8'));
      if (/\bprocess\.stdout\b/.test(text) || /\bconsole\.log\s*\(/.test(text)) {
        violations.push(rel(file));
      }
    }
    expect(violations).toEqual([]);
  });

  it('reads the system clock only in runtime.ts', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      if (base(file) === 'runtime.ts') continue;
      const text = stripComments(readFileSync(file, 'utf8'));
      if (/\bDate\.now\s*\(/.test(text) || /\bnew\s+Date\s*\(\s*\)/.test(text)) {
        violations.push(rel(file));
      }
    }
    expect(violations).toEqual([]);
  });

  it('writes nothing into packages/core or examples/ from src or test files', () => {
    const self = fileURLToPath(import.meta.url);
    const writeCall =
      /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|createWriteStream)\b[^\n;]*?(?:packages\/core|packages['"],\s*['"]core|examples)/;
    const violations: string[] = [];
    for (const file of [...sourceFiles, ...testFiles]) {
      if (file === self) continue;
      const text = stripComments(readFileSync(file, 'utf8'));
      if (writeCall.test(text)) violations.push(rel(file));
    }
    expect(violations).toEqual([]);
  });
});

describe('package manifest and repo wiring', () => {
  const pkg = readJson(path.join(mcpRoot, 'package.json'));
  const depGroups = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

  it('is private and depends on @bookbone/core', () => {
    expect(pkg['private']).toBe(true);
    expect(Object.keys(pkg['dependencies'] as Record<string, string>)).toContain('@bookbone/core');
  });

  it('pins every dependency to an exact version', () => {
    const violations: string[] = [];
    for (const group of depGroups) {
      const deps = (pkg[group] ?? {}) as Record<string, string>;
      for (const [name, version] of Object.entries(deps)) {
        if (/[\^~]/.test(version) || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
          violations.push(`${group}.${name}: ${version}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('lists no zod or ajv', () => {
    const names = depGroups.flatMap((g) => Object.keys((pkg[g] ?? {}) as Record<string, string>));
    expect(names.filter((n) => n === 'zod' || n === 'ajv')).toEqual([]);
  });

  it('lists ADR 0013 in the ADR index and the ADR file exists', () => {
    const index = readFileSync(path.join(repoRoot, 'docs/adr/README.md'), 'utf8');
    expect(index).toContain('0013-mcp-typescript-sdk-v2.md');
    expect(existsSync(path.join(repoRoot, 'docs/adr/0013-mcp-typescript-sdk-v2.md'))).toBe(true);
  });

  it('keeps the clarification heading in ADR 0006', () => {
    const adr = readFileSync(path.join(repoRoot, 'docs/adr/0006-idempotency-keys.md'), 'utf8');
    expect(adr).toMatch(/^## Clarification \(packages\/mcp\)$/m);
  });

  it('defines the mcp:barbershop script in the root package.json', () => {
    const root = readJson(path.join(repoRoot, 'package.json'));
    const scripts = root['scripts'] as Record<string, string>;
    expect(scripts['mcp:barbershop']).toContain('packages/mcp/bin/server.ts');
  });
});
