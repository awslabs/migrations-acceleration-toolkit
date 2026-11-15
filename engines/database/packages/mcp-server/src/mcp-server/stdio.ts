#!/usr/bin/env node
/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createServer } from './server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

void (async () => {
  try {
    const transport = new StdioServerTransport();
    await createServer().connect(transport);
    console.error('Database Engine MCP Server listening on STDIO');
  } catch (e) {
    console.error(e);
  }
})();
