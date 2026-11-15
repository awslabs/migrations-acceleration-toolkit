/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  groupByKeys,
  namespaceEntity,
  type Metric,
  type ResolvedTimeRange,
} from '../../schema/metrics.js';
import {
  aggregateExpr,
  assertMeasureStatistic,
  bindableValue,
  executionScopeClause,
  quoteIdent,
  resolveDimension,
  type CompiledMetric,
} from './dimension-sql.js';
import { entityConfig } from './entities.js';
import { compileTimeSeriesMetric } from './metric-timeseries.js';

export {
  dimensionKeysByOwnership,
  resolveDimension,
  type CompiledMetric,
  type DimensionRef,
} from './dimension-sql.js';

export function compileMetric(
  metric: Metric,
  scope: string,
  timeRange?: ResolvedTimeRange,
  bucketed = true,
  /**
   * The executions the caller may see (R10, §7.2). Undefined is unrestricted; an
   * empty list means nothing is visible. Pushed into the SQL rather than filtered
   * afterwards, because these queries aggregate — a post-hoc row filter cannot
   * un-sum a total that included rows the caller may not see.
   */
  visibleExecutionIds?: readonly string[],
): CompiledMetric {
  if (!timeRange) {
    return compileCurrentStateMetric(metric, scope, visibleExecutionIds);
  }
  return compileTimeSeriesMetric(
    metric,
    scope,
    timeRange,
    bucketed,
    visibleExecutionIds,
  );
}

function compileCurrentStateMetric(
  metric: Metric,
  scope: string,
  visibleExecutionIds?: readonly string[],
): CompiledMetric {
  const [namespace, measure, statistic, ...modifiers] = metric;
  const entity = namespaceEntity(namespace);
  const config = entityConfig(entity);
  assertMeasureStatistic(entity, measure, statistic);

  const selectParams: unknown[] = [];
  const whereParams: unknown[] = [];
  const groupParams: unknown[] = [];

  let measureExpr: string | null = null;
  if (measure !== config.sentinel) {
    const ref = resolveDimension(measure, namespace);
    measureExpr = ref.expr;
    selectParams.push(...ref.params);
  }
  const valueExpr = aggregateExpr(statistic, measureExpr);

  const whereClauses: string[] = [
    `${quoteIdent(config.deletedColumn)} IS NULL`,
  ];
  if (scope !== 'global') {
    whereClauses.push(`${quoteIdent(config.scopeColumn)} = ?`);
    whereParams.push(scope);
  }
  const visibilityScope = executionScopeClause(
    config.scopeColumn,
    visibleExecutionIds,
  );
  if (visibilityScope) {
    whereClauses.push(visibilityScope.clause);
    whereParams.push(...visibilityScope.params);
  }

  const groupKeys: string[] = [];
  const keyColumns: string[] = [];
  const keySelectExprs: string[] = [];
  for (const modifier of modifiers) {
    if (modifier.Filter) {
      for (const [rawKey, value] of Object.entries(modifier.Filter)) {
        const ref = resolveDimension(rawKey, namespace);
        whereClauses.push(`${ref.expr} = ?`);
        whereParams.push(...ref.params, bindableValue(value));
      }
    }
    for (const rawKey of groupByKeys(modifier.GroupBy)) {
      const ref = resolveDimension(rawKey, namespace);
      const column = `g${keyColumns.length}`;
      keySelectExprs.push(`${ref.expr} AS ${column}`);
      groupParams.push(...ref.params);
      groupKeys.push(rawKey);
      keyColumns.push(column);
    }
  }

  const parts = [
    `SELECT ${[...keySelectExprs, `${valueExpr} AS value`].join(', ')}`,
    `FROM ${quoteIdent(config.table)}`,
    `WHERE ${whereClauses.join(' AND ')}`,
  ];
  const params = [...groupParams, ...selectParams, ...whereParams];
  if (keyColumns.length) {
    parts.push(`GROUP BY ${keyColumns.join(', ')}`);
  }

  return { sql: parts.join('\n'), params, groupKeys, keyColumns };
}
