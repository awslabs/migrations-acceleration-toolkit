/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  groupByKeys,
  namespaceEntity,
  namespaceOwnership,
  type Metric,
  type MetricModifier,
  type Namespace,
  type ResolvedTimeRange,
  type Statistic,
} from '../../schema/metrics.js';
import {
  aggregateExpr,
  assertMeasureStatistic,
  bindableValue,
  executionScopeClause,
  quoteIdent,
  splitNamespace,
  type CompiledMetric,
  type DimensionRef,
} from './dimension-sql.js';
import { entityConfig, type EntityConfig } from './entities.js';

function resolvePayloadDimension(
  rawKey: string,
  defaultNamespace: Namespace,
  config: EntityConfig,
): DimensionRef {
  const { namespace, key } = splitNamespace(rawKey, defaultNamespace);
  const ownership = namespaceOwnership(namespace);

  if (ownership === 'Platform') {
    if (config.eventPlatformColumns.has(key)) {
      return { expr: quoteIdent(key), params: [] };
    }
    if (config.payloadPlatformFields.has(key)) {
      return { expr: 'json_extract(payload, ?)', params: [`$.${key}`] };
    }
    throw new Error(`Unknown Platform dimension: ${key}`);
  }

  const map = config.ownershipColumns[ownership];
  if (!map) throw new Error(`Unknown dimension ownership: ${namespace}`);
  return { expr: 'json_extract(payload, ?)', params: [`$.${map}."${key}"`] };
}

// The event-table platform columns a snapshot CTE must project so an outer
// GroupBy/Filter over them resolves; each ends with a trailing comma for splicing.
function eventPlatformProjection(config: EntityConfig): string {
  return [...config.eventPlatformColumns]
    .map((column) => `e.${quoteIdent(column)} AS ${quoteIdent(column)},`)
    .join('\n         ');
}

function resolveChangedKey(
  rawKey: string,
  defaultNamespace: Namespace,
  config: EntityConfig,
): string {
  const { namespace, key } = splitNamespace(rawKey, defaultNamespace);
  const ownership = namespaceOwnership(namespace);
  if (ownership === 'Platform') return key;
  const prefix = config.ownershipColumns[ownership];
  if (!prefix) throw new Error(`Unknown dimension ownership: ${namespace}`);
  return `${prefix}.${key}`;
}

// `hour` truncates via strftime because SQLite has no `'start of hour'` modifier.
function bucketParts(bucket: 'hour' | 'day' | 'month'): {
  step: string;
  startExpr: string;
  endExpr: string;
  nextExpr: string;
  txBucket: string;
} {
  if (bucket !== 'hour' && bucket !== 'day' && bucket !== 'month') {
    throw new Error(`Unsupported bucket: ${bucket}`);
  }
  if (bucket === 'hour') {
    const truncate = (e: string) => `strftime('%Y-%m-%d %H:00:00', ${e})`;
    return {
      step: '+1 hour',
      startExpr: truncate('?'),
      endExpr: truncate('?'),
      nextExpr: truncate("datetime(b, '+1 hour')"),
      txBucket: truncate('occurred_at'),
    };
  }
  if (bucket === 'month') {
    return {
      step: '+1 month',
      startExpr: "date(?, 'start of month')",
      endExpr: "date(?, 'start of month')",
      nextExpr: "date(b, '+1 month')",
      txBucket: "date(occurred_at, 'start of month')",
    };
  }
  return {
    step: '+1 day',
    startExpr: 'date(?)',
    endExpr: 'date(?)',
    nextExpr: "date(b, '+1 day')",
    txBucket: 'date(occurred_at)',
  };
}

interface Filter {
  rawKey: string;
  value: unknown;
}

interface ParsedModifiers {
  filters: Filter[];
  groupBy: string[];
  mode: 'occupancy' | 'transitions';
}

function parseModifiers(metric: Metric): ParsedModifiers {
  const filters: Filter[] = [];
  const groupBy: string[] = [];
  let mode: 'occupancy' | 'transitions' = 'transitions';
  for (const modifier of metric.slice(3) as MetricModifier[]) {
    if (modifier.Filter) {
      for (const [rawKey, value] of Object.entries(modifier.Filter)) {
        filters.push({ rawKey, value });
      }
    }
    groupBy.push(...groupByKeys(modifier.GroupBy));
    if (modifier.Mode) mode = modifier.Mode;
  }
  return { filters, groupBy, mode };
}

