/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createMcpServer } from './mcp-server.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type Express, Request, Response } from 'express';
import { KIRO_MCP_PORT } from ':mat/common';
import { CHAT_USER_HEADER } from './chat-user.js';

/**
 * Build the Express app serving the chat agent's UI-action MCP server at
 * `POST /mcp` (stateless Streamable HTTP transport, one server per request).
 */
export const createMcpHttpApp = (): Express => {
  const app = express();
  app.use(express.json());

  // Some MCP clients may not send the Accept header required by
  // StreamableHTTPServerTransport. Inject it so the transport accepts the request.
  app.use((req, _res, next) => {
    if (!req.headers['accept']) {
      req.headers['accept'] = 'application/json, text/event-stream';
    }
    next();
  });

  app.post('/mcp', async (req: Request, res: Response) => {
    const userKey = req.header(CHAT_USER_HEADER);
    if (!userKey) {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32600, message: `Missing ${CHAT_USER_HEADER} header` },
        id: null,
      });
      return;
    }
    try {
      const server = createMcpServer(userKey);
      const transport: StreamableHTTPServerTransport =
        new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
      res.on('close', () => {
        console.log('Request closed');
        transport.close();
        server.close();
      });
      await server.connect(transport);
      // express.json() already consumed the request stream, so the parsed body
      // must be handed to the transport explicitly.
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('Error handling MCP request:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal server error',
          },
          id: null,
        });
      }
    }
  });

  app.get('/mcp', async (_req: Request, res: Response) => {
    console.log('Received GET MCP request');
    res.writeHead(405).end(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Method not allowed.',
        },
        id: null,
      }),
    );
  });

  app.delete('/mcp', async (_req: Request, res: Response) => {
    console.log('Received DELETE MCP request');
    res.writeHead(405).end(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Method not allowed.',
        },
        id: null,
      }),
    );
  });

  return app;
};

/** Start the UI-action MCP HTTP server on {@link KIRO_MCP_PORT}. */
export const startMcpHttpServer = (name = 'Chat Agent') => {
  const app = createMcpHttpApp();
  return app.listen(KIRO_MCP_PORT, () => {
    console.log(`${name} MCP HTTP Server listening on port ${KIRO_MCP_PORT}`);
  });
};
