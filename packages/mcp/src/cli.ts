// Command line entry for the MCP server. Standard output carries protocol messages only; every
// diagnostic goes to standard error.
import { randomBytes } from 'node:crypto';
import { loadConfigModule, loadSeedModule } from './config-loader.js';
import { logStartup } from './logging.js';
import { createBookboneServer, serveBookboneStdio } from './mcp-binding.js';
import { createLocalRuntime } from './runtime.js';

export interface CliArgs {
  readonly configPath: string;
  readonly seedPath?: string;
}

const USAGE = 'usage: bookbone-mcp --config <path> [--seed <path>]';

/** Parses `--config <path>` (required) and `--seed <path>` (optional). Returns an error text on failure. */
export function parseArgs(argv: readonly string[]): CliArgs | string {
  let configPath: string | undefined;
  let seedPath: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag !== '--config' && flag !== '--seed') {
      return `unknown argument "${String(flag)}". ${USAGE}`;
    }
    const value = argv[i + 1];
    if (value === undefined || value === '' || value.startsWith('--')) {
      return `${flag} needs a path. ${USAGE}`;
    }
    if (flag === '--config') configPath = value;
    else seedPath = value;
    i += 1;
  }
  if (configPath === undefined) return `--config is required. ${USAGE}`;
  return seedPath === undefined ? { configPath } : { configPath, seedPath };
}

function fail(message: string): never {
  process.stderr.write(`bookbone-mcp: ${message}\n`);
  process.exit(1);
}

/** Starts the server. Exits non-zero with a stderr message on any startup failure. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  if (typeof args === 'string') fail(args);

  try {
    // With no Owner_Key and a seed to apply, the engine needs some credential to accept the seed.
    // A random one is used for the engine only. It is never printed and never given to the binding.
    const configuredKey = process.env['BOOKBONE_OWNER_API_KEY']?.trim() ?? '';
    const seedCredential =
      configuredKey !== '' || args.seedPath === undefined
        ? configuredKey
        : randomBytes(16).toString('hex');
    const runtime = createLocalRuntime({
      env: { ...process.env, BOOKBONE_OWNER_API_KEY: seedCredential },
    });

    const loaded = await loadConfigModule(args.configPath);
    if (!loaded.ok) fail(loaded.error);
    const configResult = await runtime.engine.loadConfig(loaded.value.engineConfig);
    if (!configResult.ok) fail(`invalid configuration: ${configResult.error.message}`);

    if (args.seedPath !== undefined) {
      const seed = await loadSeedModule(args.seedPath);
      if (!seed.ok) fail(seed.error);
      const seeded = await seed.value(runtime.engine, seedCredential);
      if (!seeded.ok) fail(`seeding failed: ${seeded.error.message}`);
    }

    const server = createBookboneServer(runtime.engine, loaded.value, configuredKey);
    serveBookboneStdio(server);
    logStartup('bookbone-mcp serving on stdio');
  } catch (cause) {
    fail(cause instanceof Error ? cause.message : String(cause));
  }
}
