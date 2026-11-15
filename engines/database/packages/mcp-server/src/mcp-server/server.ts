/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { extractToolsFromProcedures, setRequestHandler } from 'trpc-to-mcp';
import { appRouter, type Context } from '@mat/engine-database-api';

/**
 * Create the MCP Server for the database engine.
 * Converts tRPC procedures (with mcp metadata) into MCP tools via trpc-to-mcp.
 *
 * trpc-to-mcp does not forward MCP annotations, so we rebuild what its
 * createMcpServer does and tag each tool with a readOnlyHint derived from the
 * tRPC procedure type: queries are read-only, mutations are writes. This lets
 * the platform surface a Read/Write indicator per tool.
 */
export const createServer = () => {
  // The tRPC context includes AWS Lambda types that aren't available in MCP context.
  // The middleware plugins (logger, tracer, metrics) create their own instances,
  // so an empty context is safe here.
  const ctx = {} as Context;

  // _def.procedures is a flat record keyed by dotted path at runtime, but is
  // typed as the decorated router tree, so index it via a narrowed cast.
  const procedures = appRouter._def.procedures as unknown as Record<
    string,
    { _def: { type: string } }
  >;
  const tools = extractToolsFromProcedures(appRouter).map((tool) => {
    const procedure = procedures[tool.pathInRouter.join('.')];
    const readOnlyHint = procedure?._def.type === 'query';
    return { ...tool, annotations: { readOnlyHint } };
  });

  const server = new McpServer(
    { name: 'database-engine-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  setRequestHandler(server.server, tools, appRouter.createCaller(ctx));
  return server;
};
