/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAddTool } from './tools/add.js';
import { registerSampleGuidanceResource } from './resources/sample-guidance.js';

/**
 * Create the MCP Server
 */
export const createServer = () => {
  const server = new McpServer({
    name: '',
    version: '1.0.0',
  });

  registerAddTool(server);
  registerSampleGuidanceResource(server);

  return server;
};
