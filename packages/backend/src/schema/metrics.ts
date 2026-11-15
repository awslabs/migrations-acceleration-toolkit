/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

/**
 * CloudWatch-shaped metric/widget model for the registry's visualisations.
 *
 * A namespace is a `/`-delimited path. Its first segment is the entity (which
 * table the metric aggregates); the last segment is the ownership of a dimension
 * within that entity — `Platform` (indexed columns), `Engine` (`engine_tags`),
 * `User` (`user_tags`). More segments can be added later without reshaping this.
 * The default namespace for a bare dimension key is the metric head's; a
 * cross-ownership key is written `<namespace>:<key>`.
 */
export const NamespaceSchema = z.enum([
  'Resources/Platform',
  'Resources/Engine',
  'Resources/User',
]);
export type Namespace = z.infer<typeof NamespaceSchema>;

export function isNamespace(value: string): value is Namespace {
  return (NamespaceSchema.options as readonly string[]).includes(value);
}

export function namespaceSegments(namespace: Namespace): string[] {
  return namespace.split('/');
}

export function namespaceEntity(namespace: Namespace): string {
  return namespaceSegments(namespace)[0];
}

export function namespaceOwnership(namespace: Namespace): string {
  const segments = namespaceSegments(namespace);
  return segments[segments.length - 1];
}

// Count counts rows (Resource sentinel only); the rest aggregate a measure.
export const StatisticSchema = z.enum([
  'Count',
  'Sum',
  'Average',
  'Min',
  'Max',
]);
export type Statistic = z.infer<typeof StatisticSchema>;

// The `resources` columns a Platform dimension may reference — the single source
// of truth for the SQL allowlist and the dimension catalog the builder reads.
export const PLATFORM_DIMENSIONS = [
  'execution_id',
  'engine_name',
  'resource_type',
  'status',
  'wave_id',
] as const;

/**
 * One object may carry several keys (`{ GroupBy, Mode }`), so all keys are
 * optional on a single schema — NOT a union of single-key objects, which would
 * strip the non-matching keys during parsing.
 *
 * - `Filter` — restrict the rows considered (key may be `<namespace>:key`).
 * - `GroupBy` — one dimension, or an array for a multi-dimensional breakdown.
 * - `Mode` — temporal semantic, REQUIRED on a windowed metric: `occupancy` =
 *   "are in state X" (carried forward); `transitions` = "entered X" (events that
 *   moved the field). Ignored on current-state metrics.
 */
export const MetricModifierSchema = z.object({
  Filter: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  GroupBy: z.union([z.string(), z.array(z.string())]).optional(),
  Mode: z.enum(['occupancy', 'transitions']).optional(),
});
export type MetricModifier = z.infer<typeof MetricModifierSchema>;

export function groupByKeys(groupBy: string | string[] | undefined): string[] {
  if (groupBy === undefined) return [];
  return Array.isArray(groupBy) ? groupBy : [groupBy];
}

// `[Namespace, Measure, Statistic, ...modifiers]`; Measure is the Resource
// sentinel (count rows) or a dimension name to aggregate.
export const MetricSchema = z.tuple(
  [NamespaceSchema, z.string(), StatisticSchema],
  MetricModifierSchema,
);
export type Metric = z.infer<typeof MetricSchema>;

export const WidgetViewSchema = z.enum(['bar', 'pie', 'timeSeries', 'table']);
export type WidgetView = z.infer<typeof WidgetViewSchema>;

export const BucketSchema = z.enum(['hour', 'day', 'month']);
export type Bucket = z.infer<typeof BucketSchema>;

/**
 * The time window for a windowed widget. Its presence makes the widget read the
 * `resource_events` log instead of the `resources` projection. `from` (required)
 * and `to` (defaults to now) each accept an absolute ISO timestamp or a relative
 * "ago" duration (`P30D`/`-P30D`, `PT3H`), resolved at query time so a saved
 * "last 30 days" stays current. `bucket` defaults to one derived from the span.
 */