interface TimeSeriesQuery {
  namespace: Namespace;
  config: EntityConfig;
  measure: string;
  statistic: Statistic;
  filters: Filter[];
  groupBy: string[];
  scope: string;
  timeRange: ResolvedTimeRange;
  /** Executions the caller may see (R10, §7.2); undefined is unrestricted. */
  visibleExecutionIds?: readonly string[];
}

// Transitions and bucketed occupancy stay single-dimension (validated upstream),
// so they emit a single `key` column. Kept for those paths.
function seriesGroupKeys(
  groupBy: string | null,
): Pick<CompiledMetric, 'groupKeys' | 'keyColumns'> {
  return groupBy
    ? { groupKeys: [groupBy], keyColumns: ['key'] }
    : { groupKeys: [], keyColumns: [] };
}

export function compileTimeSeriesMetric(
  metric: Metric,
  scope: string,
  timeRange: ResolvedTimeRange,
  bucketed: boolean,
  /** Executions the caller may see (R10, §7.2); undefined is unrestricted. */
  visibleExecutionIds?: readonly string[],
): CompiledMetric {
  const [namespace, measure, statistic] = metric;
  const config = entityConfig(namespaceEntity(namespace));
  const { filters, groupBy, mode } = parseModifiers(metric);
  assertMeasureStatistic(namespaceEntity(namespace), measure, statistic);

  const query: TimeSeriesQuery = {
    namespace,
    config,
    measure,
    statistic,
    filters,
    groupBy,
    scope,
    timeRange,
    visibleExecutionIds,
  };

  if (mode === 'occupancy') {
    return bucketed
      ? compileSnapshotSeries(query)
      : compileSnapshotAtEnd(query);
  }
  return bucketed
    ? compileTransitionsSeries(query)
    : compileTransitionsInRange(query);
}

function getEventScopeClause(
  scope: string,
  config: EntityConfig,
  visibleExecutionIds?: readonly string[],
): {
  clause: string;
  params: unknown[];
} {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (scope !== 'global') {
    clauses.push(`e.${quoteIdent(config.scopeColumn)} = ?`);
    params.push(scope);
  }
  // R10: the read scope is pushed into the CTE that feeds every aggregate, so a
  // total can never be computed over rows the caller may not see.
  const visibility = executionScopeClause(
    config.scopeColumn,
    visibleExecutionIds,
    'e.',
  );
  if (visibility) {
    clauses.push(visibility.clause);
    params.push(...visibility.params);
  }

  return clauses.length
    ? { clause: `AND ${clauses.join(' AND ')}`, params }
    : { clause: '', params: [] };
}

interface SnapshotSelectAndWhere {
  keySelects: string[];
  keyColumns: string[];
  valueExpr: string;
  selectParams: unknown[];
  whereClauses: string[];
  whereParams: unknown[];
}

// The WHERE clauses assume the `rn` and `type` columns from the latest-event CTE
// the caller wraps this in, so they are snapshot-specific. `columnName` names each
// group column: the bucketed series uses a single `key`; the scalar uses `g0…gN`
// to support a multi-dimensional breakdown.
function buildSnapshotSelectAndWhere(
  { namespace, config, measure, statistic, filters }: TimeSeriesQuery,
  groupBy: string[],
  columnName: (index: number) => string,
): SnapshotSelectAndWhere {
  const selectParams: unknown[] = [];
  const keySelects: string[] = [];
  const keyColumns: string[] = [];
  groupBy.forEach((rawKey, index) => {
    const ref = resolvePayloadDimension(rawKey, namespace, config);
    const column = columnName(index);
    keySelects.push(`${ref.expr} AS ${column}`);
    selectParams.push(...ref.params);
    keyColumns.push(column);
  });
  let valueExpr = 'COUNT(*)';
  if (measure !== config.sentinel) {
    const ref = resolvePayloadDimension(measure, namespace, config);
    valueExpr = aggregateExpr(statistic, ref.expr);
    selectParams.push(...ref.params);
  }

  const whereClauses = ['rn = 1', "type != 'deleteResource'"];
  const whereParams: unknown[] = [];
  for (const { rawKey, value } of filters) {
    const ref = resolvePayloadDimension(rawKey, namespace, config);
    whereClauses.push(`${ref.expr} = ?`);
    whereParams.push(...ref.params, bindableValue(value));
  }
  return {
    keySelects,
    keyColumns,
    valueExpr,
    selectParams,
    whereClauses,
    whereParams,
  };
}

