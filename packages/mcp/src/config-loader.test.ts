import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfigModule, loadSeedModule } from './config-loader.js';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'bookbone-loader-'));
  writeFileSync(
    join(dir, 'config.mjs'),
    'export const engineConfig = { marker: 1 };\nexport const catalogPresentation = { services: {}, staff: {} };\n',
  );
  writeFileSync(
    join(dir, 'config-no-presentation.mjs'),
    'export const engineConfig = { marker: 2 };\n',
  );
  writeFileSync(join(dir, 'empty.mjs'), 'export const other = 1;\n');
  writeFileSync(
    join(dir, 'seed.mjs'),
    'export async function seedDemo() { return { ok: true, value: 1 }; }\n',
  );
  writeFileSync(join(dir, 'broken.mjs'), 'export const = ;\n');
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('loadConfigModule', () => {
  it('errors for a missing file', async () => {
    const result = await loadConfigModule(join(dir, 'nope.mjs'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('cannot import');
  });

  it('errors for a module with a syntax error', async () => {
    const result = await loadConfigModule(join(dir, 'broken.mjs'));
    expect(result.ok).toBe(false);
  });

  it('errors for a module without engineConfig', async () => {
    const result = await loadConfigModule(join(dir, 'empty.mjs'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('engineConfig');
  });

  it('loads a valid module with catalogPresentation', async () => {
    const result = await loadConfigModule(join(dir, 'config.mjs'));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.engineConfig).toEqual({ marker: 1 });
      expect(result.value.catalogPresentation).toEqual({ services: {}, staff: {} });
    }
  });

  it('loads a valid module without catalogPresentation', async () => {
    const result = await loadConfigModule(join(dir, 'config-no-presentation.mjs'));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.catalogPresentation).toBeUndefined();
  });
});

describe('loadSeedModule', () => {
  it('errors for a missing file', async () => {
    const result = await loadSeedModule(join(dir, 'nope.mjs'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('cannot import');
  });

  it('errors for a module without seedDemo', async () => {
    const result = await loadSeedModule(join(dir, 'empty.mjs'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('seedDemo');
  });

  it('returns the seedDemo function from a valid module', async () => {
    const result = await loadSeedModule(join(dir, 'seed.mjs'));
    expect(result.ok).toBe(true);
    if (result.ok) expect(typeof result.value).toBe('function');
  });
});
