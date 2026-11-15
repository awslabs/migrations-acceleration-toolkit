/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  Metric,
  MetricModifier,
  TimeRange,
  Widget,
  WidgetView,
} from ':mat/backend';
import type { RouterOutputs } from '../types/api';

function groupByKeys(groupBy: string | string[] | undefined): string[] {
  if (groupBy === undefined) return [];
  return Array.isArray(groupBy) ? groupBy : [groupBy];
}

export type MetricDimension =
  RouterOutputs['resources']['listDimensions']['dimensions'][number];

export type Namespace = MetricDimension['namespace'];
export type Statistic = 'Count' | 'Sum' | 'Average' | 'Min' | 'Max';
export type Mode = 'occupancy' | 'transitions';

export const RESOURCE_SENTINEL = 'Resource';
export const VALUE_STATISTICS: Statistic[] = ['Sum', 'Average', 'Min', 'Max'];

// The relative range applied when a widget becomes windowed without an explicit
// one (last hour — the finest supported bucket).
export const DEFAULT_TIME_RANGE: TimeRange = { from: '-PT1H' };

// The widget object is the single model both views edit. An empty metrics list is
// valid while editing (the server requires ≥1, so the preview stays disabled).
export const INITIAL_WIDGET: Widget = {
  view: 'bar',
  scope: 'global',
  metrics: [],
};

export function serializeWidget(widget: Widget): string {
  return JSON.stringify(widget, null, 2);
}

export function parseWidget(
  text: string,
): { ok: true; widget: Widget } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid JSON',
    };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: 'A widget must be a JSON object.' };
  }
  if (!Array.isArray((value as { metrics?: unknown }).metrics)) {
    return { ok: false, error: 'A widget needs a "metrics" array.' };
  }
  // The backend re-validates the full schema when the preview query runs, so a
  // shape error there surfaces as a preview error rather than blocking edits.
  return { ok: true, widget: value as Widget };
}

// A dimension is identified across namespaces by its namespace + key.
export function dimensionId(
  dimension: Pick<MetricDimension, 'namespace' | 'key'>,
) {
  return `${dimension.namespace}:${dimension.key}`;
}

export function statisticsFor(dimension: MetricDimension): Statistic[] {
  return dimension.numeric ? ['Count', ...VALUE_STATISTICS] : ['Count'];
}

export function isWindowed(widget: Widget): boolean {
  return widget.view === 'timeSeries' || widget.timeRange != null;
}

// A timeSeries plots a single group dimension (time owns the x-axis), so a
// multi-dimensional breakdown there must fall back to the table. bar/pie stack
// or concatenate the extra dimensions, so they need no fallback.
export function needsTableFallback(widget: Widget): boolean {
  return (
    widget.view === 'timeSeries' &&
    widget.metrics.some((metric) => readMetric(metric).groupBy.length > 1)
  );
}

// The group dimensions a table shows as columns, taken from the first metric
// (each series shares the widget's breakdown).
export function groupDimensionNames(widget: { metrics: Metric[] }): string[] {
  const [first] = widget.metrics;
  return first ? readMetric(first).groupBy : [];
}

// A timeSeries line reads best as occupancy (a burn-up); a windowed scalar
// defaults to transitions (entered-during-range).
export function defaultMode(view: WidgetView): Mode {
  return view === 'timeSeries' ? 'occupancy' : 'transitions';
}

// A bare key resolves against the metric's own namespace; cross-namespace keys
// are prefixed so the compiler resolves them correctly.
export function namespacedKey(dim: MetricDimension, head: Namespace): string {
  return dim.namespace === head ? dim.key : `${dim.namespace}:${dim.key}`;
}

// A friendly, flat view of a metric tuple for the table — the modifier objects
// merged into named fields. Round-trips with `toMetric`.
export interface ParsedMetric {
  namespace: Namespace;
  measure: string;
  statistic: Statistic;
  groupBy: string[];
  filter?: FilterMap;
  mode?: Mode;
}

