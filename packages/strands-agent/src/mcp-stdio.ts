#!/usr/bin/env node
/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createMcpServer } from './mcp-server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

void (async () => {
  try {
    const transport = new StdioServerTransport();
    await createMcpServer().connect(transport);
    console.error('Chat Agent MCP Server listening on STDIO');
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
})();
