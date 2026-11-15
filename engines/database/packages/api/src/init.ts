/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  IMiddlewareContext,
  createErrorPlugin,
  createLoggerPlugin,
  createMetricsPlugin,
  createTracerPlugin,
} from './middleware/index.js';

import { initTRPC } from '@trpc/server';
import { type McpMeta } from 'trpc-to-mcp';
import { createJwtPlugin } from './middleware/jwt.js';

process.env.POWERTOOLS_SERVICE_NAME = 'EngineDatabaseApi';
process.env.POWERTOOLS_METRICS_NAMESPACE = 'EngineDatabaseApi';

export type Context = IMiddlewareContext & {
  request?: { headers: Record<string, unknown>; url?: string };
};

export const t = initTRPC.context<Context>().meta<McpMeta>().create();

export const publicProcedure = t.procedure
  .concat(createLoggerPlugin())
  .concat(createTracerPlugin())
  .concat(createMetricsPlugin())
  .concat(createErrorPlugin())
  .concat(createJwtPlugin());
