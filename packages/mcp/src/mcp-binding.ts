// MCP SDK binding: the only module that imports `@modelcontextprotocol/server`. It registers the
// Tool_Registry tools on an McpServer and routes every call through `dispatchTool`.
import type { BookingEngine } from '@bookbone/core';
import {
  McpServer,
  fromJsonSchema,
  type CallToolResult,
  type JsonSchemaValidator,
} from '@modelcontextprotocol/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { LoadedConfig } from './config-loader.js';
import { logStartup } from './logging.js';
import { dispatchTool } from './tool-dispatch.js';
import { TOOL_REGISTRY, type JsonSchemaDoc } from './tool-registry.js';

export const SERVER_NAME = 'bookbone-mcp';
export const SERVER_VERSION = '0.1.0';

/** `fromJsonSchema` takes the SDK's own JSON Schema type; the registry's plain documents fit it. */
type SdkJsonSchema = Parameters<typeof fromJsonSchema>[0];

/**
 * The SDK would otherwise validate input with its default AJV check before our handler runs and
 * answer with its own text error. This validator accepts everything, so the schema is still
 * advertised to clients while the registry validation in `dispatchTool` produces INVALID_INPUT.
 */
const PASS_THROUGH_VALIDATOR: NonNullable<Parameters<typeof fromJsonSchema>[1]> = {
  getValidator: <T>(): JsonSchemaValidator<T> => {
    return (input) => ({ valid: true, data: input as T, errorMessage: undefined });
  },
};

function asSdkSchema(doc: JsonSchemaDoc): SdkJsonSchema {
  // The registry documents are plain JSON Schema objects; the SDK type is a structural superset.
  return doc as unknown as SdkJsonSchema;
}

/**
 * Builds a server with the Public_Tools always registered and the Owner_Tools registered only when
 * `ownerKey` is non-empty. The key itself is never used here: the engine compares it.
 */
export function createBookboneServer(
  engine: BookingEngine,
  config: LoadedConfig,
  ownerKey: string,
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  const ownerEnabled = ownerKey !== '';
  if (!ownerEnabled) {
    logStartup('Owner_Tools disabled: no owner key configured');
  }
  const ctx = { engine, config };

  for (const def of TOOL_REGISTRY) {
    if (def.kind === 'owner' && !ownerEnabled) continue;
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: fromJsonSchema<Record<string, unknown>>(
          asSdkSchema(def.inputSchema),
          PASS_THROUGH_VALIDATOR,
        ),
        outputSchema: fromJsonSchema<Record<string, unknown>>(
          asSdkSchema(def.outputSchema),
          PASS_THROUGH_VALIDATOR,
        ),
      },
      async (args): Promise<CallToolResult> => {
        const outcome = await dispatchTool(ctx, def.name, args);
        if (outcome.ok) {
          const structuredContent = { ...outcome.value };
          return {
            content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
            structuredContent,
          };
        }
        const structuredContent = { ...outcome.error } as Record<string, unknown>;
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      },
    );
  }
  return server;
}

/** Serves the server over stdio. Stdout carries protocol messages only. */
export function serveBookboneStdio(server: McpServer): StdioServerHandle {
  return serveStdio(() => server);
}
