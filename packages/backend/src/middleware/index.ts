/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { IJwtContext } from './jwt.js';
import { ILoggerContext } from './logger.js';
import { IMetricsContext } from './metrics.js';
import { ITracerContext } from './tracer.js';

export * from './logger.js';
export * from './metrics.js';
export * from './tracer.js';
export * from './error.js';

interface IBaseContext {
  request?: { headers: Record<string, unknown>; url?: string; host?: string };
  response: {
    appendHeader(headerName: string, headerValue: string): void;
  };
}

export type IMiddlewareContext = IBaseContext &
  ILoggerContext &
  IMetricsContext &
  ITracerContext &
  IJwtContext;