// Counts how many resources are in each state as of the window end: per resource,
// its latest event at or before `to`. `from` does not affect an as-of count.
// Supports a multi-dimensional breakdown (`g0…gN`).
function compileSnapshotAtEnd(query: TimeSeriesQuery): CompiledMetric {
  const { config, scope, timeRange, groupBy } = query;
  const snapshot = buildSnapshotSelectAndWhere(query, groupBy, (i) => `g${i}`);
  const cteScope = getEventScopeClause(
    scope,
    config,
    query.visibleExecutionIds,
  );
  const eventColumns = eventPlatformProjection(config);
  const partition = config.identityColumns
    .map((c) => `e.${quoteIdent(c)}`)
    .join(', ');

  const groupByClause = snapshot.keyColumns.length
    ? `\nGROUP BY ${snapshot.keyColumns.join(', ')}`
    : '';
  const sql = `
WITH latest AS (
  SELECT e.payload AS payload,
         ${eventColumns}
         e.type AS type,
         ROW_NUMBER() OVER (
           PARTITION BY ${partition}
           ORDER BY e.occurred_at DESC, e.seq DESC
         ) AS rn
  FROM ${quoteIdent(config.eventTable)} e
  WHERE datetime(e.occurred_at) <= datetime(?) ${cteScope.clause}
)
SELECT ${[...snapshot.keySelects, `${snapshot.valueExpr} AS value`].join(', ')}
FROM latest
WHERE ${snapshot.whereClauses.join(' AND ')}${groupByClause}`.trim();

  const params = [
    timeRange.to,
    ...cteScope.params,
    ...snapshot.selectParams,
    ...snapshot.whereParams,
  ];
  return { sql, params, groupKeys: groupBy, keyColumns: snapshot.keyColumns };
}

// The burn-up: counts how many resources are in each state at every bucket, by
// carrying each resource's latest event up to that bucket forward. occurred_at
// and datetime() are both wrapped in datetime() because occurred_at is ISO
// ('T'/'Z') while datetime() output is space-separated and zoneless; comparing
// the raw strings would be wrong.
function compileSnapshotSeries(query: TimeSeriesQuery): CompiledMetric {
  const { config, scope, timeRange, groupBy } = query;
  // Bucketed: time owns the x-axis, so the breakdown is a single key (validated).
  const singleGroup = groupBy.slice(0, 1);
  const snapshot = buildSnapshotSelectAndWhere(query, singleGroup, () => 'key');
  const bucket = bucketParts(timeRange.bucket);
  const cteScope = getEventScopeClause(
    scope,
    config,
    query.visibleExecutionIds,
  );
  const eventColumns = eventPlatformProjection(config);
  const partition = config.identityColumns
    .map((c) => `e.${quoteIdent(c)}`)
    .join(', ');
  const keyExpr = snapshot.keySelects[0]?.replace(/ AS key$/, '') ?? 'NULL';

  const sql = `
WITH RECURSIVE buckets(b) AS (
  SELECT ${bucket.startExpr}
  UNION ALL SELECT ${bucket.nextExpr} FROM buckets WHERE b < ${bucket.endExpr}
),
state_per_bucket AS (
  SELECT buckets.b AS bucket,
         e.payload AS payload,
         ${eventColumns}
         e.type AS type,
         ROW_NUMBER() OVER (
           PARTITION BY buckets.b, ${partition}
           ORDER BY e.occurred_at DESC, e.seq DESC
         ) AS rn
  FROM buckets
  JOIN ${quoteIdent(config.eventTable)} e
    ON datetime(e.occurred_at) < datetime(buckets.b, '${bucket.step}') ${cteScope.clause}
)
SELECT bucket, ${keyExpr} AS key, ${snapshot.valueExpr} AS value
FROM state_per_bucket
WHERE ${snapshot.whereClauses.join(' AND ')}
GROUP BY bucket, key
ORDER BY bucket`.trim();

  const params = [
    timeRange.from,
    timeRange.to,
    ...cteScope.params,
    ...snapshot.selectParams,
    ...snapshot.whereParams,
  ];
  return { sql, params, ...seriesGroupKeys(singleGroup[0] ?? null) };
}

