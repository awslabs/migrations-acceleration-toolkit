/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the report chart-spec parser and the chart component a spec
 * dispatches to. The Cloudscape chart components are mocked so the module
 * imports cleanly in the node test environment; the visual rendering is
 * validated in-browser.
 */
import { describe, it, expect, vi } from 'vitest';
import type React from 'react';

vi.mock('@cloudscape-design/components/pie-chart', () => ({
  default: () => null,
}));
vi.mock('@cloudscape-design/components/bar-chart', () => ({
  default: () => null,
}));
vi.mock('@cloudscape-design/components/line-chart', () => ({
  default: () => null,
}));
vi.mock('@cloudscape-design/components/box', () => ({ default: () => null }));

import BarChart from '@cloudscape-design/components/bar-chart';
import { parseChartSpec, ReportChart } from './report-chart';

describe('parseChartSpec', () => {
  it('parses a valid pie spec', () => {
    const spec = parseChartSpec(
      '{"type":"pie","data":[{"title":"a","value":3}]}',
    );
    expect(spec?.type).toBe('pie');
    expect(spec?.data).toHaveLength(1);
  });

  it('parses valid bar and line specs', () => {
    const bar = parseChartSpec(
      '{"type":"bar","series":[{"title":"Count","data":[{"x":"m5","y":2}]}]}',
    );
    expect(bar?.type).toBe('bar');
    const line = parseChartSpec(
      '{"type":"line","series":[{"title":"Cost","data":[{"x":"OnDemand","y":10}]}]}',
    );
    expect(line?.type).toBe('line');
  });

  it('rejects malformed JSON', () => {
    expect(parseChartSpec('{not json')).toBeNull();
  });

  it('rejects an unknown chart type', () => {
    expect(parseChartSpec('{"type":"donut","data":[]}')).toBeNull();
  });

  it('rejects a pie with no data and a bar/line with no series', () => {
    expect(parseChartSpec('{"type":"pie","data":[]}')).toBeNull();
    expect(parseChartSpec('{"type":"bar"}')).toBeNull();
    expect(parseChartSpec('{"type":"line","series":[]}')).toBeNull();
  });
});

describe('ReportChart', () => {
  it('draws the commitment cost/savings spec as grouped bars', () => {
    // The shape the report emits for "Reserved Instance & Savings Plan": two
    // series over the commitment options, so the options can be compared.
    const spec = parseChartSpec(
      JSON.stringify({
        type: 'bar',
        title: 'Annual cost & savings by commitment option',
        currency: true,
        series: [
          {
            title: 'Annual cost',
            data: [
              { x: 'On-Demand', y: 110729 },
              { x: 'Savings Plan 1yr', y: 105168 },
            ],
          },
          {
            title: 'Annual savings',
            data: [
              { x: 'On-Demand', y: 0 },
              { x: 'Savings Plan 1yr', y: 5561 },
            ],
          },
        ],
      }),
    );
    const element = ReportChart({ spec: spec! }) as React.ReactElement<{
      children: React.ReactElement<Record<string, any>>;
    }>;
    const chart = element.props.children;
    expect(chart.type).toBe(BarChart);
    // Grouped, not stacked: a stacked bar would hide the comparison.
    expect(chart.props.stackedBars).toBeFalsy();
    expect(chart.props.horizontalBars).toBeFalsy();
    expect(chart.props.xDomain).toEqual(['On-Demand', 'Savings Plan 1yr']);
    expect(
      chart.props.series.map((s: { title: string; type: string }) => [
        s.title,
        s.type,
      ]),
    ).toEqual([
      ['Annual cost', 'bar'],
      ['Annual savings', 'bar'],
    ]);
    // Currency spec → dollar-formatted values and axis ticks.
    expect(chart.props.yTickFormatter(5561)).toBe('$5,561');
  });
});
