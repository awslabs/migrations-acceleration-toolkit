/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IMiddlewareContext } from './middleware/index.js';
import { createAuthzPlugin } from './middleware/authz.js';
import { createJwtPlugin } from './middleware/jwt.js';
import { initTRPC } from '@trpc/server';
import { type McpMeta } from 'trpc-to-mcp';

process.env.POWERTOOLS_SERVICE_NAME = 'MAT';
process.env.POWERTOOLS_METRICS_NAMESPACE = 'MAT';

export type Context = IMiddlewareContext;

export const t = initTRPC.context<Context>().meta<McpMeta>().create();

/**
 * Every procedure in the app is built from this one, so the two plugins below
 * cover the entire API surface: `createJwtPlugin` establishes *who* the caller is
 * and `createAuthzPlugin` decides *what they may do* (R9). The MCP router reuses
 * these same procedure objects, so it is covered too.
 */
export const publicProcedure = t.procedure
  // .concat(createLoggerPlugin())
  // .concat(createTracerPlugin())
  // .concat(createMetricsPlugin())
  // .concat(createErrorPlugin())
  .concat(createJwtPlugin())
  .concat(createAuthzPlugin());
