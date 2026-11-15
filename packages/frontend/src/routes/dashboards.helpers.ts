/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Helpers for composing a dashboard client-side. Dashboards aren't evaluated on
 * the backend (matching CloudWatch); the page applies the dashboard's `scope` to
 * each widget and fans out one `getMetricData` call each. Types come from the
 * backend contract so they can't drift from the schema.
 */
import type { DateRangePickerProps } from '@cloudscape-design/components';
import type {
  Bucket,
  Dashboard,
  DashboardWidget,
  Metric,
  MetricModifier,
  TimeRange,
  Widget,
} from ':mat/backend';

export type { Bucket, Dashboard, DashboardWidget, Metric, TimeRange };

// `transitions` = "entered during the window", the windowed-scalar meaning
// matching CloudWatch's aggregate-over-window. See the comment on scopeWidget.
const DEFAULT_MODE = 'transitions' as const;

function hasMode(metric: Metric): boolean {
  return (metric.slice(3) as MetricModifier[]).some(
    (modifier) => modifier.Mode,
  );
}

function withMode(metric: Metric): Metric {
  return hasMode(metric)
    ? metric
    : ([...metric, { Mode: DEFAULT_MODE }] as Metric);
}

/**
 * Apply a scope to a widget: the widget's own `scope` wins, else the dashboard's.
 * When `override` (the dashboard timescale) is present it replaces every widget's
 * `timeRange`, matching CloudWatch. Imposing a window makes a current-state metric
 * windowed, which the contract requires to carry a `Mode`; as a UI surface we
 * supply the authoring default for any metric lacking one (see `withMode`).
 */
export function scopeWidget(
  dashboard: Pick<Dashboard, 'scope'>,
  widget: DashboardWidget,
  override?: TimeRange,
): Widget {
  const timeRange = override ?? widget.timeRange;
  const metrics = timeRange ? widget.metrics.map(withMode) : widget.metrics;
  return {
    title: widget.title,
    view: widget.view,
    scope: widget.scope ?? dashboard.scope ?? 'global',
    timeRange,
    metrics,
  };
}

export function scopedWidgets(
  dashboard: Dashboard,
  override?: TimeRange,
): Widget[] {
  return dashboard.widgets.map((widget) =>
    scopeWidget(dashboard, widget, override),
  );
}

/**
 * The scope an engine declares on a dashboard it ships for a single migration,
 * standing in for a migration id it cannot know at authoring time. The platform
 * substitutes the real id via `resolveMigrationScope` before rendering.
 *
 * Deliberately not `'global'`: if a substitution were ever missed, the backend
 * treats any non-`'global'` scope as an `execution_id` filter, so an unresolved
 * dashboard renders empty rather than silently showing every migration's data.
 */
export const MIGRATION_SCOPE = 'migration';

/**
 * Replace every `MIGRATION_SCOPE` marker in a dashboard with `migrationId`,
 * covering the dashboard and any widget that declares its own scope — `scopeWidget`
 * lets a widget scope win over the dashboard's, so both levels must be resolved.
 */
export function resolveMigrationScope(
  dashboard: Dashboard,
  migrationId: string,
): Dashboard {
  const resolve = (scope: string | undefined) =>
    scope === MIGRATION_SCOPE ? migrationId : scope;
  return {
    ...dashboard,
    scope: resolve(dashboard.scope) ?? migrationId,
    widgets: dashboard.widgets.map((widget) => ({
      ...widget,
      scope: resolve(widget.scope),
    })),
  };
}

/**
 * Re-scope a saved dashboard onto one migration, whatever scope it was authored
 * with. Unlike `resolveMigrationScope` this overrides unconditionally, because
 * the user asked for this dashboard on this migration — a global dashboard is a
 * reusable template, not a claim that it must be read globally.
 *
 * Widget scopes are dropped so a widget pinned at authoring time cannot escape
 * the migration (`scopeWidget` lets a widget scope beat the dashboard's).
 */
export function applyToMigration(
  dashboard: Dashboard,
  migrationId: string,
): Dashboard {
  return {
    ...dashboard,
    scope: migrationId,
    widgets: dashboard.widgets.map((widget) => ({
      ...widget,
      scope: undefined,
    })),
  };
}

// Only the units the backend's ISO-8601 duration grammar supports; months/years/
// weeks are intentionally not offered.
export type RelativeUnit = 'second' | 'minute' | 'hour' | 'day';

// The custom relative-range units offered by every DateRangePicker, matching the
// backend duration grammar (see dateRangeToTimeRange).
export const RELATIVE_UNITS: DateRangePickerProps.TimeUnit[] = [
  'second',
  'minute',
  'hour',
  'day',
];

// Rejects an absolute range missing an endpoint. Shared by the pickers; callers
// needing "a range must be selected" wrap this with `requireRange`.
export const isValidRange: DateRangePickerProps.ValidationFunction = (
  value,
) => {
  if (value?.type === 'absolute' && (!value.startDate || !value.endDate)) {
    return { valid: false, errorMessage: 'Select a start and end date.' };
  }
  return { valid: true };
};

export const requireRange: DateRangePickerProps.ValidationFunction = (
  value,
) => {
  if (!value) return { valid: false, errorMessage: 'Select a range.' };
  return isValidRange(value);
};

// "ago" sign is added by the caller.
const ISO_DURATION_BODY: Record<RelativeUnit, (amount: number) => string> = {
  day: (amount) => `${amount}D`,
  hour: (amount) => `T${amount}H`,
  minute: (amount) => `T${amount}M`,
  second: (amount) => `T${amount}S`,
};