export const TimeRangeSchema = z.object({
  from: z.string(),
  to: z.string().optional(),
  bucket: BucketSchema.optional(),
});
export type TimeRange = z.infer<typeof TimeRangeSchema>;

export interface ResolvedTimeRange {
  from: string;
  to: string;
  bucket: Bucket;
}

function metricMode(metric: Metric): 'occupancy' | 'transitions' | undefined {
  for (const modifier of metric.slice(3) as MetricModifier[]) {
    if (modifier.Mode) return modifier.Mode;
  }
  return undefined;
}

function metricGroupCount(metric: Metric): number {
  let count = 0;
  for (const modifier of metric.slice(3) as MetricModifier[]) {
    count += groupByKeys(modifier.GroupBy).length;
  }
  return count;
}

// A timeSeries view needs a timeRange; every metric in a windowed widget must
// declare Mode. Shared by the standalone-widget and dashboard-widget schemas.
function validateWindowMode(
  widget: { view: WidgetView; timeRange?: TimeRange; metrics: Metric[] },
  ctx: z.RefinementCtx,
): void {
  if (widget.view === 'timeSeries' && !widget.timeRange) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "A 'timeSeries' widget requires a timeRange.",
      path: ['timeRange'],
    });
  }
  widget.metrics.forEach((metric, i) => {
    if (widget.timeRange && !metricMode(metric)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'A windowed metric must declare Mode ("occupancy" for resources in a state, "transitions" for resources that entered it).',
        path: ['metrics', i],
      });
    }
    // A timeSeries reads a single group dimension (time owns the x-axis), so it
    // accepts at most one; bar/pie/table render any number.
    if (widget.view === 'timeSeries' && metricGroupCount(metric) > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "A 'timeSeries' metric can be grouped by at most one dimension.",
        path: ['metrics', i],
      });
    }
    // Transitions counts one field's change, so a breakdown is single-dimension;
    // slice further with a Filter, not extra GroupBy dimensions.
    if (metricMode(metric) === 'transitions' && metricGroupCount(metric) > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "A 'transitions' metric can be grouped by at most one dimension; use a Filter to narrow further.",
        path: ['metrics', i],
      });
    }
  });
}

// `scope` is "global" (all migrations) or an `execution_id`.
export const WidgetSchema = z
  .object({
    title: z.string().optional(),
    view: WidgetViewSchema,
    scope: z.string().default('global'),
    timeRange: TimeRangeSchema.optional(),
    metrics: z.array(MetricSchema).min(1),
  })
  .superRefine(validateWindowMode);
export type Widget = z.infer<typeof WidgetSchema>;

// One value per GroupBy dimension, in order; empty for a keyless scalar.
export const MetricDatumSchema = z.object({
  keys: z.array(z.string()),
  value: z.number(),
});
export type MetricDatum = z.infer<typeof MetricDatumSchema>;

export const MetricSeriesSchema = z.object({
  label: z.string(),
  data: z.array(MetricDatumSchema),
});
export type MetricSeries = z.infer<typeof MetricSeriesSchema>;

export const EvaluateWidgetInputSchema = z.object({
  widget: WidgetSchema,
});
export type EvaluateWidgetInput = z.infer<typeof EvaluateWidgetInputSchema>;

export const EvaluateWidgetOutputSchema = z.object({
  series: z.array(MetricSeriesSchema),
});
export type EvaluateWidgetOutput = z.infer<typeof EvaluateWidgetOutputSchema>;

// A dimension the builder can offer; `key` is bare within its namespace.
export const MetricDimensionSchema = z.object({
  namespace: NamespaceSchema,
  key: z.string(),
  unit: z.string().optional(),
  // Usable as a Sum/Average/… measure, not only a GroupBy/Filter.
  numeric: z.boolean().optional(),
});
export type MetricDimension = z.infer<typeof MetricDimensionSchema>;

export const ListDimensionsOutputSchema = z.object({
  dimensions: z.array(MetricDimensionSchema),
});
export type ListDimensionsOutput = z.infer<typeof ListDimensionsOutputSchema>;

