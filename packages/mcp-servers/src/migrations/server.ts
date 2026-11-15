/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createMcpServer } from 'trpc-to-mcp';
import { mcpRouter, type Context } from ':mat/backend';
import { serviceTokenHeaders } from ':mat/common';

/**
 * Create the MCP Server by converting tRPC procedures (with mcp metadata)
 * into MCP tools via trpc-to-mcp.
 *
 * The context carries MAT's **service token**, which identifies the caller as an
 * internal platform component and resolves to a narrow, fixed permission set —
 * everything the MCP allowlist can reach and nothing else.
 *
 * It replaces a JWT-shaped string this server used to forge. That string carried
 * only one of the two headers the JWT middleware needs, and put the username under
 * `cognito:username` rather than `username`, so it never parsed: the request
 * arrived with no identity at all, which today means unrestricted access.
 */
export const createServer = () => {
  const ctx: Context = {
    request: {
      headers: serviceTokenHeaders('mcp-server'),
    },
    response: {
      // No-op response for internal MCP server calls — responses are not used
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      appendHeader: () => {},
    },
  };

  return createMcpServer(
    { name: 'MAT Platform', version: '1.0.0' },
    mcpRouter,
    ctx,
  );
};
