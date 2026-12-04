/**
 * Diagnostic logger for the MCP server (Requirements 9.1-9.5, 9.12).
 *
 * Every record is one JSON object on its own line, written to standard error only.
 * Standard output carries MCP protocol messages and is never touched here.
 *
 * `@bookbone/core` does not export `maskEmail`, so this module logs no Customer
 * email address at all. Records carry only fixed, caller-supplied non-secret fields.
 */
import type { ToolErrorCode } from './tool-registry.js';

export interface ToolCallLogEntry {
  readonly tool: string;
  readonly outcome: 'ok' | ToolErrorCode;
  readonly durationMs: number;
}

/** Writes one JSON line to standard error. A write failure must never crash the server. */
function writeLine(record: Readonly<Record<string, unknown>>): void {
  try {
    process.stderr.write(`${JSON.stringify(record)}\n`);
  } catch {
    // Logging is best effort; swallow so a broken stderr cannot stop the server.
  }
}

/** Logs exactly `tool`, `outcome` and `durationMs`: no arguments, no result payload. */
export function logToolCall(entry: ToolCallLogEntry): void {
  writeLine({
    tool: entry.tool,
    outcome: entry.outcome,
    durationMs: entry.durationMs,
  });
}

/** Logs a startup message. Callers must pass text free of secrets and addresses. */
export function logStartup(message: string): void {
  writeLine({ event: 'startup', message });
}

/** Logs a failure kind only (for example `stderr_write_failed`): no body, no address. */
export function logFailure(kind: string): void {
  writeLine({ event: 'failure', kind });
}
