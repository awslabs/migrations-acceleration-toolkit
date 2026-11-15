/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  AreaChart,
  BarChart,
  Box,
  LineChart,
  PieChart,
} from '@cloudscape-design/components';
import { useTranslation } from 'react-i18next';
import type { WidgetView } from ':mat/backend';
import {
  groupedSeries,
  isStackable,
  joinKeys,
  stackedSeries,
  type MetricSeries,
} from './pivot';

export type { MetricSeries } from './pivot';

const FIT_MIN_HEIGHT = 120;

export function MetricEmpty() {
  const { t } = useTranslation('metrics');
  return (
    <div>
      <Box fontWeight="bold" textAlign="center" color="inherit">
        {t('empty.title')}
      </Box>
      <Box textAlign="center" color="inherit">
        {t('empty.description')}
      </Box>
    </div>
  );
}

function Bars({
  series,
  fitHeight,
}: {
  series: MetricSeries[];
  fitHeight?: boolean;
}) {
  const { t } = useTranslation('metrics');
  const stacked = isStackable(series);
  const pivoted = stacked ? stackedSeries(series) : groupedSeries(series);
  const barSeries = pivoted.map((line) => ({
    title: line.title,
    type: 'bar' as const,
    data: line.data,
  }));
  return (
    <BarChart
      series={barSeries}
      stackedBars={stacked}
      xScaleType="categorical"
      xTitle={t('chart.group')}
      yTitle={t('chart.value')}
      hideFilter
      fitHeight={fitHeight}
      height={fitHeight ? FIT_MIN_HEIGHT : undefined}
      empty={<MetricEmpty />}
    />
  );
}

// One slice per datum, its key tuple joined into the slice title so a
// multi-dimensional breakdown reads as `a / b`.
function Pie({
  series,
  fitHeight,
}: {
  series: MetricSeries[];
  fitHeight?: boolean;
}) {
  const first = series[0];
  const data = (first?.data ?? []).map((point) => ({
    title: joinKeys(point.keys, first.label),
    value: point.value,
  }));
  return (
    <PieChart
      data={data}
      hideFilter
      fitHeight={fitHeight}
      empty={<MetricEmpty />}
    />
  );
}

// `xDomain` (when given) is the full ordered bucket axis for the requested
// window, so the chart spans it even where a series has no data. A single metric
// broken down by a group renders as stacked areas (each group a band); otherwise
// one line per metric.
function Bands({
  series,
  xDomain,
  fitHeight,
}: {
  series: MetricSeries[];
  xDomain?: string[];
  fitHeight?: boolean;
}) {
  const { t } = useTranslation('metrics');
  const empty = <MetricEmpty />;
  const buckets =
    xDomain ??
    Array.from(
      new Set(
        series.flatMap((line) => line.data.map((point) => point.keys[0])),
      ),
    ).sort();

  if (series.length > 1) {
    const lineSeries = series.map((line) => {
      const byBucket = new Map(
        line.data.map((point) => [point.keys[0], point.value]),
      );
      return {
        title: line.label,
        type: 'line' as const,
        // Only buckets the series actually has, so it draws from its first
        // datapoint rather than being back-filled with zeros to the range start.
        data: buckets
          .filter((bucket) => byBucket.has(bucket))
          .map((bucket) => ({ x: bucket, y: byBucket.get(bucket) as number })),
      };
    });
    return (
      <LineChart
        series={lineSeries}
        xScaleType="categorical"
        xDomain={xDomain}
        xTitle={t('chart.time')}
        yTitle={t('chart.value')}
        hideFilter
        fitHeight={fitHeight}
        height={fitHeight ? FIT_MIN_HEIGHT : undefined}
        empty={empty}
      />
    );
  }

  // Stacked areas share one x-axis, so unlike lines every band must carry a value
  // (including 0) at every bucket or the stack misaligns.
  const line = series[0];
  const byBucketAndGroup = new Map<string, Map<string, number>>();
  for (const point of line?.data ?? []) {
    const group = point.keys[1] ?? line.label;
    const bucket = point.keys[0];
    const band = byBucketAndGroup.get(group) ?? new Map<string, number>();
    band.set(bucket, (band.get(bucket) ?? 0) + point.value);
    byBucketAndGroup.set(group, band);
  }
  const areaSeries = Array.from(byBucketAndGroup, ([group, band]) => ({
    title: group,
    type: 'area' as const,
    data: buckets.map((bucket) => ({ x: bucket, y: band.get(bucket) ?? 0 })),
  }));
  return (
    <AreaChart
      series={areaSeries}
      xScaleType="categorical"
      xDomain={xDomain}
      xTitle={t('chart.time')}
      yTitle={t('chart.value')}
      hideFilter
      fitHeight={fitHeight}
      height={fitHeight ? FIT_MIN_HEIGHT : undefined}
      empty={empty}
    />
  );
}

/**
 * `fitHeight` makes the chart fill its parent's height (with a small minimum) —
 * use it inside a height-constrained container such as a dashboard tile. Omit it
 * where the container has no bounded height (e.g. the playground), or the chart
 * collapses.
 */
export function MetricChart({
  view,
  series,
  xDomain,
  fitHeight,
}: {
  view: WidgetView;
  series: MetricSeries[];
  // For timeSeries: the full bucket axis of the requested window, so the chart
  // spans it rather than shrinking to where data exists.
  xDomain?: string[];
  fitHeight?: boolean;
}) {
  // A series with no datapoints still has a label, so Cloudscape would try to
  // render a degenerate series and throw in formatHighlighted. Show the empty
  // state ourselves unless there is at least one datapoint to plot.
  const hasData = series.some((line) => line.data.length > 0);
  if (!hasData) return <MetricEmpty />;

  if (view === 'pie') return <Pie series={series} fitHeight={fitHeight} />;
  if (view === 'timeSeries')
    return <Bands series={series} xDomain={xDomain} fitHeight={fitHeight} />;
  return <Bars series={series} fitHeight={fitHeight} />;
}
