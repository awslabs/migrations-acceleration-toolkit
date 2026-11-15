/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { AppRouter, appRouter } from './router.js';
import {
  CreateHTTPContextOptions,
  createHTTPServer,
} from '@trpc/server/adapters/standalone';
import {
  CreateWSSContextFnOptions,
  applyWSSHandler,
} from '@trpc/server/adapters/ws';

import { KIRO_AGENT_PORT } from ':mat/common';
import { WebSocketServer } from 'ws';
import cors from 'cors';

const createContext = (
  opts: CreateHTTPContextOptions | CreateWSSContextFnOptions,
) => {
  const req = 'req' in opts ? opts.req : undefined;
  return {
    request: req
      ? {
          headers: req.headers as Record<string, any>,
          url: req.url,
          host: (req.headers.host as string) ?? '',
        }
      : undefined,
  };
};

const server = createHTTPServer({
  router: appRouter,
  middleware: cors(),
  createContext,
  basePath: '/invocations/',
});

const wss = new WebSocketServer({
  server,
  path: '/invocations/wss',
});
applyWSSHandler<AppRouter>({
  wss,
  router: appRouter,
  createContext,
});

server.listen(KIRO_AGENT_PORT);

console.log(`Kiro Agent tRPC server listening on port ${KIRO_AGENT_PORT}`);
console.log(`  HTTP: http://localhost:${KIRO_AGENT_PORT}/invocations/`);
console.log(`  WS:   ws://localhost:${KIRO_AGENT_PORT}/invocations/wss`);