export const ListDimensionValuesInputSchema = z.object({
  // A `<namespace>:key` (or bare key against Resources/Platform) identifying the
  // dimension.
  dimension: z.string(),
});
export type ListDimensionValuesInput = z.infer<
  typeof ListDimensionValuesInputSchema
>;

export const ListDimensionValuesOutputSchema = z.object({
  values: z.array(z.string()),
  // True when more values exist than were returned (suggestions are capped).
  truncated: z.boolean(),
});
export type ListDimensionValuesOutput = z.infer<
  typeof ListDimensionValuesOutputSchema
>;

// Adds board-components grid-layout fields: `width`/`height` are column/row
// spans, `x`/`y` the position. `scope` is optional — a widget may override the
// dashboard's scope (see scopeWidget).
export const DashboardWidgetSchema = z
  .object({
    title: z.string().optional(),
    view: WidgetViewSchema,
    scope: z.string().optional(),
    timeRange: TimeRangeSchema.optional(),
    metrics: z.array(MetricSchema).min(1),
    x: z.number().int().min(0).optional(),
    y: z.number().int().min(0).optional(),
    width: z.number().int().min(1).max(6).optional(),
    height: z.number().int().min(1).optional(),
  })
  .superRefine(validateWindowMode);
export type DashboardWidget = z.infer<typeof DashboardWidgetSchema>;

// Composed client-side: the frontend applies `scope` to each widget and fans out
// per-widget `getMetricData` calls (CloudWatch has no whole-dashboard data API).
export const DashboardSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  description: z.string().optional(),
  scope: z.string().default('global'),
  widgets: z.array(DashboardWidgetSchema).min(1),
  /**
   * Who saved it (R10, §7.3). Server-recorded, never accepted from a client — a
   * dashboard used to be editable by anyone who knew its id. Absent on dashboards
   * saved before this existed, which are treated as platform-managed: visible to
   * everyone, editable only by `platform:dashboard.*` holders.
   */
  createdBy: z.string().optional(),
});
export type Dashboard = z.infer<typeof DashboardSchema>;

// A selectable dashboard, tagged by where it came from so a surface can pick the
// right one: `platform` is engine-agnostic (Platform dimensions only); `engine`
// is shipped by a specific engine, named in `sourceName`; `user` is one a user
// built and saved.
export const DashboardSourceSchema = z.enum(['platform', 'engine', 'user']);
export type DashboardSource = z.infer<typeof DashboardSourceSchema>;

export const DefaultDashboardSchema = z.object({
  source: DashboardSourceSchema,
  sourceName: z.string().optional(),
  dashboard: DashboardSchema,
});
export type DefaultDashboard = z.infer<typeof DefaultDashboardSchema>;

export const ListDashboardsInputSchema = z.object({
  source: DashboardSourceSchema.optional(),
  sourceNames: z.array(z.string()).optional(),
});
export type ListDashboardsInput = z.infer<typeof ListDashboardsInputSchema>;

export const ListDashboardsOutputSchema = z.object({
  dashboards: z.array(DefaultDashboardSchema),
});
export type ListDashboardsOutput = z.infer<typeof ListDashboardsOutputSchema>;

export const SaveDashboardInputSchema = z.object({
  dashboard: DashboardSchema,
});
export type SaveDashboardInput = z.infer<typeof SaveDashboardInputSchema>;

export const SaveDashboardOutputSchema = z.object({
  dashboard: DashboardSchema,
});
export type SaveDashboardOutput = z.infer<typeof SaveDashboardOutputSchema>;

export const DeleteDashboardInputSchema = z.object({
  id: z.string(),
});
export type DeleteDashboardInput = z.infer<typeof DeleteDashboardInputSchema>;

export const DeleteDashboardOutputSchema = z.object({
  deleted: z.boolean(),
});
export type DeleteDashboardOutput = z.infer<typeof DeleteDashboardOutputSchema>;
