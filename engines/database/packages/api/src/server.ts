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
import { resumeExecutionAsyncTasks } from './procedures/execution-async-task-restart.js';
import { createMatRoutes } from './routes/mat.js';
import { createServer } from 'http';
import { promises as fsPromises } from 'fs';
import { join, resolve, sep } from 'path';

const PORT = parseInt(process.env.API_PORT || '3000');

type CreateContextOptions =
  | CreateHTTPContextOptions
  | CreateWSSContextFnOptions;
type InternalContext = IMiddlewareContext & {
  request?: { headers: Record<string, unknown>; url?: string };
};

const createContext = (opts: CreateContextOptions): InternalContext => {
  return {
    logger: undefined,
    metrics: undefined,
    tracer: undefined,
    request: 'req' in opts ? opts.req : undefined,
  };
};

// Initialize MAT routes with the tRPC router for OpenAPI generation
// staticDir points to the directory containing pilet.js (copied during Docker build)
const matRoutes = createMatRoutes({
  router: appRouter,
  apiTitle: 'Database Engine API',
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

const DATA_DIR = process.env.DATA_DIR || '/data';
const TASKS_DIR = join(DATA_DIR, 'tasks');
// Collectors write merged CSVs under these directories. Downloads must not be
// allowed to escape them via a manipulated csvFilePath in the task JSON.
const ORACLE_COLLECTIONS_DIR = resolve(DATA_DIR, 'oracle-collections');
const SQLSERVER_COLLECTIONS_DIR = resolve(DATA_DIR, 'sqlserver-collections');

/**
 * Returns true if `candidate` resolves to a path inside `baseDir` (or is
 * baseDir itself). Guards against path-traversal / absolute-path escapes.
 */
function isPathInside(baseDir: string, candidate: string): boolean {
  const resolved = resolve(candidate);
  return resolved === baseDir || resolved.startsWith(baseDir + sep);
}

const server = createServer(async (req, res) => {
  // Handle MAT-specific routes (not managed by tRPC)
  if (matRoutes.handleMatRoute(req, res)) {
    return;
  }

  // Handle IaC archive download
  const downloadMatch = req.url?.match(
    /^\/api\/downloads\/iac\/([a-zA-Z0-9-_]+)\/archive\.zip$/,
  );
  if (downloadMatch && req.method === 'GET') {
    const token = downloadMatch[1];
    const taskFilePath = join(TASKS_DIR, `generate-iac-${token}.json`);

    try {
      const content = await fsPromises.readFile(taskFilePath, 'utf-8');
      const state = JSON.parse(content);

      if (!state.archivePath) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No archive available' }));
        return;
      }

      const stat = await fsPromises.stat(state.archivePath);
      const fileName = `iac-${state.migrationId}.zip`;

      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': stat.size,
      });

      const { createReadStream } = await import('fs');
      const stream = createReadStream(state.archivePath);
      stream.pipe(res);
      return;
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Task not found' }));
      return;
    }
  }

  // Handle Oracle collection CSV download
  const csvDownloadMatch = req.url?.match(
    /^\/api\/downloads\/oracle-collection\/([a-zA-Z0-9-_]+)\/collection\.csv$/,
  );
  if (csvDownloadMatch && req.method === 'GET') {
    const token = csvDownloadMatch[1];
    const taskFilePath = join(TASKS_DIR, `oracle-collection-${token}.json`);

    try {
      const content = await fsPromises.readFile(taskFilePath, 'utf-8');
      const state = JSON.parse(content);

      if (!state.csvFilePath) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No CSV file available' }));
        return;
      }

      // Confine the served file to the Oracle collections directory so a
      // manipulated csvFilePath cannot be used to read arbitrary files.
      if (!isPathInside(ORACLE_COLLECTIONS_DIR, state.csvFilePath)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid CSV file path' }));
        return;
      }

      const stat = await fsPromises.stat(state.csvFilePath);
      const fileName = `oracle-collection-${token}.csv`;

      res.writeHead(200, {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': stat.size,
        'Access-Control-Allow-Origin': '*',
      });

      const { createReadStream } = await import('fs');
      const stream = createReadStream(state.csvFilePath);
      stream.pipe(res);
      return;
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Task not found' }));
      return;
    }
  }

  // Handle SQL Server collection CSV download
  const sqlServerCsvDownloadMatch = req.url?.match(
    /^\/api\/downloads\/sqlserver-collection\/([a-zA-Z0-9-_]+)\/collection\.csv$/,
  );
  if (sqlServerCsvDownloadMatch && req.method === 'GET') {
    const token = sqlServerCsvDownloadMatch[1];
    const taskFilePath = join(TASKS_DIR, `sqlserver-collection-${token}.json`);

    try {
      const content = await fsPromises.readFile(taskFilePath, 'utf-8');
      const state = JSON.parse(content);

      if (!state.csvFilePath) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No CSV file available' }));
        return;
      }

      // Confine the served file to the SQL Server collections directory so a
      // manipulated csvFilePath cannot be used to read arbitrary files.
      if (!isPathInside(SQLSERVER_COLLECTIONS_DIR, state.csvFilePath)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid CSV file path' }));
        return;
      }

      const stat = await fsPromises.stat(state.csvFilePath);
      const fileName = `sqlserver-collection-${token}.csv`;

      res.writeHead(200, {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': stat.size,
        'Access-Control-Allow-Origin': '*',
      });

      const { createReadStream } = await import('fs');
      const stream = createReadStream(state.csvFilePath);
      stream.pipe(res);
      return;
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Task not found' }));
      return;
    }
  }

  // Handle refined IaC archive download
  const refinedDownloadMatch = req.url?.match(
    /^\/api\/downloads\/iac-refined\/([a-zA-Z0-9-_]+)\/archive\.zip$/,
  );
  if (refinedDownloadMatch && req.method === 'GET') {
    const token = refinedDownloadMatch[1];
    const taskFilePath = join(TASKS_DIR, `review-refine-iac-${token}.json`);

    try {
      const content = await fsPromises.readFile(taskFilePath, 'utf-8');
      const state = JSON.parse(content);

      if (!state.archivePath) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No archive available' }));
        return;
      }

      const stat = await fsPromises.stat(state.archivePath);
      const fileName = `iac-refined-${state.migrationId}.zip`;

      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': stat.size,
      });

      const { createReadStream } = await import('fs');
      const stream = createReadStream(state.archivePath);
      stream.pipe(res);
      return;
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Task not found' }));
      return;
    }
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

void resumeExecutionAsyncTasks();
