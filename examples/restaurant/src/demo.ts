import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Thin CLI entry for the restaurant demo. It checks the Node major version against `.nvmrc`,
 * runs the demo flow and prints the report. It holds no booking logic.
 *
 * Streams: the demo report and the emails each step sent go to standard output, the emails
 * indented under their step in the console email format. Engine log records go to standard
 * error (written by the core default log sink).
 */

const NVMRC_URL = new URL('../../../.nvmrc', import.meta.url);

function requiredNodeMajor(): string {
  return (
    readFileSync(fileURLToPath(NVMRC_URL), 'utf8').trim().replace(/^v/, '').split('.')[0] ?? ''
  );
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
}

async function main(): Promise<void> {
  const required = requiredNodeMajor();
  const actual = process.versions.node.split('.')[0] ?? '';
  if (actual !== required) {
    process.stderr.write(
      `The restaurant demo requires Node ${required} (see .nvmrc), but this is Node ${process.versions.node}.\n`,
    );
    process.exitCode = 1;
    return;
  }

  // Loaded after the version check so an unsupported Node fails with the message above.
  const { createLocalRuntime } = await import('./runtime.js');
  const { runDemoFlow } = await import('./demo-flow.js');

  const runtime = createLocalRuntime({ quietEmail: true });
  const report = await runDemoFlow(runtime);
  for (const step of report.steps) {
    process.stdout.write(`${step.ok ? 'OK' : 'FAIL'}  ${step.title}\n${step.detail}\n`);
    for (const message of step.emails) {
      const entry =
        `[email] To: ${message.to}\n[email] Subject: ${message.subject}\n` +
        `[email] Body:\n${message.body}`;
      process.stdout.write(`${indent(entry)}\n`);
    }
    process.stdout.write('\n');
  }
  process.exitCode = report.allOk ? 0 : 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`FAIL  demo stopped: ${message}\n`);
  process.exitCode = 1;
});
