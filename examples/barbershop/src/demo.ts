import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Thin CLI entry for the barbershop demo. It checks the Node major version against `.nvmrc`,
 * runs the demo flow and prints the report. It holds no booking logic.
 *
 * Streams: console email messages go to standard output (written by the core
 * ConsoleEmailAdapter) and engine log records go to standard error (written by the core
 * default log sink). The demo report lines go to standard output.
 */

const NVMRC_URL = new URL('../../../.nvmrc', import.meta.url);

function requiredNodeMajor(): string {
  return (
    readFileSync(fileURLToPath(NVMRC_URL), 'utf8').trim().replace(/^v/, '').split('.')[0] ?? ''
  );
}

async function main(): Promise<void> {
  const required = requiredNodeMajor();
  const actual = process.versions.node.split('.')[0] ?? '';
  if (actual !== required) {
    process.stderr.write(
      `The barbershop demo requires Node ${required} (see .nvmrc), but this is Node ${process.versions.node}.\n`,
    );
    process.exitCode = 1;
    return;
  }

  // Loaded after the version check so an unsupported Node fails with the message above.
  const { createLocalRuntime } = await import('./runtime.js');
  const { runDemoFlow } = await import('./demo-flow.js');

  const runtime = createLocalRuntime();
  const report = await runDemoFlow(runtime);
  for (const step of report.steps) {
    process.stdout.write(`${step.ok ? 'OK' : 'FAIL'}  ${step.title}\n${step.detail}\n\n`);
  }
  process.exitCode = report.allOk ? 0 : 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`FAIL  demo stopped: ${message}\n`);
  process.exitCode = 1;
});
