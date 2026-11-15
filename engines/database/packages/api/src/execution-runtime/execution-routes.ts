/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { SourceEngine } from '../schema/source-engine.js';
import { ORACLE_EXECUTION_ROUTE } from './oracle-execution-route.js';
import { SQLSERVER_EXECUTION_ROUTE } from './sqlserver-execution-route.js';
import type { IExecutionRoute } from './execution-route.js';

/**
 * The route of a database's engine, for the tasks every engine's waves share.
 * A record without an engine is Oracle's, as the inventory had no other.
 */
export function executionRouteOf(
  engine: SourceEngine | undefined,
): IExecutionRoute {
  return engine === 'sqlserver'
    ? SQLSERVER_EXECUTION_ROUTE
    : ORACLE_EXECUTION_ROUTE;
}