// Transitions count events directly from `resource_events` (no latest-event CTE),
// bounded to the window [from, to). Only `Count` is supported for transitions.
function buildTransitionKeyAndWhere({
  namespace,
  config,
  statistic,
  filters,
  groupBy,
  scope,
  timeRange,
  visibleExecutionIds,
}: TimeSeriesQuery): {
  keyExpr: string;
  whereClauses: string[];
  params: unknown[];
} {
  if (statistic !== 'Count') {
    throw new Error(
      'Transitions (Mode: transitions) support only the Count statistic',
    );
  }

  // Transitions are single-dimension (validated): one field's change is the
  // event; any Filter narrows the rows.
  const [groupKey] = groupBy;
  const selectParams: unknown[] = [];
  let keyExpr = 'NULL';
  if (groupKey) {
    const ref = resolvePayloadDimension(groupKey, namespace, config);
    keyExpr = ref.expr;
    selectParams.push(...ref.params);
  }

  const whereClauses = [
    'datetime(occurred_at) >= datetime(?) AND datetime(occurred_at) < datetime(?)',
  ];
  const whereParams: unknown[] = [timeRange.from, timeRange.to];

  if (scope !== 'global') {
    whereClauses.push(`${quoteIdent(config.scopeColumn)} = ?`);
    whereParams.push(scope);
  }
  const visibility = executionScopeClause(
    config.scopeColumn,
    visibleExecutionIds,
  );
  if (visibility) {
    whereClauses.push(visibility.clause);
    whereParams.push(...visibility.params);
  }
  for (const { rawKey, value } of filters) {
    const ref = resolvePayloadDimension(rawKey, namespace, config);
    whereClauses.push(`${ref.expr} = ?`);
    whereParams.push(...ref.params, bindableValue(value));
  }

  // An event counts if it moved any field the metric names — its GroupBy axis or
  // a Filter key. Requiring all of them counts nothing whenever a metric names
  // both a moving and a static field, since no single event moves both; and
  // position doesn't reveal which is which, as `status` is the field that moves
  // whether it sits in the GroupBy or the Filter.
  const trackedFields = [
    ...(groupKey ? [resolveChangedKey(groupKey, namespace, config)] : []),
    ...filters.map(({ rawKey }) =>
      resolveChangedKey(rawKey, namespace, config),
    ),
  ].filter((key, index, all) => all.indexOf(key) === index);
  if (trackedFields.length === 0) {
    throw new Error(
      'A transitions metric needs a GroupBy or Filter to identify the moved field',
    );
  }
  whereClauses.push(
    `(${trackedFields
      .map(() => 'EXISTS (SELECT 1 FROM json_each(changed) WHERE value = ?)')
      .join(' OR ')})`,
  );
  whereParams.push(...trackedFields);

  return { keyExpr, whereClauses, params: [...selectParams, ...whereParams] };
}

// Counts how many resources entered each state during the window, as one value
// per group.
function compileTransitionsInRange(query: TimeSeriesQuery): CompiledMetric {
  const transition = buildTransitionKeyAndWhere(query);
  const sql = `
SELECT ${transition.keyExpr} AS key, COUNT(*) AS value
FROM ${quoteIdent(query.config.eventTable)}
WHERE ${transition.whereClauses.join(' AND ')}
GROUP BY key`.trim();
  return {
    sql,
    params: transition.params,
    ...seriesGroupKeys(query.groupBy[0] ?? null),
  };
}

// Counts how many resources entered each state per bucket — the per-bucket rate.
function compileTransitionsSeries(query: TimeSeriesQuery): CompiledMetric {
  const transition = buildTransitionKeyAndWhere(query);
  const bucket = bucketParts(query.timeRange.bucket);
  const sql = `
SELECT ${bucket.txBucket} AS bucket, ${transition.keyExpr} AS key, COUNT(*) AS value
FROM ${quoteIdent(query.config.eventTable)}
WHERE ${transition.whereClauses.join(' AND ')}
GROUP BY bucket, key
ORDER BY bucket`.trim();
  return {
    sql,
    params: transition.params,
    ...seriesGroupKeys(query.groupBy[0] ?? null),
  };
}
