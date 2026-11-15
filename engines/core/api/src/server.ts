/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { AppRouter, appRouter } from './router.js';
import {
  CreateHTTPContextOptions,
  createHTTPHandler,
} from '@trpc/server/adapters/standalone';
import {
  CreateWSSContextFnOptions,
  applyWSSHandler,
} from '@trpc/server/adapters/ws';

import { IMiddlewareContext } from './middleware/index.js';
import { WebSocketServer } from 'ws';
import cors from 'cors';
import { createServer } from 'http';
import { createMatRoutes } from './routes/mat.js';

const PORT = parseInt(process.env.API_PORT || '3000');

const createContext = (
  opts: CreateHTTPContextOptions | CreateWSSContextFnOptions,
): IMiddlewareContext => {
  return {
    logger: undefined,
    metrics: undefined,
    tracer: undefined,
  } as IMiddlewareContext;
};

// Initialize MAT routes with the tRPC router for OpenAPI generation
// staticDir points to the directory containing pilet.js (copied during Docker build)
const matRoutes = createMatRoutes({
  router: appRouter,
  apiTitle: 'Core Engine API',
  apiVersion: '1.0.0',
  basePath: '/api',
  staticDir: process.env.STATIC_DIR,
  workflowsDir: process.env.WORKFLOWS_DIR,
});

const handler = createHTTPHandler({
  router: appRouter,
  middleware: cors(),
  createContext,
  basePath: '/api/',
});

const server = createServer((req, res) => {
  // Handle MAT-specific routes (not managed by tRPC)
  if (matRoutes.handleMatRoute(req, res)) {
    return;
  }

  handler(req, res);
});

const wss = new WebSocketServer({
  server,
  path: '/wss',
});
applyWSSHandler<AppRouter>({
  wss,
  router: appRouter,
  createContext,
});

server.listen(PORT);

console.log(`TRPC server listening on port ${PORT}`);