/** The shape a Cloudscape DateRangePicker emits (the parts we consume). */
export type DateRangePickerValue =
  | { type: 'absolute'; startDate: string; endDate: string }
  | { type: 'relative'; amount: number; unit: RelativeUnit };

// `bucket` is omitted so the backend auto-derives it from the span.
export function dateRangeToTimeRange(
  value: DateRangePickerValue | null | undefined,
): TimeRange | null {
  if (!value) return null;
  if (value.type === 'absolute') {
    return { from: value.startDate, to: value.endDate };
  }
  return { from: `-P${ISO_DURATION_BODY[value.unit](value.amount)}` };
}

const MS_DAY = 86_400_000;

// A `from`/`to` bound: absolute ISO, or a relative ISO-8601 "ago" duration
// (`-P30D`, `-PT6H`). Resolved to epoch ms against `now`, mirroring the backend.
function resolveBound(value: string, now: number): number {
  const match = /^-?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    value,
  );
  if (!match) return Date.parse(value);
  const [, days, hours, minutes, seconds] = match;
  const ms =
    (Number(days ?? 0) * 24 * 3600 +
      Number(hours ?? 0) * 3600 +
      Number(minutes ?? 0) * 60 +
      Number(seconds ?? 0)) *
    1000;
  return now - ms;
}

// Auto-bucket by span, matching the backend: hour ≤2d, day ≤90d, else month.
function autoBucket(fromMs: number, toMs: number): Bucket {
  const days = (toMs - fromMs) / MS_DAY;
  if (days <= 2) return 'hour';
  if (days <= 90) return 'day';
  return 'month';
}

const pad = (value: number) => String(value).padStart(2, '0');

// Format a bucket label exactly as SQLite's date()/strftime() do (UTC), so the
// generated axis aligns with the backend's data keys.
function bucketLabel(date: Date, bucket: Bucket): string {
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  if (bucket === 'hour') return `${day} ${pad(date.getUTCHours())}:00:00`;
  if (bucket === 'month') {
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-01`;
  }
  return day;
}

function truncate(ms: number, bucket: Bucket): Date {
  const date = new Date(ms);
  date.setUTCMilliseconds(0);
  date.setUTCSeconds(0);
  date.setUTCMinutes(0);
  if (bucket === 'hour') return date;
  date.setUTCHours(0);
  if (bucket === 'day') return date;
  date.setUTCDate(1);
  return date;
}

function advance(date: Date, bucket: Bucket): Date {
  const next = new Date(date);
  if (bucket === 'hour') next.setUTCHours(next.getUTCHours() + 1);
  else if (bucket === 'day') next.setUTCDate(next.getUTCDate() + 1);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

// The ordered bucket labels spanning a window, for a chart's x-axis domain — so a
// series renders across the whole requested window even where it has no data.
// Mirrors the backend's resolve + bucket + label logic. `now` is injected for
// testability.
export function bucketAxis(range: TimeRange, now = Date.now()): string[] {
  const toMs = range.to ? resolveBound(range.to, now) : now;
  const fromMs = resolveBound(range.from, now);
  const bucket = range.bucket ?? autoBucket(fromMs, toMs);

  // `<=` so a bucket whose start equals a boundary-aligned `to` is included,
  // matching the backend CTE (which emits buckets while `b < end`, i.e. up to
  // and including `truncate(to)`). `<` would drop that final bucket's datapoint.
  const labels: string[] = [];
  for (
    let cursor = truncate(fromMs, bucket);
    cursor.getTime() <= toMs;
    cursor = advance(cursor, bucket)
  ) {
    labels.push(bucketLabel(cursor, bucket));
  }
  return labels;
}

// board-components uses a responsive column count (1/2/4/6 by width), peaking at
// 6. We default a widget to 2 (half-width on the 4-column desktop tier); the
// board clamps over-wide spans at render. rowSpan floors at 2 (board minimum).
const MAX_COLUMN_SPAN = 6;
const DEFAULT_COLUMN_SPAN = 2;

export function widgetSpan(widget: DashboardWidget): {
  columnSpan: number;
  rowSpan: number;
} {
  const columnSpan = Math.min(
    Math.max(widget.width ?? DEFAULT_COLUMN_SPAN, 1),
    MAX_COLUMN_SPAN,
  );
  const rowSpan = Math.max(widget.height ?? 4, 2);
  return { columnSpan, rowSpan };
}

/**
 * Whether the dashboard picker should read as loading or as settled.
 *
 * Two waits happen in sequence and both have to count, which is the bug this exists to
 * prevent: the permission answer comes first, and only once it lands does the
 * `listDashboards` read start. Keying the status off the permission wait alone flips the
 * picker to "finished" while that read is still in flight, so it offers just the Create
 * and Custom sentinels — telling the user they have no dashboards at the one moment
 * nothing has been fetched yet.
 *
 * `fetching`, not "pending": a disabled query stays pending for good, so a caller who
 * may not read dashboards would wait forever. And `!hasData` keeps a background refetch
 * (after a save or delete) from blanking a list that is already on screen.
 */
export function dashboardPickerStatus({
  waitingForPermission,
  fetching,
  hasData,
}: {
  waitingForPermission: boolean;
  fetching: boolean;
  hasData: boolean;
}): 'loading' | 'finished' {
  if (waitingForPermission) return 'loading';
  return fetching && !hasData ? 'loading' : 'finished';
}
