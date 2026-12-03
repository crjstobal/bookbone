import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// Verifies the architecture rules in eslint.config.js (Req 15.11, 16.12, 17.1).
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: path.join(repoRoot, 'eslint.config.js'),
});

async function lint(
  code: string,
  file: string,
): Promise<{ ruleId: string | null; message: string }[]> {
  const [result] = await eslint.lintText(code, {
    filePath: path.join(repoRoot, 'packages/core/src', file),
  });
  return result!.messages.filter((m) => m.severity === 2);
}

describe('architecture rules', () => {
  it('rejects an AWS SDK import', async () => {
    const errors = await lint(
      "import { DynamoDBClient } from '@aws-sdk/client-dynamodb';\nexport const c = DynamoDBClient;\n",
      'domain/x.ts',
    );
    expect(errors.some((e) => e.ruleId === 'no-restricted-imports')).toBe(true);
    // First lint call loads the ESLint config and TypeScript parser, which is slow under parallel workers.
  }, 30_000);

  it('rejects a network import', async () => {
    const errors = await lint(
      "import https from 'node:https';\nexport const h = https;\n",
      'domain/x.ts',
    );
    expect(errors.some((e) => e.ruleId === 'no-restricted-imports')).toBe(true);
  });

  it('rejects Date.now()', async () => {
    const errors = await lint('export const t = Date.now();\n', 'domain/x.ts');
    expect(errors.some((e) => e.ruleId === 'no-restricted-properties')).toBe(true);
  });

  it('rejects temporal-polyfill outside time/', async () => {
    const code = "import { Temporal } from 'temporal-polyfill';\nexport const t = Temporal;\n";
    const errors = await lint(code, 'domain/x.ts');
    expect(errors.some((e) => e.ruleId === 'no-restricted-imports')).toBe(true);
  });

  it('allows temporal-polyfill inside time/', async () => {
    const code = "import { Temporal } from 'temporal-polyfill';\nexport const t = Temporal;\n";
    expect(await lint(code, 'time/x.ts')).toEqual([]);
  });

  it('accepts a clean snippet', async () => {
    const code =
      "import { randomUUID } from 'node:crypto';\nimport type { Foo } from './foo.js';\nexport const id = (f: Foo): string => `${randomUUID()}${String(f)}`;\n";
    expect(await lint(code, 'domain/x.ts')).toEqual([]);
  });
});
