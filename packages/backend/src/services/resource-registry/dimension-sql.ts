/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  groupByKeys,
  isNamespace,
  namespaceEntity,
  namespaceOwnership,
  type Metric,
  type MetricModifier,
  type Namespace,
  type Statistic,
} from '../../schema/metrics.js';
import { entityConfig } from './entities.js';

export interface CompiledMetric {
  sql: string;
  params: unknown[];
  groupKeys: string[];
  keyColumns: string[];
}

export interface DimensionRef {
  expr: string;
  params: unknown[];
}

// SQL cannot bind an identifier (table/column name), so identifiers from the
// entity config are interpolated. Quote them as SQLite identifiers — wrapped in
// double quotes, embedded quotes doubled — so an interpolated name is inert
// regardless of its content.
export function quoteIdent(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

// A raw key is either bare (resolves against the metric head's namespace) or
// prefixed `<namespace>:<key>` to cross into another ownership of the same entity.
export function splitNamespace(
  rawKey: string,
  defaultNamespace: Namespace,
): { namespace: Namespace; key: string } {
  const sep = rawKey.indexOf(':');
  if (sep !== -1) {
    const prefix = rawKey.slice(0, sep);
    if (isNamespace(prefix)) {
      return { namespace: prefix, key: rawKey.slice(sep + 1) };
    }
  }
  return { namespace: defaultNamespace, key: rawKey };
}

// Resolve a dimension to a SQL expression over its entity's projection — the
// single allowlist-safe path. Exported so other readers (distinct-value lookups)
// share the same allowlist instead of building column references themselves.
export function resolveDimension(
  rawKey: string,
  defaultNamespace: Namespace,
): DimensionRef {
  const { namespace, key } = splitNamespace(rawKey, defaultNamespace);
  const config = entityConfig(namespaceEntity(namespace));
  const ownership = namespaceOwnership(namespace);

  if (ownership === 'Platform') {
    if (!config.platformColumns.has(key)) {
      throw new Error(`Unknown Platform dimension: ${key}`);
    }
    return { expr: quoteIdent(key), params: [] };
  }

  const column = config.ownershipColumns[ownership];
  if (!column) {
    throw new Error(`Unknown dimension ownership: ${namespace}`);
  }
  return {
    expr: `json_extract(${quoteIdent(column)}, ?)`,
    params: [`$."${key}"`],
  };
}

// The flattened dimension keys a metric reads, grouped by resolved ownership —
// its measure, GroupBy, and Filter keys (prefixed `<namespace>:` or bare, taking
// the metric's head namespace). Only ownerships actually referenced appear.
export function dimensionKeysByOwnership(
  metric: Metric,
): Record<string, string[]> {
  const [head, measure, , ...modifiers] = metric;
  const rawKeys = [measure];
  for (const modifier of modifiers as MetricModifier[]) {
    rawKeys.push(...groupByKeys(modifier.GroupBy));
    if (modifier.Filter) rawKeys.push(...Object.keys(modifier.Filter));
  }
  const byOwnership: Record<string, string[]> = {};
  for (const rawKey of rawKeys) {
    const { namespace, key } = splitNamespace(rawKey, head);
    const ownership = namespaceOwnership(namespace);
    const keys = (byOwnership[ownership] ??= []);
    if (!keys.includes(key)) keys.push(key);
  }
  return byOwnership;
}

export function assertMeasureStatistic(
  entity: string,
  measure: string,
  statistic: Statistic,
): void {
  const { sentinel } = entityConfig(entity);
  if (statistic === 'Count' && measure !== sentinel) {
    throw new Error(`Count is only valid with the ${sentinel} measure`);
  }
  if (statistic !== 'Count' && measure === sentinel) {
    throw new Error(`${statistic} requires a numeric measure, not ${sentinel}`);
  }
}

// better-sqlite3 cannot bind a JS boolean, and json_extract yields 1/0 for JSON
// booleans — so a boolean filter value is coerced to 1/0 before it is bound.
export function bindableValue(value: unknown): unknown {
  return typeof value === 'boolean' ? (value ? 1 : 0) : value;
}

export function aggregateExpr(
  statistic: Statistic,
  measureExpr: string | null,
): string {
  if (statistic === 'Count') return 'COUNT(*)';
  if (!measureExpr) {
    throw new Error(`Statistic ${statistic} requires a numeric measure`);
  }
  const fn =
    statistic === 'Sum'
      ? 'SUM'
      : statistic === 'Average'
        ? 'AVG'
        : statistic === 'Min'
          ? 'MIN'
          : 'MAX';
  return `${fn}(${measureExpr})`;
}

/**
 * The read-scope predicate for R10 (§7.2): restrict a query to the execution
 * instances the caller may see.
 *
 * `undefined` means unrestricted and adds nothing. An **empty** list means the
 * caller may see nothing, which has to become `1 = 0` rather than no clause at all
 * — an `IN ()` list is not valid SQL, and treating "nothing visible" as "no filter"
 * would show a user every row instead of none. `prefix` names the aliased table in
 * the queries that join (`e.`).
 */
export function executionScopeClause(
  column: string,
  executionIds: readonly string[] | undefined,
  prefix = '',
): { clause: string; params: unknown[] } | undefined {
  if (executionIds === undefined) return undefined;
  if (executionIds.length === 0) return { clause: '1 = 0', params: [] };
  const placeholders = executionIds.map(() => '?').join(', ');
  return {
    clause: `${prefix}${quoteIdent(column)} IN (${placeholders})`,
    params: [...executionIds],
  };
}
