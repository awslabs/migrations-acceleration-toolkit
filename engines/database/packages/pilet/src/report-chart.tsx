/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Renders inline charts embedded in the recommendation report Markdown.
 *
 * The report can carry a fenced code block tagged `chart` whose body is a JSON
 * spec, e.g.:
 *
 *   ```chart
 *   { "type": "pie", "title": "Migration Readiness",
 *     "data": [ { "title": "Ready for RDS", "value": 9 },
 *               { "title": "Needs Specialist / EC2", "value": 1 } ] }
 *   ```
 *
 * `react-markdown`'s custom `code` renderer (wired in ReviewAssessment) detects
 * the `language-chart` class and hands the JSON to `ReportChart`, which draws a
 * Cloudscape chart. Any non-`chart` code block falls through to normal
 * rendering. If the spec is missing/invalid the block degrades to a plain
 * `<pre>` so a malformed chart never blanks the report.
 *
 * Cloudscape charts render as inline SVG, so they are captured by the
 * html2canvas-pro PDF export as well. In a Markdown export the fenced spec
 * simply remains as a (portable) code block below the source data table.
 */
import React from 'react';
import PieChart from '@cloudscape-design/components/pie-chart';
import BarChart from '@cloudscape-design/components/bar-chart';
import LineChart from '@cloudscape-design/components/line-chart';
import Box from '@cloudscape-design/components/box';

/** A single (title, value) datum for a pie chart. */
interface PieDatum {
  title: string;
  value: number;
}

/** A named series of {x, y} points for a bar/line chart. */
interface CartesianSeries {
  title: string;
  data: { x: string | number; y: number }[];
}

export interface ChartSpec {
  type: 'pie' | 'bar' | 'line';
  title?: string;
  /** Pie charts. */
  data?: PieDatum[];
  /** Bar / line charts. */
  series?: CartesianSeries[];
  xTitle?: string;
  yTitle?: string;
  /** Format cartesian y values as currency ($) in tooltips/axis. */
  currency?: boolean;
}

/** Parse a fenced-block body into a ChartSpec, or null when it isn't valid. */
export function parseChartSpec(raw: string): ChartSpec | null {
  try {
    const spec = JSON.parse(raw) as ChartSpec;
    if (!spec || typeof spec !== 'object') return null;
    if (spec.type === 'pie') {
      return Array.isArray(spec.data) && spec.data.length > 0 ? spec : null;
    }
    if (spec.type === 'bar' || spec.type === 'line') {
      return Array.isArray(spec.series) && spec.series.length > 0 ? spec : null;
    }
    return null;
  } catch {
    return null;
  }
}

const CURRENCY = (v: number) =>
  '$' + v.toLocaleString('en-US', { maximumFractionDigits: 0 });
const PLAIN = (v: number) => v.toLocaleString('en-US');

/**
 * Render a chart from an already-parsed spec. Height is fixed so the chart
 * lays out predictably inside the report flow (and in the PDF capture).
 */
export const ReportChart: React.FC<{ spec: ChartSpec }> = ({ spec }) => {
  const height = 260;

  if (spec.type === 'pie' && spec.data) {
    return (
      <Box padding={{ vertical: 's' }}>
        <PieChart
          data={spec.data.map((d) => ({ title: d.title, value: d.value }))}
          ariaLabel={spec.title ?? 'Pie chart'}
          size="medium"
          hideFilter
          detailPopoverContent={(datum, sum) => [
            { key: 'Count', value: PLAIN(datum.value) },
            {
              key: 'Percentage',
              value: sum ? `${Math.round((datum.value / sum) * 100)}%` : '-',
            },
          ]}
          segmentDescription={(datum, sum) =>
            sum ? `${Math.round((datum.value / sum) * 100)}%` : ''
          }
        />
      </Box>
    );
  }

  const fmt = spec.currency ? CURRENCY : PLAIN;
  // Categorical x axis → treat every x as a string so the chart's generic
  // x-type is a single, consistent type.
  const xDomain = Array.from(
    new Set((spec.series ?? []).flatMap((s) => s.data.map((p) => String(p.x)))),
  );

  const commonProps = {
    ariaLabel: spec.title ?? 'Chart',
    height,
    hideFilter: true,
    xTitle: spec.xTitle,
    yTitle: spec.yTitle,
    xScaleType: 'categorical' as const,
    xDomain,
    yTickFormatter: fmt,
  };

  if (spec.type === 'bar' && spec.series) {
    return (
      <Box padding={{ vertical: 's' }}>
        <BarChart
          {...commonProps}
          series={spec.series.map((s) => ({
            title: s.title,
            type: 'bar' as const,
            data: s.data.map((p) => ({ x: String(p.x), y: p.y })),
            valueFormatter: fmt,
          }))}
        />
      </Box>
    );
  }

  if (spec.type === 'line' && spec.series) {
    return (
      <Box padding={{ vertical: 's' }}>
        <LineChart
          {...commonProps}
          series={spec.series.map((s) => ({
            title: s.title,
            type: 'line' as const,
            data: s.data.map((p) => ({ x: String(p.x), y: p.y })),
            valueFormatter: fmt,
          }))}
        />
      </Box>
    );
  }

  return null;
};

/**
 * `react-markdown` `code` component: intercept ```chart fences and render a
 * `ReportChart`; everything else renders as the default code element.
 */
export const markdownCodeRenderer = (props: {
  className?: string;
  children?: React.ReactNode;
  node?: unknown;
}) => {
  const { className, children } = props;
  const isChart = /\blanguage-chart\b/.test(className ?? '');
  if (isChart) {
    const raw = String(children ?? '').trim();
    const spec = parseChartSpec(raw);
    if (spec) return <ReportChart spec={spec} />;
    // Invalid spec → fall back to a readable code block, never blank output.
    return <pre>{raw}</pre>;
  }
  return <code className={className}>{children}</code>;
};