export function readMetric(metric: Metric): ParsedMetric {
  const [namespace, measure, statistic, ...modifiers] = metric;
  const merged: MetricModifier = {};
  for (const modifier of modifiers as MetricModifier[]) {
    Object.assign(merged, modifier);
  }
  return {
    namespace,
    measure,
    statistic,
    groupBy: groupByKeys(merged.GroupBy),
    filter: merged.Filter,
    mode: merged.Mode,
  };
}

export function toMetric(parsed: ParsedMetric): Metric {
  const modifier: MetricModifier = {};
  if (parsed.filter && Object.keys(parsed.filter).length) {
    modifier.Filter = parsed.filter;
  }
  if (parsed.groupBy.length) {
    modifier.GroupBy =
      parsed.groupBy.length === 1 ? parsed.groupBy[0] : parsed.groupBy;
  }
  if (parsed.mode) modifier.Mode = parsed.mode;

  const head = [parsed.namespace, parsed.measure, parsed.statistic];
  return (Object.keys(modifier).length ? [...head, modifier] : head) as Metric;
}

export type FilterMap = Record<string, string | number | boolean>;

// One filter token from a Cloudscape PropertyFilter query: a property (dimension
// key) compared by an operator to a value. We only emit and accept `=`.
export interface FilterToken {
  propertyKey?: string;
  operator: string;
  value: unknown;
}

// PropertyFilter tokens → our equality Filter map. Tokens without a property,
// without a value, or with a non-`=` operator are dropped (the UI restricts to
// `=`, this just keeps the map clean).
export function tokensToFilter(tokens: readonly FilterToken[]): FilterMap {
  const filter: FilterMap = {};
  for (const { propertyKey, operator, value } of tokens) {
    if (!propertyKey || operator !== '=' || value == null || value === '') {
      continue;
    }
    filter[propertyKey] = value as string | number | boolean;
  }
  return filter;
}

export function filterToTokens(filter?: FilterMap): FilterToken[] {
  return Object.entries(filter ?? {}).map(([propertyKey, value]) => ({
    propertyKey,
    operator: '=',
    value,
  }));
}

// The dimension a metric is primarily "about": its aggregated measure, or for a
// sample count the dimension it is grouped by. Used to sync the checkbox table.
export function primaryDimensionId(metric: Metric): string | null {
  const { namespace, measure, groupBy } = readMetric(metric);
  if (measure !== RESOURCE_SENTINEL) return `${namespace}:${measure}`;
  const [first] = groupBy;
  if (!first) return null;
  return first.includes(':') ? first : `${namespace}:${first}`;
}

// A windowed widget must carry a timeRange (with a `from`) and a Mode on every
// metric. Backfill both with defaults so toggling the view never yields an
// invalid widget. A no-op when the widget has no window.
export function ensureWindowed(widget: Widget): Widget {
  if (!isWindowed(widget)) return widget;
  const mode = defaultMode(widget.view);
  return {
    ...widget,
    timeRange: widget.timeRange?.from ? widget.timeRange : DEFAULT_TIME_RANGE,
    metrics: widget.metrics.map((metric) => {
      const parsed = readMetric(metric);
      return parsed.mode ? metric : toMetric({ ...parsed, mode });
    }),
  };
}

// The default metric a checked dimension contributes: a row count grouped by a
// categorical dimension, or a Sum of a numeric one. Both take the dimension's own
// namespace as the head, so the metric targets that dimension's entity.
export function defaultMetricFor(
  dimension: MetricDimension,
  widget: Widget,
): Metric {
  const mode = isWindowed(widget) ? defaultMode(widget.view) : undefined;
  if (dimension.numeric) {
    return toMetric({
      namespace: dimension.namespace,
      measure: dimension.key,
      statistic: 'Sum',
      groupBy: [],
      mode,
    });
  }
  return toMetric({
    namespace: dimension.namespace,
    measure: RESOURCE_SENTINEL,
    statistic: 'Count',
    groupBy: [dimension.key],
    mode,
  });
}
